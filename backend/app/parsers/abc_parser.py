from __future__ import annotations

import re
import uuid

from ..models import (
    Measure,
    Part,
    Pitch,
    ScoreDocument,
    ScoreEvent,
    StaffData,
    TimeSignature,
    VoltaEnding,
)

KEY_FIFTHS = {
    "C": 0, "G": 1, "D": 2, "A": 3, "E": 4, "B": 5, "F#": 6, "C#": 7,
    "F": -1, "Bb": -2, "Eb": -3, "Ab": -4, "Db": -5, "Gb": -6, "Cb": -7,
    "Am": 0, "Em": 1, "Bm": 2, "F#m": 3, "C#m": 4, "Dm": -1, "Gm": -2, "Cm": -3,
}


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


def _beats_to_dur(beats: float) -> tuple[str, int]:
    choices = [
        ("whole", 0, 4.0),
        ("half", 1, 3.0),
        ("half", 0, 2.0),
        ("quarter", 1, 1.5),
        ("quarter", 0, 1.0),
        ("eighth", 1, 0.75),
        ("eighth", 0, 0.5),
        ("16th", 1, 0.375),
        ("16th", 0, 0.25),
        ("32nd", 0, 0.125),
    ]
    best = min(choices, key=lambda c: abs(c[2] - beats))
    return best[0], best[1]


def _parse_len_multiplier(len_str: str) -> float:
    if not len_str:
        return 1.0
    if "/" not in len_str:
        return float(len_str)
    parts = len_str.split("/")
    num = float(parts[0]) if parts[0] else 1.0
    den = float(parts[1]) if len(parts) > 1 and parts[1] else 2.0
    return num / max(1.0, den)


