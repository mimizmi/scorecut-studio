from __future__ import annotations

import io
import uuid
from pathlib import Path

import numpy as np
import pymupdf
from PIL import Image
from scipy import ndimage

from ..models import (
    Measure,
    OmrResult,
    Part,
    Pitch,
    ScoreDocument,
    ScoreEvent,
    StaffData,
    TimeSignature,
)

DIATONIC_STEPS = ["C", "D", "E", "F", "G", "A", "B"]


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


def _diatonic_to_pitch(diatonic_idx: int) -> Pitch:
    diatonic_idx = max(14, min(55, diatonic_idx))  # C2..G7
    octave = diatonic_idx // 7
    step = DIATONIC_STEPS[diatonic_idx % 7]
    return Pitch(step=step, octave=octave, alter=0)


def rasterize_input_to_images(
    data: bytes,
    filename: str,
    max_pages: int = 6,
    pdf_scale: float = 2.4,
    max_width: int = 2400,
) -> list[Image.Image]:
    """Convert uploaded PDF or image bytes to crisp RGB PIL Images."""
    lower = filename.lower()
    if lower.endswith(".pdf") or data[:4] == b"%PDF":
        images: list[Image.Image] = []
        doc = pymupdf.open(stream=data, filetype="pdf")
        try:
            for page_idx in range(min(max_pages, len(doc))):
                page = doc[page_idx]
                mat = pymupdf.Matrix(pdf_scale, pdf_scale)
                pix = page.get_pixmap(matrix=mat, alpha=False)
                img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
                if img.width > max_width:
                    ratio = max_width / img.width
                    img = img.resize((max_width, max(1, int(img.height * ratio))), Image.Resampling.LANCZOS)
                images.append(img)
        finally:
            doc.close()
        return images

    img = Image.open(io.BytesIO(data)).convert("RGB")
    if img.width > max_width:
        ratio = max_width / img.width
        img = img.resize((max_width, max(1, int(img.height * ratio))), Image.Resampling.LANCZOS)
    return [img]


def _otsu_threshold(gray: np.ndarray) -> float:
    hist, _ = np.histogram(gray.ravel(), bins=256, range=(0, 256))
    total = gray.size
    sum_total = float(np.dot(np.arange(256), hist))
    sum_b = 0.0
    w_b = 0.0
    max_var = 0.0
    thresh = 165.0
    for i in range(256):
        w_b += hist[i]
        if w_b == 0:
            continue
        w_f = total - w_b
        if w_f == 0:
            break
        sum_b += i * hist[i]
        m_b = sum_b / w_b
        m_f = (sum_total - sum_b) / w_f
        var_between = w_b * w_f * (m_b - m_f) ** 2
        if var_between > max_var:
            max_var = var_between
            thresh = float(i)
    return min(220.0, max(75.0, thresh))


def _adaptive_binarize(gray: np.ndarray) -> np.ndarray:
    """Combine local background normalization with Otsu so shadowed phone photos & gray scans binarize cleanly."""
    local_bg = ndimage.uniform_filter(gray, size=41)
    otsu = _otsu_threshold(gray)
    ink = (gray < np.minimum(otsu, local_bg - 18.0)).astype(np.uint8)
    # Fallback to pure Otsu if image is ultra-clean digital render with uniform white bg
    if ink.sum() < gray.size * 0.002:
        ink = (gray < otsu).astype(np.uint8)
    return ink


def _detect_staves(ink: np.ndarray) -> list[list[int]]:
    """Detect groups of 5 evenly-spaced horizontal staff lines."""
    h, w = ink.shape
    row_proj = ink.sum(axis=1)
    col_proj = ink.sum(axis=0)
    active_cols = np.where(col_proj > 0)[0]
    content_w = int(active_cols[-1] - active_cols[0] + 1) if len(active_cols) > 10 else w
    line_thresh = max(36.0, content_w * 0.28)

    above = row_proj >= line_thresh
    peaks: list[int] = []
    i = 0
    while i < h:
        if above[i]:
            j = i
            while j < h and above[j]:
                j += 1
            seg = row_proj[i:j]
            peak_y = i + int(np.argmax(seg))
            if j - i <= 12:
                peaks.append(peak_y)
            i = j
        else:
            i += 1

    staves: list[list[int]] = []
    used: set[int] = set()
    for idx in range(len(peaks) - 4):
        if idx in used:
            continue
        p0 = peaks[idx]
        for j in range(idx + 1, min(len(peaks), idx + 5)):
            d = peaks[j] - p0
            if not (5 <= d <= 48):
                continue
            group = [p0, peaks[j]]
            group_indices = [idx, j]
            cur = peaks[j]
            tol = max(2.4, d * 0.25)
            ok = True
            for _ in range(3):
                target = cur + d
                best_k = None
                best_err = tol + 1.0
                for k in range(group_indices[-1] + 1, len(peaks)):
                    err = abs(peaks[k] - target)
                    if err <= tol and err < best_err:
                        best_err = err
                        best_k = k
                    elif peaks[k] > target + tol:
                        break
                if best_k is None:
                    ok = False
                    break
                group.append(peaks[best_k])
                group_indices.append(best_k)
                cur = peaks[best_k]
            if ok and len(group) == 5:
                staves.append(group)
                used.update(group_indices)
                break
    return staves


