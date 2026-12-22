from __future__ import annotations

import io
import uuid
import xml.etree.ElementTree as ET
import zipfile
from xml.dom import minidom

from ..models import (
    Measure,
    Part,
    Pitch,
    ScoreDocument,
    ScoreEvent,
    StaffData,
    TimeSignature,
    TupletInfo,
    VoltaEnding,
)

XML_TYPE_TO_DURATION = {
    "whole": "whole",
    "half": "half",
    "quarter": "quarter",
    "eighth": "eighth",
    "16th": "16th",
    "32nd": "32nd",
    "64th": "32nd",
    "breve": "whole",
}

DURATION_BEATS = {
    "whole": 4.0,
    "half": 2.0,
    "quarter": 1.0,
    "eighth": 0.5,
    "16th": 0.25,
    "32nd": 0.125,
}

KIND_TO_SUFFIX = {
    "major": "",
    "minor": "m",
    "dominant": "7",
    "major-seventh": "maj7",
    "minor-seventh": "m7",
    "diminished": "dim",
    "diminished-seventh": "dim7",
    "half-diminished": "m7b5",
    "augmented": "aug",
    "suspended-fourth": "sus4",
    "suspended-second": "sus2",
    "major-sixth": "6",
    "minor-sixth": "m6",
    "dominant-ninth": "9",
    "major-ninth": "maj9",
    "minor-ninth": "m9",
    "power": "5",
}


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


def _extract_xml_from_bytes(data: bytes, filename: str = "") -> bytes:
    if filename.lower().endswith(".mxl") or data[:2] == b"PK":
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            # Check META-INF/container.xml
            if "META-INF/container.xml" in zf.namelist():
                container = ET.fromstring(zf.read("META-INF/container.xml"))
                for rf in container.iter():
                    if rf.tag.endswith("rootfile") and "full-path" in rf.attrib:
                        target = rf.attrib["full-path"]
                        if target in zf.namelist():
                            return zf.read(target)
            for name in zf.namelist():
                if name.lower().endswith((".xml", ".musicxml")) and not name.startswith("META-INF"):
                    return zf.read(name)
        raise ValueError("MXL archive does not contain a valid MusicXML file.")
    return data


def _strip_ns(tag: str) -> str:
    return tag.split("}", 1)[-1] if "}" in tag else tag


def _find_text(el: ET.Element | None, path: str, default: str = "") -> str:
    if el is None:
        return default
    found = el.find(path)
    if found is not None and found.text:
        return found.text.strip()
    return default