def parse_abc_text(text: str, filename: str = "score.abc") -> ScoreDocument:
    title = filename.rsplit(".", 1)[0]
    composer = ""
    ts = TimeSignature(beats=4, beatType=4)
    unit_beats = 0.5  # default L:1/8 -> 0.5 quarter beats
    tempo = 100.0
    key_fifths = 0
    music_lines: list[str] = []
    lyric_words: list[str] = []

    for raw_line in text.splitlines():
        line = raw_line.split("%", 1)[0].strip()
        if not line:
            continue
        if len(line) >= 2 and line[1] == ":" and line[0].isalpha():
            hdr, val = line[0], line[2:].strip()
            if hdr == "T":
                title = val
            elif hdr == "C":
                composer = val
            elif hdr == "M":
                if val == "C":
                    ts = TimeSignature(beats=4, beatType=4)
                elif val == "C|":
                    ts = TimeSignature(beats=2, beatType=2)
                elif "/" in val:
                    a, b = val.split("/", 1)
                    try:
                        ts = TimeSignature(beats=int(a.strip()), beatType=int(b.strip()))
                    except ValueError:
                        pass
            elif hdr == "L" and "/" in val:
                a, b = val.split("/", 1)
                try:
                    unit_beats = (int(a.strip()) / int(b.strip())) * 4.0
                except ValueError:
                    pass
            elif hdr == "Q":
                m = re.search(r"(\d+)\s*$", val)
                if m:
                    tempo = max(20.0, min(320.0, float(m.group(1))))
            elif hdr == "K":
                k_clean = val.split()[0] if val else "C"
                key_fifths = KEY_FIFTHS.get(k_clean, 0)
            elif hdr == "w":
                lyric_words.extend(w for w in re.split(r"[\s\-]+", val) if w and w != "*")
        else:
            music_lines.append(line)

    body = " ".join(music_lines)
    # Tokenize keeping barline delimiters so we preserve |:, :|, ::, ||, |], [1, [2!
    parts_tok = re.split(r"(\|\||\|\]|::|:\||\|:|\|)", body)
    bar_specs: list[tuple[str, bool, bool, str]] = []  # (content, rep_start, rep_end, right_barline)
    pending_rep_start = False
    i = 0
    while i < len(parts_tok):
        seg = parts_tok[i].strip()
        delim = parts_tok[i + 1].strip() if i + 1 < len(parts_tok) else ""
        if seg and seg not in ("||", "|]", "::", ":|", "|:", "|"):
            rep_s = pending_rep_start
            rep_e = delim in (":|", "::")
            rb = "final" if delim == "|]" else ("double" if delim == "||" else ("repeat-end" if rep_e else "normal"))
            bar_specs.append((seg, rep_s, rep_e, rb))
            pending_rep_start = delim in ("|:", "::")
        elif seg in ("|:", "::") or delim in ("|:", "::"):
            pending_rep_start = True
        i += 2

    if not bar_specs:
        raise ValueError("No valid measures found in ABC notation.")

    part_id = "part_1"
    grace_re = re.compile(r"\{([A-Ga-g\^_=,']+)\}")
    ending_re = re.compile(r"^\s*\[?\s*([1-4](?:[,-][1-4])*)\s*")
    token_re = re.compile(
        r'(?:\{([A-Ga-g\^_=,\']+)\})?\s*(?:"([^"]+)")?\s*(\^{1,2}|_{1,2}|=)?([A-Ga-gzZ])([,\']*)\s*(\d*/?\d*)?'
    )
    measures: list[Measure] = []
    lyric_idx = 0
    active_ending_num: str | None = None

    for idx, (bar, rep_s, rep_e, rb) in enumerate(bar_specs):
        ending_obj: VoltaEnding | None = None
        em = ending_re.match(bar)
        if em and (bar.lstrip().startswith("[") or (idx > 0 and bar_specs[idx - 1][2]) or em.group(1) in ("1", "2")):
            # Avoid mistaking stray digit if no bar context
            if bar.lstrip().startswith("[") or em.group(1) in ("1", "2"):
                active_ending_num = em.group(1)
                ending_obj = VoltaEnding(numbers=active_ending_num, position="start", openRight=False)
                bar = bar[em.end():]
        elif active_ending_num is not None:
            ending_obj = VoltaEnding(numbers=active_ending_num, position="middle", openRight=False)

        events: list[ScoreEvent] = []
        for match in token_re.finditer(bar):
            grace_raw, chord_sym, acc, letter, oct_mod, len_str = match.groups()
            mult = _parse_len_multiplier(len_str or "")
            dur_name, dots = _beats_to_dur(unit_beats * mult)

            grace_pitches: list[Pitch] = []
            if grace_raw:
                for gm in re.finditer(r"(\^{1,2}|_{1,2}|=)?([A-Ga-g])([,\']*)", grace_raw):
                    g_acc, g_let, g_oct = gm.groups()
                    go = max(1, min(8, (5 if g_let.islower() else 4) + g_oct.count("'") - g_oct.count(",")))
                    ga = 1 if g_acc == "^" else (-1 if g_acc == "_" else 0)
                    grace_pitches.append(Pitch(step=g_let.upper(), octave=go, alter=ga))

            if letter in ("z", "Z"):
                events.append(
                    ScoreEvent(
                        id=_uid("ev"),
                        type="rest",
                        pitches=[],
                        duration=dur_name,
                        dots=dots,
                        chordSymbol=chord_sym,
                    )
                )
            else:
                step = letter.upper()
                octave = 5 if letter.islower() else 4
                octave += oct_mod.count("'") - oct_mod.count(",")
                octave = max(1, min(8, octave))
                alter = 0
                if acc == "^":
                    alter = 1
                elif acc == "^^":
                    alter = 2
                elif acc == "_":
                    alter = -1
                elif acc == "__":
                    alter = -2
                lyr = None
                if lyric_idx < len(lyric_words):
                    lyr = lyric_words[lyric_idx]
                    lyric_idx += 1
                events.append(
                    ScoreEvent(
                        id=_uid("ev"),
                        type="note",
                        pitches=[Pitch(step=step, octave=octave, alter=alter)],
                        duration=dur_name,
                        dots=dots,
                        chordSymbol=chord_sym,
                        lyric=lyr,
                        graceNotes=grace_pitches,
                    )
                )
        if not events:
            events = [ScoreEvent(id=_uid("ev"), type="rest", pitches=[], duration="whole")]
        if ending_obj is not None and (rep_e or idx == len(bar_specs) - 1):
            ending_obj.position = "single" if ending_obj.position == "start" else "end"
            ending_obj.openRight = not rep_e
            active_ending_num = None
        measures.append(
            Measure(
                id=_uid("m"),
                number=idx + 1,
                barline="final" if idx == len(bar_specs) - 1 and not rep_e else rb,
                repeatStart=rep_s,
                repeatEnd=rep_e,
                ending=ending_obj,
                staves={f"{part_id}:0": StaffData(events=events)},
            )
        )
    _ = grace_re

    return ScoreDocument(
        title=title,
        subtitle="ABC 乐谱导入",
        composer=composer,
        defaultTempo=tempo,
        defaultTimeSignature=ts,
        defaultKeySignature=key_fifths,
        parts=[Part(id=part_id, name="主旋律", instrument="piano", clef="treble")],
        measures=measures,
    )
