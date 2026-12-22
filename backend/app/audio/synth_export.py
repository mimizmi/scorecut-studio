from __future__ import annotations

import math
import wave
from pathlib import Path

import numpy as np

from ..models import Pitch, ProjectData, ScoreDocument, TimeSignature

STEP_TO_SEMITONE = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
DURATION_BEATS = {
    "whole": 4.0,
    "half": 2.0,
    "quarter": 1.0,
    "eighth": 0.5,
    "16th": 0.25,
    "32nd": 0.125,
}


def _pitch_to_midi(p: Pitch) -> int:
    return max(12, min(120, (p.octave + 1) * 12 + STEP_TO_SEMITONE[p.step] + p.alter))


def _pitch_to_hz(p: Pitch) -> float:
    midi = _pitch_to_midi(p)
    return 440.0 * (2.0 ** ((midi - 69) / 12.0))


def _event_beats(ev) -> float:
    eb = DURATION_BEATS.get(ev.duration, 1.0)
    if ev.dots == 1:
        eb *= 1.5
    elif ev.dots == 2:
        eb *= 1.75
    if ev.tuplet and ev.tuplet.actual > 0:
        eb *= ev.tuplet.normal / max(1, ev.tuplet.actual)
    return max(0.125, eb)


def _staff_event_beats_list(events, ts: TimeSignature) -> list[float]:
    cap = max(0.25, ts.beats * (4.0 / max(1, ts.beatType)))
    if (
        len(events) == 1
        and events[0].type == "rest"
        and events[0].duration == "whole"
        and getattr(events[0], "dots", 0) == 0
    ):
        return [cap]
    return [_event_beats(e) for e in events]


def _measure_effective_qbeats(measure, ts: TimeSignature) -> float:
    cap = max(0.25, ts.beats * (4.0 / max(1, ts.beatType)))
    max_b = 0.0
    for st in measure.staves.values():
        if not st or not st.events:
            continue
        s = sum(_staff_event_beats_list(st.events, ts))
        if s > max_b:
            max_b = s
    return max_b if max_b > 0.01 else cap


def _has_repeat_start(m) -> bool:
    return bool(getattr(m, "repeatStart", False) or m.barline == "repeat-start")


def _has_repeat_end(m) -> bool:
    return bool(getattr(m, "repeatEnd", False) or m.barline == "repeat-end")


def _parse_ending_numbers(raw: str | None) -> list[int]:
    if not raw:
        return [1]
    s = raw.replace(".", ",").replace(" ", ",").replace("。", ",").replace("，", ",").replace("–", "-").replace("—", "-")
    out: set[int] = set()
    for part in s.split(","):
        p = part.strip()
        if not p:
            continue
        if "-" in p:
            a_s, b_s = p.split("-", 1)
            try:
                a, b = int(a_s), int(b_s)
                if 1 <= a <= b <= 16:
                    out.update(range(a, b + 1))
            except ValueError:
                pass
        else:
            try:
                n = int(p)
                if 1 <= n <= 16:
                    out.add(n)
            except ValueError:
                pass
    return sorted(out) if out else [1]


def _resolve_volta_spans(measures) -> dict[int, tuple[list[int], int]]:
    """Map startIdx -> (ending_nums, endIdx)."""
    spans: dict[int, tuple[list[int], int]] = {}
    n = len(measures)
    i = 0
    while i < n:
        end_info = getattr(measures[i], "ending", None)
        if not end_info:
            i += 1
            continue
        label = (end_info.numbers or "1").strip() or "1"
        start_idx = i
        end_idx = i
        if end_info.position == "single":
            spans[start_idx] = (_parse_ending_numbers(label), end_idx)
            i += 1
            continue
        j = i + 1
        while j < n:
            next_end = getattr(measures[j], "ending", None)
            if next_end:
                same = (next_end.numbers or "1").strip() == label
                if same and next_end.position == "middle":
                    end_idx = j
                    j += 1
                    continue
                if same and next_end.position == "end":
                    end_idx = j
                    j += 1
                    break
                break
            break
        spans[start_idx] = (_parse_ending_numbers(label), end_idx)
        i = max(i + 1, end_idx + 1)
    return spans