def _beats_to_duration(beats: float) -> tuple[str, int]:
    candidates = [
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
    best = min(candidates, key=lambda c: abs(c[2] - beats))
    return best[0], best[1]


def _parse_harmony(harmony_el: ET.Element) -> str | None:
    root_el = harmony_el.find("root")
    if root_el is None:
        return None
    step = _find_text(root_el, "root-step")
    if not step:
        return None
    alter = int(float(_find_text(root_el, "root-alter", "0") or 0))
    acc = "#" if alter == 1 else ("b" if alter == -1 else "")
    kind_el = harmony_el.find("kind")
    suffix = ""
    if kind_el is not None:
        if kind_el.attrib.get("text"):
            suffix = kind_el.attrib["text"]
        else:
            suffix = KIND_TO_SUFFIX.get((kind_el.text or "").strip(), "")
    bass_str = ""
    bass_el = harmony_el.find("bass")
    if bass_el is not None:
        bstep = _find_text(bass_el, "bass-step")
        balter = int(float(_find_text(bass_el, "bass-alter", "0") or 0))
        bacc = "#" if balter == 1 else ("b" if balter == -1 else "")
        if bstep:
            bass_str = f"/{bstep}{bacc}"
    return f"{step}{acc}{suffix}{bass_str}"


def parse_musicxml_bytes(data: bytes, filename: str = "score.musicxml") -> ScoreDocument:
    xml_bytes = _extract_xml_from_bytes(data, filename)
    root = ET.fromstring(xml_bytes)

    # Strip namespaces in-place for straightforward lookup
    for elem in root.iter():
        elem.tag = _strip_ns(elem.tag)

    if root.tag == "score-timewise":
        raise ValueError("score-timewise format is not supported yet; please export partwise MusicXML.")

    title = (
        _find_text(root, "work/work-title")
        or _find_text(root, "movement-title")
        or filename.rsplit(".", 1)[0]
    )
    subtitle = _find_text(root, "work/work-number")
    composer = ""
    for creator in root.findall("identification/creator"):
        if creator.attrib.get("type") == "composer" and creator.text:
            composer = creator.text.strip()
            break

    # Part declarations
    part_names: dict[str, str] = {}
    for sp in root.findall("part-list/score-part"):
        pid = sp.attrib.get("id", _uid("p"))
        pname = _find_text(sp, "part-name") or pid
        part_names[pid] = pname

    xml_parts = root.findall("part")
    if not xml_parts:
        raise ValueError("MusicXML file contains no <part> elements.")

    parts: list[Part] = []
    # Map measure_index -> Measure
    measures_by_idx: dict[int, Measure] = {}

    default_tempo = 100.0
    default_ts = TimeSignature(beats=4, beatType=4)
    default_key = 0
    found_defaults = False

    for p_idx, xml_part in enumerate(xml_parts):
        raw_pid = xml_part.attrib.get("id", f"P{p_idx + 1}")
        part_id = f"part_{raw_pid}"
        pname = part_names.get(raw_pid, f"声部 {p_idx + 1}")
        lower_name = pname.lower()
        instrument = "piano"
        if "violin" in lower_name:
            instrument = "violin"
        elif "flute" in lower_name:
            instrument = "flute"
        elif "guitar" in lower_name:
            instrument = "guitar"
        elif "cello" in lower_name or "bass" in lower_name:
            instrument = "cello"
        elif "voice" in lower_name or "vocal" in lower_name or "soprano" in lower_name:
            instrument = "voice"

        detected_staves = 1
        detected_clef = "treble"
        divisions = 1

        xml_measures = xml_part.findall("measure")
        for m_idx, xml_m in enumerate(xml_measures):
            m_num = m_idx + 1
            if m_idx not in measures_by_idx:
                measures_by_idx[m_idx] = Measure(
                    id=_uid("m"),
                    number=m_num,
                    barline="normal",
                    staves={},
                )
            measure = measures_by_idx[m_idx]

            pending_chord: str | None = None
            pending_dynamic: str | None = None
            pending_grace_by_staff: dict[int, list[Pitch]] = {}
            staff_events: dict[int, list[ScoreEvent]] = {}
            last_event_by_staff: dict[int, ScoreEvent] = {}
            staff_primary_voice: dict[int, str] = {}
            staff_cursor: dict[int, float] = {}
            pending_backup_active = False

            for child in xml_m:
                tag = child.tag
                if tag == "attributes":
                    div_txt = _find_text(child, "divisions")
                    if div_txt:
                        try:
                            divisions = max(1, int(float(div_txt)))
                        except ValueError:
                            pass
                    staves_txt = _find_text(child, "staves")
                    if staves_txt:
                        try:
                            detected_staves = max(detected_staves, int(staves_txt))
                        except ValueError:
                            pass
                    key_fifths = _find_text(child, "key/fifths")
                    if key_fifths != "":
                        try:
                            kf = max(-7, min(7, int(key_fifths)))
                            if not found_defaults and m_idx == 0 and p_idx == 0:
                                default_key = kf
                            elif p_idx == 0 and m_idx > 0:
                                measure.keySignature = kf
                        except ValueError:
                            pass
                    t_beats = _find_text(child, "time/beats")
                    t_type = _find_text(child, "time/beat-type")
                    if t_beats and t_type:
                        try:
                            ts = TimeSignature(beats=int(t_beats), beatType=int(t_type))
                            if not found_defaults and m_idx == 0 and p_idx == 0:
                                default_ts = ts
                            elif p_idx == 0 and m_idx > 0:
                                measure.timeSignature = ts
                        except ValueError:
                            pass
                    for clef_el in child.findall("clef"):
                        c_num = int(clef_el.attrib.get("number", "1"))
                        sign = _find_text(clef_el, "sign")
                        if c_num == 1:
                            if sign == "F":
                                detected_clef = "bass"
                            elif sign == "C":
                                detected_clef = "alto"
                            else:
                                detected_clef = "treble"
                        if c_num >= 2:
                            detected_staves = max(detected_staves, 2)

                elif tag == "direction":
                    sound = child.find("sound")
                    if sound is not None and "tempo" in sound.attrib:
                        try:
                            bpm = float(sound.attrib["tempo"])
                            bpm = max(20.0, min(320.0, bpm))
                            if not found_defaults and m_idx == 0 and p_idx == 0:
                                default_tempo = bpm
                            elif p_idx == 0 and m_idx > 0:
                                measure.tempo = bpm
                        except ValueError:
                            pass
                    per_min = _find_text(child, "direction-type/metronome/per-minute")
                    if per_min:
                        try:
                            bpm = max(20.0, min(320.0, float(per_min)))
                            if not found_defaults and m_idx == 0 and p_idx == 0:
                                default_tempo = bpm
                            elif p_idx == 0 and m_idx > 0:
                                measure.tempo = bpm
                        except ValueError:
                            pass
                    dt_el = child.find("direction-type")
                    if dt_el is not None and p_idx == 0:
                        if dt_el.find("segno") is not None:
                            measure.segno = True
                        if dt_el.find("coda") is not None:
                            measure.coda = True
                        words_txt = _find_text(dt_el, "words").strip()
                        if words_txt:
                            lw = words_txt.lower()
                            if "d.s. al coda" in lw or "d.s.al coda" in lw:
                                measure.navJump = "D.S. al Coda"
                            elif "d.s. al fine" in lw or "d.s.al fine" in lw:
                                measure.navJump = "D.S. al Fine"
                            elif "d.c. al coda" in lw or "d.c.al coda" in lw:
                                measure.navJump = "D.C. al Coda"
                            elif "d.c. al fine" in lw or "d.c.al fine" in lw:
                                measure.navJump = "D.C. al Fine"
                            elif lw.startswith("d.s"):
                                measure.navJump = "D.S."
                            elif lw.startswith("d.c"):
                                measure.navJump = "D.C."
                            elif "to coda" in lw:
                                measure.navJump = "To Coda"
                            elif lw == "fine" or lw.startswith("fine"):
                                measure.navJump = "Fine"
                    rehearsal = _find_text(child, "direction-type/rehearsal")
                    if rehearsal and p_idx == 0:
                        measure.rehearsalMark = rehearsal
                    dyn_el = child.find("direction-type/dynamics")
                    if dyn_el is not None and len(list(dyn_el)) > 0:
                        pending_dynamic = list(dyn_el)[0].tag

                elif tag == "harmony":
                    c_sym = _parse_harmony(child)
                    if c_sym:
                        pending_chord = c_sym

                elif tag == "barline":
                    bar_style = _find_text(child, "bar-style")
                    loc = child.attrib.get("location", "right")
                    repeat_el = child.find("repeat")
                    if repeat_el is not None:
                        direction = repeat_el.attrib.get("direction", "")
                        if direction == "forward":
                            measure.repeatStart = True
                            if measure.barline == "normal":
                                measure.barline = "repeat-start"
                        elif direction == "backward":
                            measure.repeatEnd = True
                            measure.barline = "repeat-end"
                            times_attr = repeat_el.attrib.get("times")
                            if times_attr:
                                try:
                                    measure.repeatTimes = max(2, min(8, int(times_attr)))
                                except ValueError:
                                    pass
                    elif loc == "right":
                        if bar_style == "light-heavy":
                            if not measure.repeatEnd:
                                measure.barline = "final"
                        elif bar_style == "light-light":
                            if not measure.repeatEnd:
                                measure.barline = "double"

                    ending_el = child.find("ending")
                    if ending_el is not None and p_idx == 0:
                        etype = ending_el.attrib.get("type", "")
                        enum = (ending_el.attrib.get("number") or "1").strip() or "1"
                        if etype == "start":
                            measure.ending = VoltaEnding(numbers=enum, position="start", openRight=False)
                        elif etype in ("stop", "discontinue"):
                            open_r = etype == "discontinue"
                            if measure.ending and measure.ending.position == "start":
                                measure.ending = VoltaEnding(numbers=measure.ending.numbers, position="single", openRight=open_r)
                            else:
                                measure.ending = VoltaEnding(numbers=enum, position="end", openRight=open_r)

                elif tag == "backup":
                    dur_raw = float(_find_text(child, "duration", "0") or 0)
                    pending_backup_active = True
                    _ = dur_raw

                elif tag == "forward":
                    pass

                elif tag == "note":
                    voice_txt = _find_text(child, "voice", "1")
                    staff_num = int(_find_text(child, "staff", "1") or 1)
                    if staff_num > 2:
                        staff_num = 2
                    if staff_num == 2:
                        detected_staves = max(detected_staves, 2)

                    # Preserve primary voice per staff; skip secondary polyphonic layers after <backup>
                    if staff_num not in staff_primary_voice:
                        staff_primary_voice[staff_num] = voice_txt
                    elif voice_txt != staff_primary_voice[staff_num] and pending_backup_active:
                        continue

                    # Capture grace notes onto the following main note instead of discarding them!
                    if child.find("grace") is not None:
                        pitch_el = child.find("pitch")
                        if pitch_el is not None:
                            step = _find_text(pitch_el, "step", "C")
                            octave = int(_find_text(pitch_el, "octave", "4") or 4)
                            alter = int(float(_find_text(pitch_el, "alter", "0") or 0))
                            if step in ("C", "D", "E", "F", "G", "A", "B"):
                                pending_grace_by_staff.setdefault(staff_num, []).append(
                                    Pitch(step=step, octave=max(1, min(8, octave)), alter=max(-2, min(2, alter)))
                                )
                        continue

                    is_chord = child.find("chord") is not None
                    is_rest = child.find("rest") is not None

                    if is_chord and staff_num in last_event_by_staff and not is_rest:
                        pitch_el = child.find("pitch")
                        if pitch_el is not None:
                            step = _find_text(pitch_el, "step", "C")
                            octave = int(_find_text(pitch_el, "octave", "4") or 4)
                            alter = int(float(_find_text(pitch_el, "alter", "0") or 0))
                            tied = any(t.attrib.get("type") == "start" for t in child.findall("tie"))
                            if step in ("C", "D", "E", "F", "G", "A", "B"):
                                last_event_by_staff[staff_num].pitches.append(
                                    Pitch(
                                        step=step,
                                        octave=max(1, min(8, octave)),
                                        alter=max(-2, min(2, alter)),
                                        tiedToNext=tied,
                                    )
                                )
                        continue

                    # Duration
                    type_txt = _find_text(child, "type")
                    dots = min(2, len(child.findall("dot")))
                    if type_txt in XML_TYPE_TO_DURATION:
                        dur_name = XML_TYPE_TO_DURATION[type_txt]
                    else:
                        dur_raw = float(_find_text(child, "duration", str(divisions)) or divisions)
                        beats = dur_raw / max(1, divisions)
                        dur_name, dots = _beats_to_duration(beats)

                    # Tuplet
                    tuplet = None
                    tm = child.find("time-modification")
                    if tm is not None:
                        act = int(_find_text(tm, "actual-notes", "3") or 3)
                        norm = int(_find_text(tm, "normal-notes", "2") or 2)
                        if act != norm:
                            tuplet = TupletInfo(actual=act, normal=norm)

                    # Articulations / ornaments / slurs
                    articulation = None
                    slur = None
                    notations = child.find("notations")
                    if notations is not None:
                        if notations.find("fermata") is not None:
                            articulation = "fermata"
                        orn = notations.find("ornaments")
                        if orn is not None:
                            if orn.find("trill-mark") is not None:
                                articulation = "trill"
                            elif orn.find("mordent") is not None or orn.find("inverted-mordent") is not None:
                                articulation = "mordent"
                        arts = notations.find("articulations")
                        if arts is not None:
                            if arts.find("breath-mark") is not None:
                                articulation = "breath"
                            elif arts.find("staccato") is not None:
                                articulation = "staccato"
                            elif arts.find("accent") is not None:
                                articulation = "accent"
                            elif arts.find("tenuto") is not None:
                                articulation = "tenuto"
                        for sl in notations.findall("slur"):
                            st = sl.attrib.get("type")
                            if st in ("start", "stop"):
                                slur = "start" if st == "start" else "end"

                    lyric_txt = _find_text(child, "lyric/text") or None

                    pitches: list[Pitch] = []
                    if not is_rest:
                        pitch_el = child.find("pitch")
                        if pitch_el is not None:
                            step = _find_text(pitch_el, "step", "C")
                            octave = int(_find_text(pitch_el, "octave", "4") or 4)
                            alter = int(float(_find_text(pitch_el, "alter", "0") or 0))
                            tied = any(t.attrib.get("type") == "start" for t in child.findall("tie"))
                            if step in ("C", "D", "E", "F", "G", "A", "B"):
                                pitches.append(
                                    Pitch(
                                        step=step,
                                        octave=max(1, min(8, octave)),
                                        alter=max(-2, min(2, alter)),
                                        tiedToNext=tied,
                                    )
                                )

                    ev_grace = pending_grace_by_staff.pop(staff_num, [])
                    ev = ScoreEvent(
                        id=_uid("ev"),
                        type="rest" if (is_rest or not pitches) else "note",
                        pitches=pitches,
                        duration=dur_name,
                        dots=dots,
                        tuplet=tuplet,
                        chordSymbol=pending_chord if staff_num == 1 else None,
                        lyric=lyric_txt if staff_num == 1 else None,
                        dynamic=pending_dynamic if staff_num == 1 else None,
                        articulation=articulation,
                        slur=slur,
                        graceNotes=ev_grace,
                    )
                    if staff_num == 1:
                        pending_chord = None
                        pending_dynamic = None

                    staff_events.setdefault(staff_num, []).append(ev)
                    last_event_by_staff[staff_num] = ev
                    staff_cursor[staff_num] = staff_cursor.get(staff_num, 0.0) + DURATION_BEATS[dur_name]

            if m_idx == 0 and p_idx == 0:
                found_defaults = True

            # Trim overfilled events per staff (from multi-voice XML backups) to measure capacity
            ts_here = measure.timeSignature or default_ts
            cap = ts_here.beats * (4.0 / ts_here.beatType) + 0.05
            for s_num in range(1, detected_staves + 1):
                evs = staff_events.get(s_num, [])
                trimmed: list[ScoreEvent] = []
                acc_beats = 0.0
                for e in evs:
                    eb = DURATION_BEATS[e.duration] * (1.5 if e.dots == 1 else (1.75 if e.dots == 2 else 1.0))
                    if e.tuplet:
                        eb *= e.tuplet.normal / max(1, e.tuplet.actual)
                    if acc_beats + eb <= cap or not trimmed:
                        trimmed.append(e)
                        acc_beats += eb
                    else:
                        break
                if not trimmed:
                    trimmed = [ScoreEvent(id=_uid("ev"), type="rest", pitches=[], duration="whole")]
                measure.staves[f"{part_id}:{s_num - 1}"] = StaffData(events=trimmed)

        final_clef = "grand" if detected_staves >= 2 else detected_clef
        parts.append(
            Part(
                id=part_id,
                name=pname,
                instrument=instrument,
                clef=final_clef,
                volume=0.85,
                muted=False,
            )
        )

    ordered_measures = [measures_by_idx[k] for k in sorted(measures_by_idx.keys())]
    if not ordered_measures:
        raise ValueError("No measures parsed from MusicXML.")

    # Fill "middle" markers on measures between volta ending "start" and "end" (supports large multi-measure spans!)
    open_ending_num: str | None = None
    for m in ordered_measures:
        if m.ending is not None:
            if m.ending.position == "start":
                open_ending_num = m.ending.numbers
            elif m.ending.position == "end":
                open_ending_num = None
            elif m.ending.position == "single":
                open_ending_num = None
        elif open_ending_num is not None:
            m.ending = VoltaEnding(numbers=open_ending_num, position="middle", openRight=False)

    # Ensure every measure has staves for every part
    for m in ordered_measures:
        for p in parts:
            s_count = 2 if p.clef == "grand" else 1
            for si in range(s_count):
                skey = f"{p.id}:{si}"
                if skey not in m.staves:
                    m.staves[skey] = StaffData(
                        events=[ScoreEvent(id=_uid("ev"), type="rest", pitches=[], duration="whole")]
                    )

    return ScoreDocument(
        title=title,
        subtitle=subtitle,
        composer=composer,
        defaultTempo=default_tempo,
        defaultTimeSignature=default_ts,
        defaultKeySignature=default_key,
        parts=parts,
        measures=ordered_measures,
    )


def export_musicxml(score: ScoreDocument) -> str:
    """Export canonical ScoreDocument to standard MusicXML 4.0 partwise string."""
    root = ET.Element("score-partwise", version="4.0")
    work = ET.SubElement(root, "work")
    ET.SubElement(work, "work-title").text = score.title
    ident = ET.SubElement(root, "identification")
    if score.composer:
        cr = ET.SubElement(ident, "creator", type="composer")
        cr.text = score.composer
    enc = ET.SubElement(ident, "encoding")
    ET.SubElement(enc, "software").text = "ScoreCut Studio"

    part_list = ET.SubElement(root, "part-list")
    for p in score.parts:
        sp = ET.SubElement(part_list, "score-part", id=p.id)
        ET.SubElement(sp, "part-name").text = p.name

    divisions = 24  # cleanly divides quarter, eighth, 16th, 32nd, triplets!
    dur_to_div = {
        "whole": 96,
        "half": 48,
        "quarter": 24,
        "eighth": 12,
        "16th": 6,
        "32nd": 3,
    }

    for p_idx, p in enumerate(score.parts):
        part_el = ET.SubElement(root, "part", id=p.id)
        staves_count = 2 if p.clef == "grand" else 1

        for m_idx, m in enumerate(score.measures):
            m_el = ET.SubElement(part_el, "measure", number=str(m.number))

            if m_idx == 0 or m.timeSignature is not None or m.keySignature is not None:
                attr = ET.SubElement(m_el, "attributes")
                if m_idx == 0:
                    ET.SubElement(attr, "divisions").text = str(divisions)
                ks = m.keySignature if m.keySignature is not None else (score.defaultKeySignature if m_idx == 0 else None)
                if ks is not None:
                    key_el = ET.SubElement(attr, "key")
                    ET.SubElement(key_el, "fifths").text = str(ks)
                ts = m.timeSignature if m.timeSignature is not None else (score.defaultTimeSignature if m_idx == 0 else None)
                if ts is not None:
                    time_el = ET.SubElement(attr, "time")
                    ET.SubElement(time_el, "beats").text = str(ts.beats)
                    ET.SubElement(time_el, "beat-type").text = str(ts.beatType)
                if m_idx == 0:
                    if staves_count == 2:
                        ET.SubElement(attr, "staves").text = "2"
                        c1 = ET.SubElement(attr, "clef", number="1")
                        ET.SubElement(c1, "sign").text = "G"
                        ET.SubElement(c1, "line").text = "2"
                        c2 = ET.SubElement(attr, "clef", number="2")
                        ET.SubElement(c2, "sign").text = "F"
                        ET.SubElement(c2, "line").text = "4"
                    else:
                        c1 = ET.SubElement(attr, "clef")
                        if p.clef == "bass":
                            ET.SubElement(c1, "sign").text = "F"
                            ET.SubElement(c1, "line").text = "4"
                        elif p.clef == "alto":
                            ET.SubElement(c1, "sign").text = "C"
                            ET.SubElement(c1, "line").text = "3"
                        else:
                            ET.SubElement(c1, "sign").text = "G"
                            ET.SubElement(c1, "line").text = "2"

            tempo = m.tempo if m.tempo is not None else (score.defaultTempo if m_idx == 0 else None)
            if p_idx == 0 and tempo is not None:
                d_el = ET.SubElement(m_el, "direction", placement="above")
                dt = ET.SubElement(d_el, "direction-type")
                met = ET.SubElement(dt, "metronome")
                ET.SubElement(met, "beat-unit").text = "quarter"
                ET.SubElement(met, "per-minute").text = str(int(round(tempo)))
                ET.SubElement(d_el, "sound", tempo=str(tempo))

            if p_idx == 0 and m.rehearsalMark:
                d_el = ET.SubElement(m_el, "direction", placement="above")
                dt = ET.SubElement(d_el, "direction-type")
                ET.SubElement(dt, "rehearsal").text = m.rehearsalMark

            if p_idx == 0 and m.segno:
                d_el = ET.SubElement(m_el, "direction", placement="above")
                dt = ET.SubElement(d_el, "direction-type")
                ET.SubElement(dt, "segno")

            if p_idx == 0 and m.coda:
                d_el = ET.SubElement(m_el, "direction", placement="above")
                dt = ET.SubElement(d_el, "direction-type")
                ET.SubElement(dt, "coda")

            if p_idx == 0 and m.navJump:
                d_el = ET.SubElement(m_el, "direction", placement="above")
                dt = ET.SubElement(d_el, "direction-type")
                ET.SubElement(dt, "words").text = m.navJump

            # Left barline (repeat-start ||: and/or volta ending start)
            need_left_bl = (m.repeatStart or m.barline == "repeat-start") or (
                p_idx == 0 and m.ending is not None and m.ending.position in ("single", "start")
            )
            if need_left_bl:
                bl_l = ET.SubElement(m_el, "barline", location="left")
                if m.repeatStart or m.barline == "repeat-start":
                    ET.SubElement(bl_l, "bar-style").text = "heavy-light"
                    ET.SubElement(bl_l, "repeat", direction="forward")
                if p_idx == 0 and m.ending is not None and m.ending.position in ("single", "start"):
                    ET.SubElement(bl_l, "ending", number=m.ending.numbers, type="start")

            for si in range(staves_count):
                skey = f"{p.id}:{si}"
                staff_data = m.staves.get(skey)
                events = staff_data.events if staff_data else []
                total_div = 0
                for ev in events:
                    if si == 0 and ev.chordSymbol:
                        harm = ET.SubElement(m_el, "harmony")
                        root_el = ET.SubElement(harm, "root")
                        cs = ev.chordSymbol
                        ET.SubElement(root_el, "root-step").text = cs[0].upper() if cs else "C"
                        rem = cs[1:]
                        if rem.startswith("#"):
                            ET.SubElement(root_el, "root-alter").text = "1"
                            rem = rem[1:]
                        elif rem.startswith("b"):
                            ET.SubElement(root_el, "root-alter").text = "-1"
                            rem = rem[1:]
                        k_el = ET.SubElement(harm, "kind", text=rem)
                        k_el.text = "minor" if rem.startswith("m") and not rem.startswith("maj") else "major"

                    if si == 0 and ev.dynamic:
                        d_el = ET.SubElement(m_el, "direction", placement="below")
                        dt = ET.SubElement(d_el, "direction-type")
                        dy = ET.SubElement(dt, "dynamics")
                        ET.SubElement(dy, ev.dynamic)

                    base_d = dur_to_div.get(ev.duration, 24)
                    if ev.dots == 1:
                        base_d = int(base_d * 1.5)
                    elif ev.dots == 2:
                        base_d = int(base_d * 1.75)
                    if ev.tuplet:
                        base_d = max(1, int(round(base_d * ev.tuplet.normal / max(1, ev.tuplet.actual))))
                    total_div += base_d

                    if ev.type == "rest" or not ev.pitches:
                        n_el = ET.SubElement(m_el, "note")
                        ET.SubElement(n_el, "rest")
                        ET.SubElement(n_el, "duration").text = str(base_d)
                        ET.SubElement(n_el, "voice").text = str(si + 1)
                        ET.SubElement(n_el, "type").text = ev.duration
                        for _ in range(ev.dots):
                            ET.SubElement(n_el, "dot")
                        if staves_count == 2:
                            ET.SubElement(n_el, "staff").text = str(si + 1)
                    else:
                        # Emit grace notes right before main note
                        for gp in ev.graceNotes:
                            g_el = ET.SubElement(m_el, "note")
                            ET.SubElement(g_el, "grace", slash="yes")
                            gp_el = ET.SubElement(g_el, "pitch")
                            ET.SubElement(gp_el, "step").text = gp.step
                            if gp.alter != 0:
                                ET.SubElement(gp_el, "alter").text = str(gp.alter)
                            ET.SubElement(gp_el, "octave").text = str(gp.octave)
                            ET.SubElement(g_el, "voice").text = str(si + 1)
                            ET.SubElement(g_el, "type").text = "16th"
                            if staves_count == 2:
                                ET.SubElement(g_el, "staff").text = str(si + 1)

                        for pitch_idx, pitch in enumerate(ev.pitches):
                            n_el = ET.SubElement(m_el, "note")
                            if pitch_idx > 0:
                                ET.SubElement(n_el, "chord")
                            p_el = ET.SubElement(n_el, "pitch")
                            ET.SubElement(p_el, "step").text = pitch.step
                            if pitch.alter != 0:
                                ET.SubElement(p_el, "alter").text = str(pitch.alter)
                            ET.SubElement(p_el, "octave").text = str(pitch.octave)
                            ET.SubElement(n_el, "duration").text = str(base_d)
                            if pitch.tiedToNext:
                                ET.SubElement(n_el, "tie", type="start")
                            ET.SubElement(n_el, "voice").text = str(si + 1)
                            ET.SubElement(n_el, "type").text = ev.duration
                            for _ in range(ev.dots):
                                ET.SubElement(n_el, "dot")
                            if staves_count == 2:
                                ET.SubElement(n_el, "staff").text = str(si + 1)
                            if pitch_idx == 0 and (ev.articulation or ev.slur):
                                notations_el = ET.SubElement(n_el, "notations")
                                if ev.slur == "start":
                                    ET.SubElement(notations_el, "slur", type="start", number="1")
                                elif ev.slur == "end":
                                    ET.SubElement(notations_el, "slur", type="stop", number="1")
                                if ev.articulation == "fermata":
                                    ET.SubElement(notations_el, "fermata")
                                elif ev.articulation in ("trill", "mordent"):
                                    orn_el = ET.SubElement(notations_el, "ornaments")
                                    ET.SubElement(orn_el, "trill-mark" if ev.articulation == "trill" else "mordent")
                                elif ev.articulation == "breath":
                                    art_el = ET.SubElement(notations_el, "articulations")
                                    ET.SubElement(art_el, "breath-mark")
                                elif ev.articulation in ("staccato", "accent", "tenuto"):
                                    art_el = ET.SubElement(notations_el, "articulations")
                                    ET.SubElement(art_el, ev.articulation)
                            if pitch_idx == 0 and ev.lyric:
                                lyr = ET.SubElement(n_el, "lyric", number="1")
                                ET.SubElement(lyr, "syllabic").text = "single"
                                ET.SubElement(lyr, "text").text = ev.lyric

                if staves_count == 2 and si == 0 and total_div > 0:
                    bk = ET.SubElement(m_el, "backup")
                    ET.SubElement(bk, "duration").text = str(total_div)

            is_rep_end = bool(m.repeatEnd or m.barline == "repeat-end")
            need_ending_stop = p_idx == 0 and m.ending is not None and m.ending.position in ("single", "end")
            if is_rep_end or need_ending_stop or m.barline in ("double", "final"):
                bl = ET.SubElement(m_el, "barline", location="right")
                if is_rep_end:
                    ET.SubElement(bl, "bar-style").text = "light-heavy"
                    if need_ending_stop and m.ending is not None:
                        ET.SubElement(bl, "ending", number=m.ending.numbers, type="discontinue" if m.ending.openRight else "stop")
                    ET.SubElement(bl, "repeat", direction="backward", times=str(max(2, m.repeatTimes)))
                else:
                    if m.barline == "final":
                        ET.SubElement(bl, "bar-style").text = "light-heavy"
                    elif m.barline == "double":
                        ET.SubElement(bl, "bar-style").text = "light-light"
                    if need_ending_stop and m.ending is not None:
                        ET.SubElement(bl, "ending", number=m.ending.numbers, type="discontinue" if m.ending.openRight else "stop")

    rough = ET.tostring(root, encoding="utf-8")
    pretty = minidom.parseString(rough).toprettyxml(indent="  ", encoding="utf-8")
    return pretty.decode("utf-8")