def _pair_grand_staves(ink: np.ndarray, staves: list[list[int]]) -> tuple[list[list[list[int]]], bool]:
    """
    Group detected 5-line staves into systems:
      - If adjacent staves share vertical system barlines on the left/right with reasonable gap (< 11*d),
        pair them as a Piano Grand Staff [treble_lines, bass_lines]!
      - Otherwise each staff is a single-staff system [lines].
    """
    if len(staves) < 2:
        return [[s] for s in staves], False

    systems: list[list[list[int]]] = []
    paired_count = 0
    idx = 0
    while idx < len(staves):
        if idx + 1 < len(staves):
            s_top = staves[idx]
            s_bot = staves[idx + 1]
            d = max(4.0, (s_top[4] - s_top[0]) / 4.0)
            gap = s_bot[0] - s_top[4]
            if 1.8 * d <= gap <= 11.5 * d:
                # Check if a connecting vertical system line spans across the gap near left or right edge
                between = ink[s_top[4] : s_bot[0] + 1, :]
                if between.shape[0] >= 4:
                    col_fill = between.mean(axis=0)
                    # System barlines have >= 0.72 vertical continuity right through the inter-staff gap
                    if np.sum(col_fill >= 0.72) >= 1:
                        systems.append([s_top, s_bot])
                        paired_count += 1
                        idx += 2
                        continue
        systems.append([staves[idx]])
        idx += 1

    is_grand = paired_count > 0 and paired_count >= len(systems) // 2
    if not is_grand:
        return [[s] for s in staves], False
    return systems, True


def _remove_staff_lines(ink: np.ndarray, lines: list[int], d: float) -> np.ndarray:
    cleaned = ink.copy()
    h, _ = cleaned.shape
    half_thick = max(1, int(round(d * 0.16)))
    probe = half_thick + 2
    for ly in lines:
        y0 = max(0, ly - half_thick)
        y1 = min(h, ly + half_thick + 1)
        above_y = max(0, ly - probe)
        below_y = min(h - 1, ly + probe)
        keep_col = (ink[above_y, :] > 0) | (ink[below_y, :] > 0)
        cleaned[y0:y1, ~keep_col] = 0
    return cleaned


