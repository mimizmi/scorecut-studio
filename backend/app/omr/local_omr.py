from __future__ import annotations

import io
import uuid
from pathlib import Path

import pymupdf
import numpy as np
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


def rasterize_input_to_images(data: bytes, filename: str, max_pages: int = 4) -> list[Image.Image]:
    """Convert uploaded PDF or image bytes to RGB PIL Images."""
    lower = filename.lower()
    if lower.endswith(".pdf") or data[:4] == b"%PDF":
        images: list[Image.Image] = []
        doc = pymupdf.open(stream=data, filetype="pdf")
        try:
            for page_idx in range(min(max_pages, len(doc))):
                page = doc[page_idx]
                mat = pymupdf.Matrix(2.2, 2.2)  # ~160 DPI crisp staff lines
                pix = page.get_pixmap(matrix=mat, alpha=False)
                img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
                images.append(img)
        finally:
            doc.close()
        return images
    img = Image.open(io.BytesIO(data)).convert("RGB")
    # Limit huge images to ~2200px width for fast local analysis
    if img.width > 2200:
        ratio = 2200 / img.width
        img = img.resize((2200, int(img.height * ratio)), Image.Resampling.LANCZOS)
    return [img]


def _otsu_threshold(gray: np.ndarray) -> float:
    hist, bin_edges = np.histogram(gray.ravel(), bins=256, range=(0, 256))
    total = gray.size
    sum_total = np.dot(np.arange(256), hist)
    sum_b = 0.0
    w_b = 0.0
    max_var = 0.0
    thresh = 160.0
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
    return min(215.0, max(80.0, thresh))


def _detect_staves(ink: np.ndarray) -> list[list[int]]:
    """Detect groups of 5 evenly-spaced horizontal staff lines."""
    h, w = ink.shape
    row_proj = ink.sum(axis=1)
    # Find non-zero horizontal content span
    col_proj = ink.sum(axis=0)
    active_cols = np.where(col_proj > 0)[0]
    content_w = int(active_cols[-1] - active_cols[0] + 1) if len(active_cols) > 10 else w
    line_thresh = max(40.0, content_w * 0.30)

    # Collapse contiguous bright runs in row_proj into single peak center y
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
            if j - i <= 10:  # exclude thick solid banners
                peaks.append(peak_y)
            i = j
        else:
            i += 1

    # Group into quintets with consistent spacing d in [5, 42]
    staves: list[list[int]] = []
    used = set()
    for idx in range(len(peaks) - 4):
        if idx in used:
            continue
        p0 = peaks[idx]
        # Try pairing with next peak as line 2
        for j in range(idx + 1, min(len(peaks), idx + 4)):
            d = peaks[j] - p0
            if not (5 <= d <= 42):
                continue
            group = [p0, peaks[j]]
            group_indices = [idx, j]
            cur = peaks[j]
            tol = max(2.2, d * 0.24)
            ok = True
            for step_k in range(3):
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


def _remove_staff_lines(ink: np.ndarray, lines: list[int], d: float) -> np.ndarray:
    """Remove horizontal staff lines while preserving vertical/curved notation crossing them."""
    cleaned = ink.copy()
    h, w = cleaned.shape
    half_thick = max(1, int(round(d * 0.16)))
    probe = half_thick + 2
    for ly in lines:
        y0 = max(0, ly - half_thick)
        y1 = min(h, ly + half_thick + 1)
        above_y = max(0, ly - probe)
        below_y = min(h - 1, ly + probe)
        # Keep column if ink exists immediately above OR below the line thickness
        keep_col = (ink[above_y, :] > 0) | (ink[below_y, :] > 0)
        cleaned[y0:y1, ~keep_col] = 0
    return cleaned