def expand_playback_sequence(score: ScoreDocument) -> list[int]:
    """Expand repeats, multi-measure 1st/2nd endings, D.S./D.C./Segno/Coda/Fine identically to timingEngine.ts."""
    measures = score.measures
    n = len(measures)
    if n == 0:
        return []
    span_by_start = _resolve_volta_spans(measures)
    segno_idx = next((i for i, m in enumerate(measures) if getattr(m, "segno", False)), -1)
    coda_idx = next((i for i, m in enumerate(measures) if getattr(m, "coda", False)), -1)

    seq: list[int] = []
    max_steps = max(64, n * 6)
    idx = 0
    section_start = 0
    active_pass = 1
    repeat_pass_done: dict[int, int] = {}
    ds_dc_taken = False
    ds_dc_mode = "none"
    jumped_into_repeat_start = False

    while 0 <= idx < n and len(seq) < max_steps:
        m = measures[idx]
        if _has_repeat_start(m) and not jumped_into_repeat_start:
            section_start = idx
            if not ds_dc_taken:
                active_pass = 1
        jumped_into_repeat_start = False

        if idx in span_by_start:
            nums, end_idx = span_by_start[idx]
            if ds_dc_taken:
                next_sp = span_by_start.get(end_idx + 1)
                if next_sp and max(next_sp[0]) > max(nums):
                    idx = end_idx + 1
                    continue
            elif active_pass not in nums:
                idx = end_idx + 1
                continue

        seq.append(idx)

        nav = getattr(m, "navJump", None)
        if ds_dc_taken:
            if ds_dc_mode == "fine" and nav == "Fine":
                break
            if ds_dc_mode == "coda" and nav == "To Coda" and coda_idx >= 0 and coda_idx != idx:
                ds_dc_mode = "none"
                idx = coda_idx
                continue
        elif nav and (nav.startswith("D.C.") or nav.startswith("D.S.")):
            target = (segno_idx if segno_idx >= 0 else 0) if nav.startswith("D.S.") else 0
            ds_dc_taken = True
            ds_dc_mode = "fine" if "al Fine" in nav else ("coda" if "al Coda" in nav else "none")
            idx = target
            active_pass = 1
            jumped_into_repeat_start = True
            continue

        if _has_repeat_end(m) and not ds_dc_taken:
            done_count = repeat_pass_done.get(idx, 0) + 1
            times = max(2, min(8, int(getattr(m, "repeatTimes", 2) or 2)))
            if done_count < times:
                repeat_pass_done[idx] = done_count
                jump_target = max(0, min(idx, section_start))
                active_pass = done_count + 1
                idx = jump_target
                jumped_into_repeat_start = True
                continue
            else:
                repeat_pass_done.pop(idx, None)
                active_pass = 1
                section_start = idx + 1

        idx += 1

    return seq