def _find_barlines(staff_ink: np.ndarray, top_rel: int, bot_rel: int, d: float) -> list[int]:
    h, w = staff_ink.shape
    staff_h = max(1, bot_rel - top_rel)
    band = staff_ink[max(0, top_rel) : min(h, bot_rel + 1), :]
    col_fill = band.sum(axis=0) / float(staff_h)
    strong = col_fill >= 0.76

    bar_xs: list[int] = []
    x = 0
    while x < w:
        if strong[x]:
            x2 = x
            while x2 < w and strong[x2]:
                x2 += 1
            width = x2 - x
            if width <= max(6, int(d * 0.48)):
                bar_xs.append((x + x2) // 2)
            x = x2
        else:
            x += 1

    filtered: list[int] = []
    min_gap = max(25, int(d * 4.2))
    for bx in bar_xs:
        if not filtered or bx - filtered[-1] >= min_gap:
            filtered.append(bx)
    return filtered


def _detect_notes_in_measure(
    cleaned_strip: np.ndarray,
    x_start: int,
    x_end: int,
    y_lines_rel: list[int],
    d: float,
    clef: str = "treble",
) -> list[ScoreEvent]:
    h, w = cleaned_strip.shape
    x0 = max(0, x_start)
    x1 = min(w, x_end)
    if x1 - x0 < int(d * 1.5):
        return [ScoreEvent(id=_uid("ev"), type="rest", pitches=[], duration="whole")]

    crop = cleaned_strip[:, x0:x1]
    ry = max(1, int(round(d * 0.27)))
    rx = max(2, int(round(d * 0.35)))
    yy, xx = np.ogrid[-ry : ry + 1, -rx : rx + 1]
    struct = ((xx / max(1.0, rx)) ** 2 + (yy / max(1.0, ry)) ** 2) <= 1.0
    opened = ndimage.binary_opening(crop > 0, structure=struct)

    labeled, _ = ndimage.label(opened)
    slices = ndimage.find_objects(labeled)

    base_diatonic = 30 if clef == "treble" else 18
    bottom_line_y = float(y_lines_rel[4])

    raw_heads: list[tuple[float, float, int, float]] = []
    for sl in slices:
        if sl is None:
            continue
        ys, xs = sl
        bh = ys.stop - ys.start
        bw = xs.stop - xs.start
        if not (d * 0.44 <= bh <= d * 1.7 and d * 0.52 <= bw <= d * 2.35):
            continue
        aspect = bw / max(1.0, bh)
        if not (0.58 <= aspect <= 2.45):
            continue
        cy = (ys.start + ys.stop) / 2.0
        cx = (xs.start + xs.stop) / 2.0
        if cy < y_lines_rel[0] - d * 3.8 or cy > y_lines_rel[4] + d * 3.8:
            continue
        patch = crop[ys, xs]
        fill_ratio = float(patch.mean()) if patch.size else 0.7
        steps_above_bottom = int(round((bottom_line_y - cy) / (d * 0.5)))
        raw_heads.append((cx, cy, base_diatonic + steps_above_bottom, fill_ratio))

    if not raw_heads:
        return [ScoreEvent(id=_uid("ev"), type="rest", pitches=[], duration="whole")]

    raw_heads.sort(key=lambda item: item[0])

    # Cluster simultaneous noteheads into chords
    clusters: list[list[tuple[float, float, int, float]]] = []
    for hd in raw_heads:
        if not clusters or abs(hd[0] - clusters[-1][0][0]) > d * 0.85:
            clusters.append([hd])
        else:
            clusters[-1].append(hd)

    measure_w = max(1.0, float(x1 - x0))
    events: list[ScoreEvent] = []
    for idx, cl in enumerate(clusters):
        seen_d: set[int] = set()
        pitches: list[Pitch] = []
        avg_fill = float(np.mean([c[3] for c in cl]))
        for _, _, diat, _ in sorted(cl, key=lambda c: c[2]):
            if diat not in seen_d:
                seen_d.add(diat)
                pitches.append(_diatonic_to_pitch(diat))

        cx = int(round(cl[0][0]))
        cy_min = int(round(min(c[1] for c in cl)))
        cy_max = int(round(max(c[1] for c in cl)))
        next_x = clusters[idx + 1][0][0] if idx + 1 < len(clusters) else measure_w
        gap_frac = (next_x - cl[0][0]) / measure_w

        # Inspect vertical stem & thick horizontal beam band above/below notehead
        stem_win = crop[max(0, cy_min - int(d * 3.8)) : min(h, cy_max + int(d * 3.8)), max(0, cx - int(d * 0.9)) : min(crop.shape[1], cx + int(d * 0.9))]
        has_stem = bool(stem_win.size > 0 and np.max(stem_win.sum(axis=0)) >= d * 2.1)

        has_beam = False
        if idx + 1 < len(clusters):
            nx = int(round(clusters[idx + 1][0][0]))
            if nx > cx + 4:
                upper_band = crop[max(0, cy_min - int(d * 4.0)) : max(1, cy_min - int(d * 1.6)), cx:nx]
                lower_band = crop[min(h - 1, cy_max + int(d * 1.6)) : min(h, cy_max + int(d * 4.0)), cx:nx]
                for band in (upper_band, lower_band):
                    if band.shape[0] >= 2 and band.shape[1] >= 4:
                        # A beam creates high horizontal row continuity across the span between stems
                        if float(np.max(band.mean(axis=1))) >= 0.58:
                            has_beam = True
                            break

        if avg_fill < 0.43 and not has_stem:
            dur = "whole"
        elif avg_fill < 0.47 or (not has_beam and gap_frac >= 0.46 and len(clusters) <= 2):
            dur = "half"
        elif has_beam or gap_frac <= 0.14 or len(clusters) >= 6:
            dur = "16th" if (has_beam and gap_frac <= 0.08 and len(clusters) >= 10) else "eighth"
        else:
            dur = "quarter"

        events.append(
            ScoreEvent(
                id=_uid("ev"),
                type="note",
                pitches=pitches[:4],
                duration=dur,
            )
        )

    return events


def recognize_score_local(
    data: bytes,
    filename: str,
    save_preview_dir: Path | None = None,
    preview_url_prefix: str = "",
) -> OmrResult:
    images = rasterize_input_to_images(data, filename, max_pages=6)
    preview_urls: list[str] = []
    if save_preview_dir is not None:
        save_preview_dir.mkdir(parents=True, exist_ok=True)
        for p_idx, img in enumerate(images):
            pname = f"omr_preview_{uuid.uuid4().hex[:8]}_p{p_idx + 1}.png"
            img.save(save_preview_dir / pname, format="PNG")
            preview_urls.append(f"{preview_url_prefix}/{pname}")

    all_measures: list[Measure] = []
    part_id = "part_1"
    total_staves = 0
    total_notes = 0
    any_grand = False
    warnings: list[str] = []

    for img in images:
        gray = np.asarray(img.convert("L"), dtype=np.float32)
        ink = _adaptive_binarize(gray)
        staves = _detect_staves(ink)
        total_staves += len(staves)
        systems, page_is_grand = _pair_grand_staves(ink, staves)
        if page_is_grand:
            any_grand = True

        for sys_idx, sys_staves in enumerate(systems):
            top_lines = sys_staves[0]
            bot_lines = sys_staves[-1]
            d = float(top_lines[4] - top_lines[0]) / 4.0
            pad = int(round(d * 3.6))

            # Use top staff for barline & repeat detection
            y0_top = max(0, top_lines[0] - pad)
            y1_top = min(ink.shape[0], top_lines[4] + pad)
            rel_top = [ly - y0_top for ly in top_lines]
            strip_top = ink[y0_top:y1_top, :]
            bar_xs = _find_barlines(strip_top, rel_top[0], rel_top[4], d)

            staff_band = strip_top[rel_top[0] : rel_top[4] + 1, :]
            active_x = np.where(staff_band.sum(axis=0) > 0)[0]
            if len(active_x) < 20:
                continue
            left_x = int(active_x[0])
            right_x = int(active_x[-1])

            default_skip = int(d * (3.2 if sys_idx == 0 else 2.6))
            music_start_x = left_x + default_skip

            staff_h = max(1, rel_top[4] - rel_top[0])
            col_fill = staff_band.sum(axis=0) / float(staff_h)
            near_left_thick = np.where(col_fill[: min(strip_top.shape[1], left_x + int(d * 8))] >= 0.82)[0]
            sys_has_repeat_start = False
            if len(near_left_thick) >= 3:
                dot_x0 = int(near_left_thick[-1]) + max(2, int(d * 0.25))
                dot_x1 = min(strip_top.shape[1], dot_x0 + int(d * 1.4))
                mid_y = (rel_top[0] + rel_top[4]) // 2
                if dot_x1 > dot_x0 and strip_top[max(0, mid_y - int(d)) : min(strip_top.shape[0], mid_y + int(d)), dot_x0:dot_x1].sum() > d * 0.8:
                    sys_has_repeat_start = True

            def _is_repeat_end_bar(bx: int) -> bool:
                d_x0 = max(0, bx - int(d * 1.5))
                d_x1 = max(d_x0 + 1, bx - int(d * 0.25))
                mid_y = (rel_top[0] + rel_top[4]) // 2
                thick_band = col_fill[max(0, bx - 2) : min(len(col_fill), bx + max(4, int(d * 0.5)))]
                has_thick = bool(np.sum(thick_band >= 0.78) >= max(2, int(d * 0.22)))
                dots_band = strip_top[max(0, mid_y - int(d)) : min(strip_top.shape[0], mid_y + int(d)), d_x0:d_x1]
                return has_thick and bool(dots_band.sum() > d * 1.1)

            inner_bars = [bx for bx in bar_xs if bx > music_start_x + d * 1.8 and bx < right_x - d * 1.2]
            if not inner_bars:
                seg_w = max(1, (right_x - music_start_x) // 4)
                boundaries = [music_start_x + k * seg_w for k in range(4)] + [right_x]
            else:
                boundaries = [music_start_x] + inner_bars + [right_x]

            cleaned_top = _remove_staff_lines(strip_top, rel_top, d)
            cleaned_bot = None
            rel_bot = None
            if len(sys_staves) >= 2:
                y0_bot = max(0, bot_lines[0] - pad)
                y1_bot = min(ink.shape[0], bot_lines[4] + pad)
                rel_bot = [ly - y0_bot for ly in bot_lines]
                cleaned_bot = _remove_staff_lines(ink[y0_bot:y1_bot, :], rel_bot, d)

            for b_i in range(len(boundaries) - 1):
                mx0 = boundaries[b_i] + int(d * 0.25)
                mx1 = boundaries[b_i + 1] - int(d * 0.25)
                evs_tr = _detect_notes_in_measure(cleaned_top, mx0, mx1, rel_top, d, clef="treble")
                total_notes += sum(len(e.pitches) for e in evs_tr if e.type == "note")
                staves_dict = {f"{part_id}:0": StaffData(events=evs_tr)}

                if cleaned_bot is not None and rel_bot is not None:
                    evs_bs = _detect_notes_in_measure(cleaned_bot, mx0, mx1, rel_bot, d, clef="bass")
                    total_notes += sum(len(e.pitches) for e in evs_bs if e.type == "note")
                    staves_dict[f"{part_id}:1"] = StaffData(events=evs_bs)

                rep_s = bool(b_i == 0 and sys_has_repeat_start)
                rep_e = bool(b_i < len(boundaries) - 2 and _is_repeat_end_bar(boundaries[b_i + 1]))
                if b_i == len(boundaries) - 2:
                    rep_e = _is_repeat_end_bar(right_x)

                all_measures.append(
                    Measure(
                        id=_uid("m"),
                        number=len(all_measures) + 1,
                        barline="repeat-end" if rep_e else ("repeat-start" if rep_s else "normal"),
                        repeatStart=rep_s,
                        repeatEnd=rep_e,
                        staves=staves_dict,
                    )
                )

    final_clef = "grand" if any_grand else "treble"
    if any_grand:
        for m in all_measures:
            if f"{part_id}:1" not in m.staves:
                m.staves[f"{part_id}:1"] = StaffData(
                    events=[ScoreEvent(id=_uid("ev"), type="rest", pitches=[], duration="whole")]
                )

    if not all_measures:
        warnings.append(
            "未检测到五线谱谱线（该图片很可能是【简谱】或倾斜/低清照片）。本地离线引擎仅适用于印刷体五线谱；识别简谱或复杂乐谱请切换到右侧「DeepSeek / AI 多模态识谱（OCR + 1M 高清分条）」！"
        )
        for i in range(4):
            st = {f"{part_id}:0": StaffData(events=[ScoreEvent(id=_uid("ev"), type="rest", pitches=[], duration="whole")])}
            all_measures.append(Measure(id=_uid("m"), number=i + 1, barline="final" if i == 3 else "normal", staves=st))
        confidence = 0.15
    else:
        if not all_measures[-1].repeatEnd:
            all_measures[-1].barline = "final"
        confidence = min(0.86, 0.48 + min(0.36, total_notes / max(1.0, len(all_measures) * 6.0) * 0.36))
        grand_note = "（已自动配对高低音大谱表）" if any_grand else ""
        warnings.append(
            f"本地离线五线谱识别完成{grand_note}：共 {total_staves} 行谱表 → {len(all_measures)} 小节、{total_notes} 音符。"
            "若原谱为简谱或含大量升降号/连线/一二房子，推荐使用「DeepSeek 1M + OCR 融合识谱」获得更高精度。"
        )

    title = filename.rsplit(".", 1)[0]
    score = ScoreDocument(
        title=title,
        subtitle="图片/PDF 识别乐谱",
        composer="",
        defaultTempo=96.0,
        defaultTimeSignature=TimeSignature(beats=4, beatType=4),
        defaultKeySignature=0,
        parts=[Part(id=part_id, name="钢琴" if any_grand else "识别声部", instrument="piano", clef=final_clef)],
        measures=all_measures,
    )

    return OmrResult(
        score=score,
        engine="local-omr",
        confidence=round(confidence, 2),
        warnings=warnings,
        previewImages=preview_urls,
        detectedStaffCount=total_staves,
        detectedNoteCount=total_notes,
    )