def _find_barlines(staff_ink: np.ndarray, top_rel: int, bot_rel: int, d: float) -> list[int]:
    """Detect vertical barline x coordinates within a staff strip."""
    h, w = staff_ink.shape
    staff_h = max(1, bot_rel - top_rel)
    band = staff_ink[max(0, top_rel):min(h, bot_rel + 1), :]
    col_fill = band.sum(axis=0) / float(staff_h)
    strong = col_fill >= 0.78

    bar_xs: list[int] = []
    x = 0
    while x < w:
        if strong[x]:
            x2 = x
            while x2 < w and strong[x2]:
                x2 += 1
            width = x2 - x
            # Barlines are thin (not thick blocks)
            if width <= max(5, int(d * 0.45)):
                bar_xs.append((x + x2) // 2)
            x = x2
        else:
            x += 1

    # Filter barlines that are too close together (< 4*d apart)
    filtered: list[int] = []
    min_gap = max(25, int(d * 4.5))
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
    """Detect noteheads in one measure crop and convert to ScoreEvents."""
    h, w = cleaned_strip.shape
    x0 = max(0, x_start)
    x1 = min(w, x_end)
    if x1 - x0 < int(d * 1.5):
        return [ScoreEvent(id=_uid("ev"), type="rest", pitches=[], duration="whole")]

    crop = cleaned_strip[:, x0:x1]
    # Elliptical morphological opening removes thin stems & horizontal beams while leaving notehead blobs
    ry = max(1, int(round(d * 0.28)))
    rx = max(2, int(round(d * 0.36)))
    yy, xx = np.ogrid[-ry:ry + 1, -rx:rx + 1]
    struct = ((xx / max(1.0, rx)) ** 2 + (yy / max(1.0, ry)) ** 2) <= 1.0
    opened = ndimage.binary_opening(crop > 0, structure=struct)

    labeled, num_feats = ndimage.label(opened)
    slices = ndimage.find_objects(labeled)

    # Bottom line diatonic index: E4=30 (treble), G2=18 (bass)
    base_diatonic = 30 if clef == "treble" else 18
    bottom_line_y = float(y_lines_rel[4])

    raw_heads: list[tuple[float, float, int, float]] = []  # (cx, cy, diatonic_idx, fill_ratio)
    for idx_label, sl in enumerate(slices, start=1):
        if sl is None:
            continue
        ys, xs = sl
        bh = ys.stop - ys.start
        bw = xs.stop - xs.start
        if not (d * 0.45 <= bh <= d * 1.65 and d * 0.55 <= bw <= d * 2.3):
            continue
        aspect = bw / max(1.0, bh)
        if not (0.6 <= aspect <= 2.4):
            continue
        cy = (ys.start + ys.stop) / 2.0
        cx = (xs.start + xs.stop) / 2.0
        # Keep within reasonable ledger range (±5 ledger lines)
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
    for head in raw_heads:
        if clusters and abs(head[0] - clusters[-1][0][0]) <= d * 0.9:
            clusters[-1].append(head)
        else:
            clusters.append([head])

    # Infer rough durations from cluster count and notehead fill
    n_clusters = len(clusters)
    measure_w = max(1.0, x1 - x0)
    events: list[ScoreEvent] = []
    for c_idx, grp in enumerate(clusters):
        pitches: list[Pitch] = []
        seen = set()
        avg_fill = sum(g[3] for g in grp) / len(grp)
        for _, _, diat, _ in sorted(grp, key=lambda g: g[2]):
            if diat not in seen:
                seen.add(diat)
                pitches.append(_diatonic_to_pitch(diat))

        cx = grp[0][0]
        next_cx = clusters[c_idx + 1][0][0] if c_idx + 1 < n_clusters else measure_w
        gap_ratio = (next_cx - cx) / measure_w

        if n_clusters == 1 and avg_fill < 0.58:
            dur = "whole"
        elif avg_fill < 0.54 or (n_clusters == 2 and gap_ratio > 0.35):
            dur = "half"
        elif gap_ratio < 0.14 or n_clusters >= 7:
            dur = "eighth"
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
    images = rasterize_input_to_images(data, filename, max_pages=4)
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
    warnings: list[str] = []

    for page_idx, img in enumerate(images):
        gray = np.asarray(img.convert("L"), dtype=np.float32)
        thresh = _otsu_threshold(gray)
        ink = (gray < thresh).astype(np.uint8)
        staves = _detect_staves(ink)
        total_staves += len(staves)

        for s_idx, lines in enumerate(staves):
            d = float(lines[4] - lines[0]) / 4.0
            pad = int(round(d * 3.5))
            y0 = max(0, lines[0] - pad)
            y1 = min(ink.shape[0], lines[4] + pad)
            y_lines_rel = [ly - y0 for ly in lines]

            strip = ink[y0:y1, :]
            bar_xs = _find_barlines(strip, y_lines_rel[0], y_lines_rel[4], d)
            cleaned = _remove_staff_lines(strip, y_lines_rel, d)

            # Determine active x bounds of this staff
            staff_band = strip[y_lines_rel[0]:y_lines_rel[4] + 1, :]
            active_x = np.where(staff_band.sum(axis=0) > 0)[0]
            if len(active_x) < 20:
                continue
            left_x = int(active_x[0])
            right_x = int(active_x[-1])

            # Smart clef/key-sig boundary instead of blindly chopping off intro notes at left_x + 5.2*d!
            # Only skip the minimal clef width when no initial barline separates the clef from intro notes.
            default_skip = int(d * (3.2 if s_idx == 0 else 2.6))
            music_start_x = left_x + default_skip
            # Check for a thick-thin repeat-start barline near the left edge
            staff_h = max(1, y_lines_rel[4] - y_lines_rel[0])
            col_fill = staff_band.sum(axis=0) / float(staff_h)
            near_left_thick = np.where((col_fill[: min(strip.shape[1], left_x + int(d * 8))] >= 0.82))[0]
            sys_has_repeat_start = False
            if len(near_left_thick) >= 3:
                # Look for two repeat dots just to the right of thick barline
                dot_x0 = int(near_left_thick[-1]) + max(2, int(d * 0.25))
                dot_x1 = min(strip.shape[1], dot_x0 + int(d * 1.4))
                mid_y = (y_lines_rel[0] + y_lines_rel[4]) // 2
                if dot_x1 > dot_x0 and strip[max(0, mid_y - int(d)):min(strip.shape[0], mid_y + int(d)), dot_x0:dot_x1].sum() > d * 0.8:
                    sys_has_repeat_start = True

            # Check for repeat-end dots right before inner barlines
            def _is_repeat_end_bar(bx: int) -> bool:
                d_x0 = max(0, bx - int(d * 1.5))
                d_x1 = max(d_x0 + 1, bx - int(d * 0.25))
                mid_y = (y_lines_rel[0] + y_lines_rel[4]) // 2
                # Thick bar slightly to right of bx or high fill
                thick_band = col_fill[max(0, bx - 2):min(len(col_fill), bx + max(4, int(d * 0.5)))]
                has_thick = bool(np.sum(thick_band >= 0.78) >= max(2, int(d * 0.22)))
                dots_band = strip[max(0, mid_y - int(d)):min(strip.shape[0], mid_y + int(d)), d_x0:d_x1]
                return has_thick and bool(dots_band.sum() > d * 1.1)

            inner_bars = [bx for bx in bar_xs if bx > music_start_x + d * 1.8 and bx < right_x - d * 1.2]

            if not inner_bars:
                # Split evenly into 4 measures if barlines were faint
                seg_w = max(1, (right_x - music_start_x) // 4)
                boundaries = [music_start_x + k * seg_w for k in range(4)] + [right_x]
            else:
                boundaries = [music_start_x] + inner_bars + [right_x]

            for b_i in range(len(boundaries) - 1):
                evs = _detect_notes_in_measure(
                    cleaned,
                    boundaries[b_i] + int(d * 0.25),
                    boundaries[b_i + 1] - int(d * 0.25),
                    y_lines_rel,
                    d,
                    clef="treble",
                )
                total_notes += sum(len(e.pitches) for e in evs if e.type == "note")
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
                        staves={f"{part_id}:0": StaffData(events=evs)},
                    )
                )

    if not all_measures:
        warnings.append(
            "本地视觉算法未检测到清晰的五线谱谱行（可能是简谱、拍照倾斜或分辨率偏低）。建议开启「AI 多模态识谱」以获得高精度识别，或直接在画布上手动编辑。"
        )
        # Provide an editable 4-measure starter scaffold so workflow never breaks
        for i in range(4):
            all_measures.append(
                Measure(
                    id=_uid("m"),
                    number=i + 1,
                    barline="final" if i == 3 else "normal",
                    staves={
                        f"{part_id}:0": StaffData(
                            events=[ScoreEvent(id=_uid("ev"), type="rest", pitches=[], duration="whole")]
                        )
                    },
                )
            )
        confidence = 0.15
    else:
        if not all_measures[-1].repeatEnd:
            all_measures[-1].barline = "final"
        confidence = min(0.82, 0.45 + min(0.35, total_notes / max(1.0, len(all_measures) * 6.0) * 0.35))
        warnings.append(
            f"本地 OMR 已识别 {total_staves} 行五线谱、{len(all_measures)} 个小节与 {total_notes} 个音符。复杂拍号、临时升降号或连线可在工作台中一键微调，或使用「AI 多模态识谱」进一步提升准确度。"
        )

    title = filename.rsplit(".", 1)[0]
    score = ScoreDocument(
        title=title,
        subtitle="图片/PDF 识别乐谱",
        composer="",
        defaultTempo=96.0,
        defaultTimeSignature=TimeSignature(beats=4, beatType=4),
        defaultKeySignature=0,
        parts=[Part(id=part_id, name="识别声部", instrument="piano", clef="treble")],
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