def compute_measure_timings(
    score: ScoreDocument,
    count_in_measures: int = 0,
) -> tuple[list[tuple[int, float, float, int, float, float]], float]:
    """
    Compute exact expanded (measureIdx, startSec, endSec, beatsPerMeasure, beatType, effectiveQBeats)
    for every playback step, matching frontend timingEngine.ts bit-for-bit!
    """
    n = len(score.measures)
    if n == 0:
        return [], 0.0

    cur_tempo = score.defaultTempo
    cur_ts = score.defaultTimeSignature
    canon_durs: list[float] = []
    canon_beats: list[float] = []
    canon_ts: list[TimeSignature] = []
    canon_tempo: list[float] = []
    for m in score.measures:
        if m.tempo is not None:
            cur_tempo = m.tempo
        if m.timeSignature is not None:
            cur_ts = m.timeSignature
        canon_ts.append(cur_ts)
        canon_tempo.append(cur_tempo)
        m_beats = _measure_effective_qbeats(m, cur_ts)
        canon_beats.append(m_beats)
        canon_durs.append(m_beats * (60.0 / cur_tempo))

    seq = expand_playback_sequence(score)
    s_count = len(seq)
    if s_count == 0:
        return [], 0.0

    first_m_idx = seq[0]
    first_ts = canon_ts[first_m_idx]
    first_full_dur = (first_ts.beats * (4.0 / max(1, first_ts.beatType))) * (60.0 / max(20.0, canon_tempo[first_m_idx]))
    count_in_sec = max(0, count_in_measures) * first_full_dur

    step_sync_map = getattr(score, "stepSyncStartSecs", None) or {}
    seen_anchor: set[int] = set()
    anchors: list[tuple[int, float]] = []
    step_durs: list[float] = []
    prev_anchor_sec = -1.0

    for s_idx, m_idx in enumerate(seq):
        step_durs.append(canon_durs[m_idx])
        m = score.measures[m_idx]
        key = str(s_idx)
        if key in step_sync_map and step_sync_map[key] is not None:
            safe_sec = max(prev_anchor_sec + 0.05, max(0.0, float(step_sync_map[key])))
            anchors.append((s_idx, safe_sec))
            prev_anchor_sec = safe_sec
            seen_anchor.add(m_idx)
        elif m_idx not in seen_anchor and m.syncStartSec is not None:
            seen_anchor.add(m_idx)
            safe_sec = max(prev_anchor_sec + 0.05, max(0.0, float(m.syncStartSec)))
            anchors.append((s_idx, safe_sec))
            prev_anchor_sec = safe_sec

    starts = [0.0] * (s_count + 1)
    if not anchors:
        t = 0.0
        for i in range(s_count):
            starts[i] = t
            t += step_durs[i]
        starts[s_count] = t
    else:
        lead_scale = 1.0
        tail_scale = 1.0
        if len(anchors) >= 2:
            i0, t0 = anchors[0]
            i1, t1 = anchors[1]
            lead_nom = sum(step_durs[i0:i1])
            if lead_nom > 0.01:
                lead_scale = max(0.25, min(4.0, (t1 - t0) / lead_nom))
            il0, tl0 = anchors[-2]
            il1, tl1 = anchors[-1]
            tail_nom = sum(step_durs[il0:il1])
            if tail_nom > 0.01:
                tail_scale = max(0.25, min(4.0, (tl1 - tl0) / tail_nom))

        first_idx, first_t = anchors[0]
        starts[first_idx] = first_t
        for i in range(first_idx - 1, -1, -1):
            starts[i] = max(0.0, starts[i + 1] - step_durs[i] * lead_scale)
        for a_i in range(len(anchors) - 1):
            i0, t0 = anchors[a_i]
            i1, t1 = anchors[a_i + 1]
            span = max(0.05, t1 - t0)
            nom_sum = sum(step_durs[i0:i1]) or 1.0
            cur = t0
            for k in range(i0, i1):
                starts[k] = cur
                cur += span * (step_durs[k] / nom_sum)
            starts[i1] = t1
        last_idx, last_t = anchors[-1]
        starts[last_idx] = last_t
        for i in range(last_idx, s_count):
            starts[i + 1] = starts[i] + step_durs[i] * tail_scale

    result: list[tuple[int, float, float, int, float, float]] = []
    for s_idx, m_idx in enumerate(seq):
        s = starts[s_idx] + count_in_sec
        e = max(s + 0.05, starts[s_idx + 1] + count_in_sec)
        result.append((m_idx, s, e, canon_ts[m_idx].beats, float(canon_ts[m_idx].beatType), canon_beats[m_idx]))
    return result, count_in_sec


