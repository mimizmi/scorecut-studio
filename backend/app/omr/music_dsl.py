from __future__ import annotations

import re
import uuid
import numpy as np
from PIL import Image

from ..models import Pitch, ScoreEvent, TimeSignature

FIFTHS_TO_TONIC_PC: dict[int, int] = {
    -7: 11, -6: 6, -5: 1, -4: 8, -3: 3, -2: 10, -1: 5,
    0: 0, 1: 7, 2: 2, 3: 9, 4: 4, 5: 11, 6: 6, 7: 1,
}

DEGREE_SEMITONES = {1: 0, 2: 2, 3: 4, 4: 5, 5: 7, 6: 9, 7: 11}

SHARP_TABLE: list[tuple[str, int]] = [
    ("C", 0), ("C", 1), ("D", 0), ("D", 1), ("E", 0), ("F", 0),
    ("F", 1), ("G", 0), ("G", 1), ("A", 0), ("A", 1), ("B", 0),
]
FLAT_TABLE: list[tuple[str, int]] = [
    ("C", 0), ("D", -1), ("D", 0), ("E", -1), ("E", 0), ("F", 0),
    ("G", -1), ("G", 0), ("A", -1), ("A", 0), ("B", -1), ("B", 0),
]

KEY_NAME_TO_FIFTHS: dict[str, int] = {
    "C": 0, "G": 1, "D": 2, "A": 3, "E": 4, "B": 5,
    "F#": 6, "#F": 6, "C#": 7, "#C": 7,
    "F": -1,
    "BB": -2, "B♭": -2, "♭B": -2,
    "EB": -3, "BE": -3, "E♭": -3, "♭E": -3,
    "AB": -4, "BA": -4, "A♭": -4, "♭A": -4,
    "DB": -5, "BD": -5, "D♭": -5, "♭D": -5,
    "GB": -6, "BG": -6, "G♭": -6, "♭G": -6,
    "CB": -7, "BC": -7, "C♭": -7, "♭C": -7,
}

DURATION_BEATS: dict[str, float] = {
    "whole": 4.0,
    "half": 2.0,
    "quarter": 1.0,
    "eighth": 0.5,
    "16th": 0.25,
    "32nd": 0.125,
}

DUR_CODE_MAP: dict[str, tuple[str, int]] = {
    "w": ("whole", 0),
    "whole": ("whole", 0),
    "4": ("whole", 0),
    "h.": ("half", 1),
    "3": ("half", 1),
    "h": ("half", 0),
    "half": ("half", 0),
    "2": ("half", 0),
    "q..": ("quarter", 2),
    "q.": ("quarter", 1),
    "1.5": ("quarter", 1),
    "q": ("quarter", 0),
    "quarter": ("quarter", 0),
    "1": ("quarter", 0),
    "8.": ("eighth", 1),
    "e.": ("eighth", 1),
    "0.75": ("eighth", 1),
    "8": ("eighth", 0),
    "e": ("eighth", 0),
    "eighth": ("eighth", 0),
    "0.5": ("eighth", 0),
    "16.": ("16th", 1),
    "s.": ("16th", 1),
    "16": ("16th", 0),
    "s": ("16th", 0),
    "16th": ("16th", 0),
    "0.25": ("16th", 0),
    "32": ("32nd", 0),
    "32nd": ("32nd", 0),
}

ART_TAG_MAP: dict[str, str] = {
    "m": "mordent",
    "mor": "mordent",
    "mordent": "mordent",
    "tr": "trill",
    "trill": "trill",
    "v": "breath",
    "breath": "breath",
    "fermata": "fermata",
    "ferm": "fermata",
    "hold": "fermata",
    "stac": "staccato",
    "staccato": "staccato",
    "acc": "accent",
    "accent": "accent",
    "ten": "tenuto",
    "tenuto": "tenuto",
}

DYN_SET = {"pp", "p", "mp", "mf", "f", "ff", "sfz", "fp"}


def _uid(prefix: str = "ev") -> str:
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


