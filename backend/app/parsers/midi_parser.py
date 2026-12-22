from __future__ import annotations

import io
import uuid
from collections import defaultdict

import mido

from ..models import (
    Measure,
    Part,
    Pitch,
    ScoreDocument,
    ScoreEvent,
    StaffData,
    TimeSignature,
)

MIDI_TO_PITCH_SHARP = [
    ("C", 0), ("C", 1), ("D", 0), ("D", 1), ("E", 0), ("F", 0),
    ("F", 1), ("G", 0), ("G", 1), ("A", 0), ("A", 1), ("B", 0),
]
MIDI_TO_PITCH_FLAT = [
    ("C", 0), ("D", -1), ("D", 0), ("E", -1), ("E", 0), ("F", 0),
    ("G", -1), ("G", 0), ("A", -1), ("A", 0), ("B", -1), ("B", 0),
]
STEP_TO_SEMITONE = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
DURATION_BEATS = {
    "whole": 4.0,
    "half": 2.0,
    "quarter": 1.0,
    "eighth": 0.5,
    "16th": 0.25,
    "32nd": 0.125,
}


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


def _midi_to_pitch(note: int, prefer_flat: bool = False) -> Pitch:
    octave = max(1, min(8, (note // 12) - 1))
    table = MIDI_TO_PITCH_FLAT if prefer_flat else MIDI_TO_PITCH_SHARP
    step, alter = table[note % 12]
    return Pitch(step=step, octave=octave, alter=alter)


def _pitch_to_midi(p: Pitch) -> int:
    return max(12, min(120, (p.octave + 1) * 12 + STEP_TO_SEMITONE[p.step] + p.alter))


def _split_duration_to_units(beats: float) -> list[tuple[str, int]]:
    """Decompose a positive beat span into standard duration+dots units."""
    units = [
        (4.0, "whole", 0),
        (3.0, "half", 1),
        (2.0, "half", 0),
        (1.5, "quarter", 1),
        (1.0, "quarter", 0),
        (0.75, "eighth", 1),
        (0.5, "eighth", 0),
        (0.375, "16th", 1),
        (0.25, "16th", 0),
        (0.125, "32nd", 0),
    ]
    out: list[tuple[str, int]] = []
    rem = round(beats * 8) / 8.0
    while rem >= 0.12:
        matched = False
        for val, dname, dots in units:
            if val <= rem + 0.01:
                out.append((dname, dots))
                rem = round((rem - val) * 8) / 8.0
                matched = True
                break
        if not matched:
            break
    return out or [("16th", 0)]


def _events_for_measure(
    notes_in_measure: list[tuple[float, float, int]],
    measure_beats: float,
    prefer_flat: bool,
) -> list[ScoreEvent]:
    """Quantize (start_beat_in_measure, dur_beats, midi_note) into sequential ScoreEvents."""
    if not notes_in_measure:
        return [ScoreEvent(id=_uid("ev"), type="rest", pitches=[], duration="whole")]

    # Group notes by quantized start beat (1/4 beat = 16th resolution)
    buckets: dict[float, list[tuple[float, int]]] = defaultdict(list)
    for st, dur, midi in notes_in_measure:
        q_st = round(st * 4.0) / 4.0
        q_st = max(0.0, min(measure_beats - 0.25, q_st))
        q_dur = max(0.25, round(dur * 4.0) / 4.0)
        buckets[q_st].append((q_dur, midi))

    starts = sorted(buckets.keys())
    events: list[ScoreEvent] = []
    cursor = 0.0

    for idx, st in enumerate(starts):
        if st > cursor + 0.05:
            for dname, dots in _split_duration_to_units(st - cursor):
                events.append(ScoreEvent(id=_uid("ev"), type="rest", pitches=[], duration=dname, dots=dots))
            cursor = st

        next_st = starts[idx + 1] if idx + 1 < len(starts) else measure_beats
        max_span = max(0.25, next_st - cursor)
        group = buckets[st]
        # Representative duration clamped to next onset
        avg_dur = min(max_span, max(g[0] for g in group))
        # Deduplicate pitches
        seen_midi = sorted({g[1] for g in group})
        pitches = [_midi_to_pitch(m, prefer_flat=prefer_flat) for m in seen_midi[:6]]

        units = _split_duration_to_units(avg_dur)
        for u_idx, (dname, dots) in enumerate(units):
            ev_pitches = [
                Pitch(
                    step=p.step,
                    octave=p.octave,
                    alter=p.alter,
                    tiedToNext=(u_idx < len(units) - 1),
                )
                for p in pitches
            ]
            events.append(
                ScoreEvent(
                    id=_uid("ev"),
                    type="note",
                    pitches=ev_pitches,
                    duration=dname,
                    dots=dots,
                )
            )
            step_val = DURATION_BEATS[dname] * (1.5 if dots == 1 else 1.0)
            cursor = round((cursor + step_val) * 8) / 8.0

        # If note ended before next_st, fill rest
        if cursor < next_st - 0.05:
            for dname, dots in _split_duration_to_units(next_st - cursor):
                events.append(ScoreEvent(id=_uid("ev"), type="rest", pitches=[], duration=dname, dots=dots))
            cursor = next_st

    if cursor < measure_beats - 0.05:
        for dname, dots in _split_duration_to_units(measure_beats - cursor):
            events.append(ScoreEvent(id=_uid("ev"), type="rest", pitches=[], duration=dname, dots=dots))

    return events


def parse_midi_bytes(data: bytes, filename: str = "score.mid") -> ScoreDocument:
    mid = mido.MidiFile(file=io.BytesIO(data))
    tpb = max(1, mid.ticks_per_beat)

    tempo_bpm = 100.0
    ts = TimeSignature(beats=4, beatType=4)
    key_fifths = 0

    # Extract notes per track: list of (start_beat, dur_beats, midi_note)
    track_notes: list[tuple[str, list[tuple[float, float, int]]]] = []

    for t_idx, track in enumerate(mid.tracks):
        abs_ticks = 0
        t_name = f"轨道 {t_idx + 1}"
        active: dict[tuple[int, int], float] = {}
        notes: list[tuple[float, float, int]] = []
        for msg in track:
            abs_ticks += msg.time
            beat = abs_ticks / tpb
            if msg.type == "track_name" and msg.name:
                t_name = msg.name.strip()
            elif msg.type == "set_tempo":
                tempo_bpm = round(max(20.0, min(320.0, mido.tempo2bpm(msg.tempo))), 1)
            elif msg.type == "time_signature":
                ts = TimeSignature(
                    beats=max(1, min(16, msg.numerator)),
                    beatType=max(1, min(16, msg.denominator)),
                )
            elif msg.type == "note_on" and msg.velocity > 0:
                if msg.channel == 9:  # skip percussion channel
                    continue
                active[(msg.channel, msg.note)] = beat
            elif msg.type == "note_off" or (msg.type == "note_on" and msg.velocity == 0):
                key = (getattr(msg, "channel", 0), msg.note)
                if key in active:
                    st = active.pop(key)
                    dur = max(0.125, beat - st)
                    notes.append((st, dur, msg.note))
        if notes:
            track_notes.append((t_name, notes))

    if not track_notes:
        raise ValueError("MIDI file contains no melodic notes.")

    measure_beats = ts.beats * (4.0 / ts.beatType)
    max_beat = max(st + dur for _, nlist in track_notes for st, dur, _ in nlist)
    num_measures = max(1, min(256, int((max_beat + measure_beats - 0.01) // measure_beats)))

    prefer_flat = key_fifths < 0
    parts: list[Part] = []
    measures = [
        Measure(
            id=_uid("m"),
            number=i + 1,
            barline="final" if i == num_measures - 1 else "normal",
            staves={},
        )
        for i in range(num_measures)
    ]

    # Limit to at most 4 melodic tracks so visual layout stays clean
    for p_idx, (t_name, notes) in enumerate(track_notes[:4]):
        part_id = f"part_{p_idx + 1}"
        pitches_only = [n[2] for n in notes]
        low, high = min(pitches_only), max(pitches_only)
        use_grand = (high - low > 18 and low < 57 and high > 64) or (len(track_notes) == 1 and low < 55 and high > 62)

        if use_grand:
            clef = "grand"
        elif sum(pitches_only) / len(pitches_only) < 57:
            clef = "bass"
        else:
            clef = "treble"

        parts.append(
            Part(
                id=part_id,
                name=t_name or f"声部 {p_idx + 1}",
                instrument="piano",
                clef=clef,
                volume=0.85,
            )
        )

        # Bucket notes per measure and staff
        for m_idx in range(num_measures):
            m_start = m_idx * measure_beats
            m_end = m_start + measure_beats
            if use_grand:
                rh = [
                    (st - m_start, min(dur, m_end - st), midi)
                    for st, dur, midi in notes
                    if m_start <= st < m_end and midi >= 60
                ]
                lh = [
                    (st - m_start, min(dur, m_end - st), midi)
                    for st, dur, midi in notes
                    if m_start <= st < m_end and midi < 60
                ]
                measures[m_idx].staves[f"{part_id}:0"] = StaffData(
                    events=_events_for_measure(rh, measure_beats, prefer_flat)
                )
                measures[m_idx].staves[f"{part_id}:1"] = StaffData(
                    events=_events_for_measure(lh, measure_beats, prefer_flat)
                )
            else:
                local = [
                    (st - m_start, min(dur, m_end - st), midi)
                    for st, dur, midi in notes
                    if m_start <= st < m_end
                ]
                measures[m_idx].staves[f"{part_id}:0"] = StaffData(
                    events=_events_for_measure(local, measure_beats, prefer_flat)
                )

    title = filename.rsplit(".", 1)[0]
    return ScoreDocument(
        title=title,
        subtitle="MIDI 导入乐谱",
        composer="",
        defaultTempo=tempo_bpm,
        defaultTimeSignature=ts,
        defaultKeySignature=key_fifths,
        parts=parts,
        measures=measures,
    )


def _midi_safe_ascii(text: str, fallback: str = "Track") -> str:
    cleaned = text.encode("ascii", errors="ignore").decode("ascii").strip()
    return cleaned or fallback


def export_midi(score: ScoreDocument) -> bytes:
    """Export canonical ScoreDocument to standard Type 1 MIDI file bytes."""
    mid = mido.MidiFile(ticks_per_beat=480)
    tpb = 480

    # Meta tempo/time track
    meta = mido.MidiTrack()
    meta.append(mido.MetaMessage("track_name", name=_midi_safe_ascii(score.title, "ScoreCut"), time=0))
    meta.append(mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(score.defaultTempo), time=0))
    meta.append(
        mido.MetaMessage(
            "time_signature",
            numerator=score.defaultTimeSignature.beats,
            denominator=score.defaultTimeSignature.beatType,
            time=0,
        )
    )
    mid.tracks.append(meta)

    for p_idx, part in enumerate(score.parts):
        track = mido.MidiTrack()
        track.append(mido.MetaMessage("track_name", name=_midi_safe_ascii(part.name, f"Part {p_idx + 1}"), time=0))
        ch = p_idx % 9
        staves = 2 if part.clef == "grand" else 1

        # Collect absolute (tick, is_on, midi_note, vel)
        raw_msgs: list[tuple[int, int, int, int]] = []
        abs_beat = 0.0
        cur_ts = score.defaultTimeSignature
        for m in score.measures:
            if m.timeSignature:
                cur_ts = m.timeSignature
            m_beats = cur_ts.beats * (4.0 / cur_ts.beatType)
            for si in range(staves):
                sdata = m.staves.get(f"{part.id}:{si}")
                if not sdata:
                    continue
                b = abs_beat
                for ev in sdata.events:
                    eb = DURATION_BEATS[ev.duration] * (1.5 if ev.dots == 1 else (1.75 if ev.dots == 2 else 1.0))
                    if ev.tuplet:
                        eb *= ev.tuplet.normal / max(1, ev.tuplet.actual)
                    if ev.type == "note" and ev.pitches:
                        t_on = int(round(b * tpb))
                        t_off = int(round((b + eb * 0.94) * tpb))
                        for p in ev.pitches:
                            mn = _pitch_to_midi(p)
                            raw_msgs.append((t_on, 1, mn, 88))
                            raw_msgs.append((max(t_on + 10, t_off), 0, mn, 0))
                    b += eb
            abs_beat += m_beats

        raw_msgs.sort(key=lambda x: (x[0], x[1]))
        prev_tick = 0
        for tick, is_on, mn, vel in raw_msgs:
            delta = max(0, tick - prev_tick)
            prev_tick = tick
            if is_on:
                track.append(mido.Message("note_on", channel=ch, note=mn, velocity=vel, time=delta))
            else:
                track.append(mido.Message("note_off", channel=ch, note=mn, velocity=0, time=delta))
        mid.tracks.append(track)

    buf = io.BytesIO()
    mid.save(file=buf)
    return buf.getvalue()