def _synth_piano_note(freq: float, dur_sec: float, sr: int, vel: float = 0.22) -> np.ndarray:
    """Warm acoustic-style piano tone with gentle overtones and natural decay."""
    total_dur = min(6.0, dur_sec + 0.22)
    n = max(1, int(total_dur * sr))
    t = np.arange(n, dtype=np.float32) / float(sr)

    # Rich harmonic series attenuated naturally for higher frequencies
    brightness = max(0.25, min(1.0, 900.0 / max(150.0, freq)))
    sig = (
        1.00 * np.sin(2.0 * math.pi * freq * t) * np.exp(-t * 1.4)
        + 0.42 * brightness * np.sin(2.0 * math.pi * 2.0 * freq * t) * np.exp(-t * 2.8)
        + 0.18 * brightness * np.sin(2.0 * math.pi * 3.0 * freq * t) * np.exp(-t * 4.5)
        + 0.08 * brightness * np.sin(2.0 * math.pi * 4.0 * freq * t) * np.exp(-t * 6.5)
    )

    # Crisp soft hammer attack (6ms) + clean release at dur_sec
    attack_n = min(n, max(1, int(0.006 * sr)))
    env = np.ones(n, dtype=np.float32)
    env[:attack_n] = np.linspace(0.0, 1.0, attack_n, dtype=np.float32)

    rel_start = min(n, int(dur_sec * sr))
    if rel_start < n:
        rel_n = n - rel_start
        env[rel_start:] *= np.linspace(1.0, 0.0, rel_n, dtype=np.float32) ** 1.8

    return (sig * env * vel).astype(np.float32)


def _synth_click(sr: int, accent: bool = False) -> np.ndarray:
    dur = 0.045
    n = int(dur * sr)
    t = np.arange(n, dtype=np.float32) / float(sr)
    freq = 1480.0 if accent else 980.0
    sig = np.sin(2.0 * math.pi * freq * t) * np.exp(-t * 85.0)
    return (sig * (0.45 if accent else 0.28)).astype(np.float32)


def _write_stereo_wav(path: Path, left: np.ndarray, right: np.ndarray, sr: int = 44100) -> None:
    peak = max(float(np.max(np.abs(left))), float(np.max(np.abs(right))), 1e-6)
    if peak > 0.94:
        scale = 0.94 / peak
        left = left * scale
        right = right * scale
    interleaved = np.empty((left.size * 2,), dtype=np.int16)
    interleaved[0::2] = np.clip(left * 32767.0, -32768, 32767).astype(np.int16)
    interleaved[1::2] = np.clip(right * 32767.0, -32768, 32767).astype(np.int16)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(interleaved.tobytes())