def midi_to_pitch(midi: int, prefer_flat: bool = False) -> Pitch:
    clamped = max(24, min(108, int(round(midi))))
    octave = (clamped // 12) - 1
    pc = clamped % 12
    step, alter = (FLAT_TABLE if prefer_flat else SHARP_TABLE)[pc]
    return Pitch(step=step, octave=octave, alter=alter)


def parse_key_to_fifths(raw_key: int | str | None, fallback: int = 0) -> int:
    if raw_key is None:
        return fallback
    if isinstance(raw_key, (int, float)) and not isinstance(raw_key, bool):
        return max(-7, min(7, int(raw_key)))
    s = str(raw_key).strip()
    if not s:
        return fallback
    try:
        return max(-7, min(7, int(s)))
    except ValueError:
        pass
    # Match "1 = bB", "1=#F", "1=G", "Bb major", "F#"
    s_clean = s.replace("♯", "#").replace("♭", "b").replace(" ", "")
    m = re.search(r"(?:1=)?([#b]?[A-Ga-g][#b]?)", s_clean)
    if not m:
        return fallback
    token = m.group(1)
    # Normalize "bB" vs "Bb"
    if len(token) == 2 and token[0] in ("b", "#"):
        norm = ("b" if token[0] == "b" else "#") + token[1].upper()
    elif len(token) == 2 and token[1] in ("b", "#"):
        norm = token[0].upper() + ("B" if token[1] == "b" else "#")
        if token[1] == "b":
            return KEY_NAME_TO_FIFTHS.get(token[0].upper() + "B", fallback)
        return KEY_NAME_TO_FIFTHS.get(token[0].upper() + "#", fallback)
    else:
        norm = token.upper()
    if norm.startswith("b") and len(norm) == 2:
        return KEY_NAME_TO_FIFTHS.get("B" + norm[1], KEY_NAME_TO_FIFTHS.get(norm[1] + "B", fallback))
    return KEY_NAME_TO_FIFTHS.get(norm.upper(), fallback)


def parse_time_signature(raw_ts: dict | str | None, fallback: TimeSignature | None = None) -> TimeSignature | None:
    if raw_ts is None:
        return fallback
    if isinstance(raw_ts, dict):
        try:
            b = max(1, min(16, int(raw_ts.get("beats", 4) or 4)))
            bt = max(1, min(16, int(raw_ts.get("beatType", 4) or 4)))
            return TimeSignature(beats=b, beatType=bt)
        except Exception:
            return fallback
    if isinstance(raw_ts, str):
        m = re.search(r"(\d+)\s*/\s*(\d+)", raw_ts)
        if m:
            return TimeSignature(
                beats=max(1, min(16, int(m.group(1)))),
                beatType=max(1, min(16, int(m.group(2)))),
            )
    return fallback


def jianpu_to_pitch(
    degree: int,
    accidental: str = "",
    octave_shift: int = 0,
    fifths: int = 0,
    tied: bool = False,
) -> Pitch:
    """Exact mathematical inverse of frontend pitchToJianpu (movable-do)."""
    tonic_pc = FIFTHS_TO_TONIC_PC.get(fifths, 0)
    base_midi = 60 + (tonic_pc - 12 if tonic_pc > 7 else tonic_pc)
    semi = DEGREE_SEMITONES.get(max(1, min(7, degree)), 0)
    acc_off = 1 if accidental == "#" else (-1 if accidental == "b" else 0)
    midi = base_midi + octave_shift * 12 + semi + acc_off
    prefer_flat = fifths < 0 or accidental == "b"
    if accidental == "#":
        prefer_flat = False
    p = midi_to_pitch(midi, prefer_flat=prefer_flat)
    p.tiedToNext = tied
    return p


def beats_to_duration_events(total_beats: float) -> list[tuple[str, int]]:
    """Decompose an exact beat count (e.g. 4.0, 3.0, 2.5, 1.5, 1.0, 0.5) into (duration, dots) pairs."""
    units: list[tuple[float, str, int]] = [
        (4.0, "whole", 0),
        (3.0, "half", 1),
        (2.0, "half", 0),
        (1.75, "quarter", 2),
        (1.5, "quarter", 1),
        (1.0, "quarter", 0),
        (0.75, "eighth", 1),
        (0.5, "eighth", 0),
        (0.375, "16th", 1),
        (0.25, "16th", 0),
        (0.125, "32nd", 0),
    ]
    rem = round(max(0.125, total_beats) * 8.0) / 8.0
    out: list[tuple[str, int]] = []
    while rem >= 0.12:
        matched = False
        for val, dur, dots in units:
            if val <= rem + 0.01:
                out.append((dur, dots))
                rem = round((rem - val) * 8.0) / 8.0
                matched = True
                break
        if not matched:
            break
    return out or [("quarter", 0)]


def event_quarter_beats(ev: ScoreEvent) -> float:
    b = DURATION_BEATS.get(ev.duration, 1.0)
    if ev.dots == 1:
        b *= 1.5
    elif ev.dots == 2:
        b *= 1.75
    return b


def _parse_single_jianpu_pitch(tok: str, fifths: int) -> Pitch | None:
    s = tok.strip().replace("♯", "#").replace("♭", "b").replace("♮", "=")
    m = re.match(r"^([#b=]?)([1-7])([,']*)$", s)
    if not m:
        return None
    acc_raw, deg_s, oct_s = m.groups()
    acc = "#" if acc_raw == "#" else ("b" if acc_raw == "b" else "")
    oct_shift = oct_s.count("'") - oct_s.count(",")
    return jianpu_to_pitch(int(deg_s), acc, oct_shift, fifths)


def compile_jianpu_measure(
    dsl: str,
    fifths: int = 0,
    time_sig: TimeSignature | None = None,
    lyrics: list[str] | None = None,
    chords: list[str] | None = None,
) -> list[ScoreEvent]:
    """
    Compile a compact human-readable Jianpu measure string into canonical ScoreEvents!
    Supported tokens (whitespace-separated):
      - Notes: 1..7 with optional prefix # / b / =, octave suffixes , (low) or ' (high),
        duration suffixes / (eighth), // (16th), /// (32nd), . (dotted), ~ (tiedToNext).
      - Rests: 0 (with optional /, //, .). Consecutive full-beat 0s ("0 0 0 0") merge into clean rests!
      - Prolonging dash: "-" (adds +1 beat to the preceding quarter-beat note/rest!).
      - Grace notes: "{5,}6,." or "{5,,6,}1"
      - Slurs: "(2 - - 2/ 3/)" -> slur="start" on first note, slur="end" on last note inside parens!
      - Articulations/ornaments: "[m]" (mordent), "[tr]" (trill), "[v]" (breath), "[fermata]" attached to note or standalone.
    """
    ts = time_sig or TimeSignature(beats=4, beatType=4)
    beat_q = 4.0 / max(1, ts.beatType)  # 1.0 in 4/4, 0.5 in 6/8
    cap_q = ts.beats * beat_q

    s = (dsl or "").strip()
    if not s:
        dur, dots = beats_to_duration_events(cap_q)[0]
        return [ScoreEvent(id=_uid(), type="rest", pitches=[], duration=dur, dots=dots)]

    # Normalize unicode dashes, combining octave dots & fullwidth punctuation
    s = (
        s.replace("\u0323", ",")
        .replace("\u0307", "'")
        .replace("—", " - ")
        .replace("–", " - ")
        .replace("－", " - ")
        .replace("♯", "#")
        .replace("♭", "b")
        .replace("♮", "=")
        .replace("|", " ")
    )
    # Ensure standalone "-" tokens separated when written like "6,- - -" or "3-7,-"
    s = re.sub(r"(?<=[0-7,'./~)])-(?=[\s\-]|$)", " - ", s)
    while "--" in s:
        s = s.replace("--", "- -")

    raw_tokens = [t for t in s.split() if t]
    # Intermediate items: dict with kind="note"|"rest", beats, pitch, grace, slur_start, slur_end, intro_s, intro_e, tied, art, dyn
    items: list[dict] = []
    pending_slur_start = False
    pending_intro_start = False
    pending_art: str | None = None
    pending_dyn: str | None = None

    for tok in raw_tokens:
        if tok in ("（", "[intro(]"):
            pending_intro_start = True
            continue
        if tok in ("）", "[intro)]"):
            if items:
                items[-1]["intro_e"] = True
            continue

        # Standalone bracket tag like "[v]" or "[m]" or "[mf]"
        if tok.startswith("[") and tok.endswith("]") and len(tok) > 2:
            tag = tok[1:-1].strip().lower()
            if tag == "intro(":
                pending_intro_start = True
                continue
            if tag == "intro)":
                if items:
                    items[-1]["intro_e"] = True
                continue
            if tag in ("v", "breath", "fermata", "ferm", "hold"):
                if items:
                    items[-1]["art"] = ART_TAG_MAP[tag]
                else:
                    pending_art = ART_TAG_MAP[tag]
            elif tag in ART_TAG_MAP:
                pending_art = ART_TAG_MAP[tag]
            elif tag in DYN_SET:
                pending_dyn = tag
            continue

        intro_s = pending_intro_start
        pending_intro_start = False
        slur_s = pending_slur_start
        pending_slur_start = False
        while tok and tok[0] in ("(", "（"):
            if tok[0] == "（":
                intro_s = True
            else:
                slur_s = True
            tok = tok[1:]
        if not tok:
            pending_slur_start = slur_s
            pending_intro_start = intro_s
            continue

        # Extract inline bracket tags e.g. "2[m]", "1 - - -[fermata]", "#4/[m]~" FIRST so trailing ~ / ) / - are exposed!
        inline_art = pending_art
        pending_art = None
        inline_dyn = pending_dyn
        pending_dyn = None
        intro_e = False
        for bmatch in re.findall(r"\[([^\]]+)\]", tok):
            bt = bmatch.strip().lower()
            if bt == "intro(":
                intro_s = True
            elif bt == "intro)":
                intro_e = True
            elif bt in ART_TAG_MAP:
                inline_art = ART_TAG_MAP[bt]
            elif bt in DYN_SET:
                inline_dyn = bt
        tok = re.sub(r"\[[^\]]+\]", "", tok)

        slur_e = False
        tied = False
        # Strip trailing ~, ), and ） in any order
        while tok and tok[-1] in (")", "）", "~"):
            if tok[-1] == ")":
                slur_e = True
            elif tok[-1] == "）":
                intro_e = True
            elif tok[-1] == "~":
                tied = True
            tok = tok[:-1]

        # Prolonging dash "-" (including "-[fermata]", "-)", "-）", "-~", "-[v]")!
        if tok == "-":
            if items:
                items[-1]["beats"] += beat_q
                if inline_art:
                    items[-1]["art"] = inline_art
                if slur_e:
                    items[-1]["slur_end"] = True
                if intro_e:
                    items[-1]["intro_e"] = True
                if tied:
                    items[-1]["tied"] = True
            continue

        # Extract grace notes "{5,}" or "{5,,6,}"
        grace_list: list[Pitch] = []
        gmatch = re.match(r"^\{([^}]+)\}(.*)$", tok)
        if gmatch:
            g_body, tok = gmatch.groups()
            for g_tok in re.findall(r"[#b=♯♭♮]?[1-7][,']*", g_body):
                gp = _parse_single_jianpu_pitch(g_tok, fifths)
                if gp:
                    grace_list.append(gp)

        if not tok:
            if items:
                if intro_e:
                    items[-1]["intro_e"] = True
                if slur_e:
                    if items[-1]["kind"] == "rest":
                        items[-1]["intro_e"] = True
                    else:
                        items[-1]["slur_end"] = True
                if tied:
                    items[-1]["tied"] = True
            continue

        # Match core Jianpu note or rest: ([acc])([0-7])([,']*)([/]*)([.]*)
        nm = re.match(r"^([#b=]?)([0-7])([,']*)(/*)(\.*)$", tok)
        if not nm:
            continue
        acc_raw, deg_s, oct_s, slashes, dots_s = nm.groups()
        deg = int(deg_s)
        underlines = len(slashes)
        dots = min(2, len(dots_s))

        base_b = beat_q / (2 ** underlines)
        if dots == 1:
            base_b *= 1.5
        elif dots == 2:
            base_b *= 1.75

        if deg == 0:
            items.append({
                "kind": "rest",
                "beats": base_b,
                "pitches": [],
                "grace": [],
                "slur_start": False,
                "slur_end": False,
                "intro_s": intro_s or slur_s,
                "intro_e": intro_e or slur_e,
                "tied": False,
                "art": inline_art,
                "dyn": inline_dyn,
            })
        else:
            acc = "#" if acc_raw == "#" else ("b" if acc_raw == "b" else "")
            oct_shift = oct_s.count("'") - oct_s.count(",")
            pitch = jianpu_to_pitch(deg, acc, oct_shift, fifths, tied=tied)
            items.append({
                "kind": "note",
                "beats": base_b,
                "pitches": [pitch],
                "grace": grace_list[:3],
                "slur_start": slur_s,
                "slur_end": slur_e,
                "intro_s": intro_s,
                "intro_e": intro_e,
                "tied": tied,
                "art": inline_art,
                "dyn": inline_dyn,
            })

    if not items:
        dur, dots = beats_to_duration_events(cap_q)[0]
        return [ScoreEvent(id=_uid(), type="rest", pitches=[], duration=dur, dots=dots)]

    # Merge full-measure rests ("0 0 0 0" in 4/4 -> single whole rest) ONLY if no mid-measure intro parens exist!
    has_any_intro_paren = any(it.get("intro_s") or it.get("intro_e") for it in items)
    if all(it["kind"] == "rest" for it in items) and not has_any_intro_paren:
        total_r = sum(it["beats"] for it in items)
        events = [
            ScoreEvent(id=_uid(), type="rest", pitches=[], duration=d, dots=dt)
            for d, dt in beats_to_duration_events(min(cap_q, total_r))
        ]
        return events

    # Convert items to ScoreEvents (splitting non-standard beat counts like 2.5 into tied notes!)
    events: list[ScoreEvent] = []
    note_idx = 0
    for it in items:
        parts = beats_to_duration_events(it["beats"])
        if it["kind"] == "rest":
            for r_i, (d, dt) in enumerate(parts):
                events.append(
                    ScoreEvent(
                        id=_uid(),
                        type="rest",
                        pitches=[],
                        duration=d,
                        dots=dt,
                        introParenStart=bool(it.get("intro_s")) if r_i == 0 else False,
                        introParenEnd=bool(it.get("intro_e")) if r_i == len(parts) - 1 else False,
                    )
                )
            continue

        lyr = lyrics[note_idx] if (lyrics and note_idx < len(lyrics) and lyrics[note_idx]) else None
        chd = chords[note_idx] if (chords and note_idx < len(chords) and chords[note_idx]) else None
        note_idx += 1

        for p_i, (d, dt) in enumerate(parts):
            is_first = p_i == 0
            is_last = p_i == len(parts) - 1
            need_tie = (not is_last) or bool(it["tied"])
            p_copy = [
                Pitch(step=p.step, octave=p.octave, alter=p.alter, tiedToNext=need_tie)
                for p in it["pitches"]
            ]
            slur_val: str | None = None
            if is_first and it["slur_start"] and not (is_last and it["slur_end"]):
                slur_val = "start"
            elif is_last and it["slur_end"] and not (is_first and it["slur_start"]):
                slur_val = "end"

            events.append(
                ScoreEvent(
                    id=_uid(),
                    type="note",
                    pitches=p_copy,
                    graceNotes=it["grace"] if is_first else [],
                    duration=d,
                    dots=dt,
                    slur=slur_val,
                    introParenStart=bool(it.get("intro_s")) if is_first else False,
                    introParenEnd=bool(it.get("intro_e")) if is_last else False,
                    articulation=it["art"] if is_last else None,
                    dynamic=it["dyn"] if is_first else None,
                    lyric=lyr if is_first else None,
                    chordSymbol=chd if is_first else None,
                )
            )

    return events


def _parse_scientific_pitch(tok: str, tied: bool = False) -> Pitch | None:
    s = tok.strip().replace("♯", "#").replace("♭", "b")
    m = re.match(r"^([A-Ga-g])([#b]{0,2})(-?\d)$", s)
    if not m:
        return None
    step = m.group(1).upper()
    acc_s = m.group(2)
    alter = acc_s.count("#") - acc_s.count("b")
    octave = max(1, min(8, int(m.group(3))))
    return Pitch(step=step, octave=octave, alter=max(-2, min(2, alter)), tiedToNext=tied)


def compile_staff_measure(
    dsl: str,
    time_sig: TimeSignature | None = None,
    lyrics: list[str] | None = None,
    chords: list[str] | None = None,
) -> list[ScoreEvent]:
    """
    Compile compact scientific-pitch staff tokens into ScoreEvents:
      Examples:
        "E4/q E4/8 G4/8 A4/8 C5/8 C5/8 A4/8"
        "C3+G3/h A2+E3/h"
        "{D4}E4/q. F4/8 (G4/8 A4/8) G4/h~"
        "R/w" or "0/q"
    """
    ts = time_sig or TimeSignature(beats=4, beatType=4)
    cap_q = ts.beats * (4.0 / max(1, ts.beatType))
    s = (dsl or "").strip().replace("|", " ")
    if not s:
        dur, dots = beats_to_duration_events(cap_q)[0]
        return [ScoreEvent(id=_uid(), type="rest", pitches=[], duration=dur, dots=dots)]

    events: list[ScoreEvent] = []
    pending_slur_start = False
    note_idx = 0

    for tok in s.split():
        slur_s = pending_slur_start
        pending_slur_start = False
        while tok.startswith("("):
            slur_s = True
            tok = tok[1:]
        if not tok:
            pending_slur_start = slur_s
            continue

        inline_art: str | None = None
        inline_dyn: str | None = None
        for bmatch in re.findall(r"\[([^\]]+)\]", tok):
            bt = bmatch.strip().lower()
            if bt in ART_TAG_MAP:
                inline_art = ART_TAG_MAP[bt]
            elif bt in DYN_SET:
                inline_dyn = bt
        tok = re.sub(r"\[[^\]]+\]", "", tok)

        slur_e = False
        tied = False
        while tok and tok[-1] in (")", "~"):
            if tok[-1] == ")":
                slur_e = True
            elif tok[-1] == "~":
                tied = True
            tok = tok[:-1]

        grace_list: list[Pitch] = []
        gmatch = re.match(r"^\{([^}]+)\}(.*)$", tok)
        if gmatch:
            g_body, tok = gmatch.groups()
            for gt in re.split(r"[,+\s]+", g_body.strip()):
                gp = _parse_scientific_pitch(gt)
                if gp:
                    grace_list.append(gp)

        if "/" in tok:
            pitch_part, dur_part = tok.rsplit("/", 1)
        else:
            pitch_part, dur_part = tok, "q"

        dur_key = dur_part.strip().lower()
        if dur_key in DUR_CODE_MAP:
            dur_name, dots = DUR_CODE_MAP[dur_key]
        else:
            dots = min(2, dur_key.count("."))
            base_k = dur_key.replace(".", "")
            dur_name, base_d = DUR_CODE_MAP.get(base_k, ("quarter", 0))
            dots = max(dots, base_d)

        p_clean = pitch_part.strip()
        if p_clean.upper() in ("R", "REST", "0", "Z"):
            events.append(ScoreEvent(id=_uid(), type="rest", pitches=[], duration=dur_name, dots=dots))
            continue

        pitches: list[Pitch] = []
        for sub in p_clean.split("+"):
            sp = _parse_scientific_pitch(sub, tied=tied)
            if sp:
                pitches.append(sp)
        if not pitches:
            continue

        lyr = lyrics[note_idx] if (lyrics and note_idx < len(lyrics) and lyrics[note_idx]) else None
        chd = chords[note_idx] if (chords and note_idx < len(chords) and chords[note_idx]) else None
        note_idx += 1

        slur_val: str | None = None
        if slur_s and not slur_e:
            slur_val = "start"
        elif slur_e and not slur_s:
            slur_val = "end"

        events.append(
            ScoreEvent(
                id=_uid(),
                type="note",
                pitches=pitches[:5],
                graceNotes=grace_list[:3],
                duration=dur_name,
                dots=dots,
                slur=slur_val,
                articulation=inline_art,
                dynamic=inline_dyn,
                lyric=lyr,
                chordSymbol=chd,
            )
        )

    if not events:
        dur, dots = beats_to_duration_events(cap_q)[0]
        return [ScoreEvent(id=_uid(), type="rest", pitches=[], duration=dur, dots=dots)]
    return events


def slice_page_into_smart_strips(
    img: Image.Image,
    max_strip_pixels: int = 1_550_000,
    overlap_px: int = 28,
) -> list[Image.Image]:
    """
    Slice a high-resolution sheet-music page along clean horizontal whitespace valleys
    so each strip stays below DeepSeek Vision's ~1300x1300 (~1.69M px) auto-downscale ceiling!
    Returns [] if the whole page is already compact enough.
    """
    w, h = img.size
    if w * h <= max_strip_pixels or h < 700:
        return []

    max_band_h = max(360, min(950, max_strip_pixels // max(1, w)))
    if h <= max_band_h * 1.15:
        return []

    gray = np.asarray(img.convert("L"), dtype=np.float32)
    # Estimate background brightness from 85th percentile and measure dark ink density per row
    bg = float(np.percentile(gray, 85))
    ink_row = np.mean(gray < max(60.0, bg - 32.0), axis=1)
    # Smooth slightly over 7px window to find true inter-system whitespace valleys
    kernel = np.ones(7, dtype=np.float32) / 7.0
    smooth = np.convolve(ink_row, kernel, mode="same")

    cuts = [0]
    y = 0
    while y + max_band_h < h - 140:
        ideal = y + max_band_h
        win_lo = max(y + int(max_band_h * 0.52), ideal - 180)
        win_hi = min(h - 100, ideal + 90)
        if win_hi <= win_lo:
            cut_y = ideal
        else:
            # Prefer whitespace valleys (minimum ink) slightly closer to ideal height
            window = smooth[win_lo:win_hi]
            cut_y = win_lo + int(np.argmin(window))
        cuts.append(cut_y)
        y = cut_y
    cuts.append(h)

    strips: list[Image.Image] = []
    for i in range(len(cuts) - 1):
        y0 = max(0, cuts[i] - (overlap_px if i > 0 else 0))
        y1 = min(h, cuts[i + 1] + (overlap_px if i + 1 < len(cuts) - 1 else 0))
        if y1 - y0 >= 80:
            strips.append(img.crop((0, y0, w, y1)))
    return strips[:8]


def clean_deepseek_ocr_text(raw_page_text: str) -> str:
    """
    Clean DeepSeek /v1/tools/ocr output containing <｜ref｜>...<｜/ref｜><｜box｜>[[x1,y1,x2,y2]]<｜/box｜>
    into crisp layout-ordered plain text for OMR prompt grounding.
    """
    if not raw_page_text:
        return ""
    # Replace <｜ref｜>CONTENT<｜/ref｜><｜box｜>[[...]]<｜/box｜> with CONTENT
    s = re.sub(
        r"<[｜|]ref[｜|]>(.*?)<[｜|]/ref[｜|]>\s*<[｜|]box[｜|]>.*?<[｜|]/box[｜|]>",
        r"\1",
        raw_page_text,
        flags=re.DOTALL,
    )
    # Remove any leftover special tags
    s = re.sub(r"<[｜|][^>]*?[｜|]>", "", s)
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in s.splitlines()]
    return "\n".join(ln for ln in lines if ln)