def render_score_and_metronome_wavs(
    project: ProjectData,
    total_duration_sec: float,
    out_dir: Path,
    include_score: bool,
    include_metronome: bool,
    include_count_in_clicks: bool = True,
) -> tuple[Path | None, Path | None]:
    sr = 44100
    n_samples = max(sr, int(math.ceil((total_duration_sec + 0.5) * sr)))
    timings, count_in_sec = compute_measure_timings(project.score, project.videoConfig.countInMeasures)

    score_wav: Path | None = None
    metro_wav: Path | None = None

    if include_score and timings:
        left = np.zeros(n_samples, dtype=np.float32)
        right = np.zeros(n_samples, dtype=np.float32)
        for part in project.score.parts:
            if part.muted:
                continue
            staves = 2 if part.clef == "grand" else 1
            for si in range(staves):
                pan = 0.14 if (staves == 2 and si == 0) else (-0.14 if (staves == 2 and si == 1) else 0.0)
                l_gain = math.sqrt(0.5 * (1.0 - pan)) * part.volume
                r_gain = math.sqrt(0.5 * (1.0 + pan)) * part.volume

                # Merge tied notes across events/barlines so ties sustain naturally without re-striking
                scheduled_notes: list[list] = []  # [start_sec, dur_sec, hz, vel]
                open_ties: dict[int, list] = {}  # midi -> [note_entry, expected_next_sec]

                for m_idx, m_start, m_end, beats_num, beat_type, eff_qbeats in timings:
                    measure = project.score.measures[m_idx]
                    m_total_qbeats = max(0.1, eff_qbeats)
                    m_dur = max(0.05, m_end - m_start)
                    sdata = measure.staves.get(f"{part.id}:{si}")
                    if not sdata or not sdata.events:
                        continue

                    ts_obj = TimeSignature(beats=beats_num, beatType=max(1, int(round(beat_type))))
                    eb_list = _staff_event_beats_list(sdata.events, ts_obj)
                    q_cursor = 0.0

                    for e_idx, ev in enumerate(sdata.events):
                        eb = eb_list[e_idx] if e_idx < len(eb_list) else 1.0
                        ev_start = m_start + (q_cursor / m_total_qbeats) * m_dur
                        ev_dur = (eb / m_total_qbeats) * m_dur
                        q_cursor += eb

                        grace_list = getattr(ev, "graceNotes", None) or []
                        if grace_list and ev.type == "note":
                            g_step = min(0.085, ev_dur * 0.22 / max(1, len(grace_list)))
                            for g_i, gp in enumerate(grace_list):
                                g_start = max(0.0, ev_start - (len(grace_list) - g_i) * g_step)
                                scheduled_notes.append([g_start, g_step * 0.9, _pitch_to_hz(gp), 0.14])

                        if ev.type == "note" and ev.pitches:
                            per_vel = 0.24 / math.sqrt(max(1, len(ev.pitches)))
                            for p in ev.pitches:
                                midi = _pitch_to_midi(p)
                                tie_entry = open_ties.get(midi)
                                if tie_entry is not None and abs(ev_start - tie_entry[1]) < 0.045:
                                    tie_entry[0][1] += ev_dur * 0.98
                                    if p.tiedToNext:
                                        tie_entry[1] = ev_start + ev_dur
                                    else:
                                        open_ties.pop(midi, None)
                                else:
                                    entry = [ev_start, max(0.06, ev_dur * (1.0 if p.tiedToNext else 0.96)), _pitch_to_hz(p), per_vel]
                                    scheduled_notes.append(entry)
                                    if p.tiedToNext:
                                        open_ties[midi] = [entry, ev_start + ev_dur]
                                    else:
                                        open_ties.pop(midi, None)
                        else:
                            open_ties.clear()

                for st_sec, d_sec, hz, vel in scheduled_notes:
                    st_samp = int(round(st_sec * sr))
                    note_sig = _synth_piano_note(hz, max(0.06, d_sec), sr, vel=vel)
                    end_samp = min(n_samples, st_samp + len(note_sig))
                    if 0 <= st_samp < n_samples and end_samp > st_samp:
                        seg = note_sig[: end_samp - st_samp]
                        left[st_samp:end_samp] += seg * l_gain
                        right[st_samp:end_samp] += seg * r_gain

        score_wav = out_dir / "score_synth.wav"
        _write_stereo_wav(score_wav, left, right, sr=sr)

    if (include_metronome or (include_count_in_clicks and count_in_sec > 0.01)) and timings:
        buf = np.zeros(n_samples, dtype=np.float32)
        hi_click = _synth_click(sr, accent=True)
        lo_click = _synth_click(sr, accent=False)

        def _add_click(t_sec: float, accent: bool) -> None:
            idx = int(round(t_sec * sr))
            c = hi_click if accent else lo_click
            end = min(n_samples, idx + len(c))
            if 0 <= idx < n_samples and end > idx:
                buf[idx:end] += c[: end - idx]

        # Count-in clicks
        if count_in_sec > 0.01 and project.videoConfig.countInMeasures > 0:
            first_beats = timings[0][3]
            ci_measures = project.videoConfig.countInMeasures
            ci_m_dur = count_in_sec / ci_measures
            for cm in range(ci_measures):
                for b in range(first_beats):
                    t_c = cm * ci_m_dur + (b / first_beats) * ci_m_dur
                    _add_click(t_c, accent=(b == 0))

        # Song measure clicks if metronome is included
        if include_metronome:
            for _, m_start, m_end, _, beat_type, eff_qbeats in timings:
                m_dur = m_end - m_start
                beat_unit_q = 4.0 / max(1.0, beat_type)
                eff_beats_count = max(1, int(round(eff_qbeats / beat_unit_q)))
                for b in range(eff_beats_count):
                    _add_click(
                        m_start + ((b * beat_unit_q) / max(0.1, eff_qbeats)) * m_dur,
                        accent=(b == 0),
                    )

        metro_wav = out_dir / "metronome.wav"
        _write_stereo_wav(metro_wav, buf, buf, sr=sr)

    return score_wav, metro_wav
