from __future__ import annotations

import uuid
from .models import (
    Measure,
    Part,
    Pitch,
    ScoreDocument,
    ScoreEvent,
    StaffData,
    TimeSignature,
    VoltaEnding,
)


def _uid(prefix: str = "ev") -> str:
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


def _n(
    step: str,
    octave: int,
    duration: str = "quarter",
    alter: int = 0,
    dots: int = 0,
    chord: str | None = None,
    lyric: str | None = None,
    dynamic: str | None = None,
    articulation: str | None = None,
    tied: bool = False,
    slur: str | None = None,
    extra_pitches: list[tuple[str, int, int]] | None = None,
    grace: list[tuple[str, int, int]] | None = None,
) -> ScoreEvent:
    pitches = [Pitch(step=step, octave=octave, alter=alter, tiedToNext=tied)]
    if extra_pitches:
        for s, o, a in extra_pitches:
            pitches.append(Pitch(step=s, octave=o, alter=a, tiedToNext=tied))
    grace_notes = [Pitch(step=s, octave=o, alter=a) for s, o, a in (grace or [])]
    return ScoreEvent(
        id=_uid(),
        type="note",
        pitches=pitches,
        graceNotes=grace_notes,
        duration=duration,
        dots=dots,
        chordSymbol=chord,
        lyric=lyric,
        dynamic=dynamic,
        articulation=articulation,
        slur=slur,
    )


def _r(duration: str = "quarter", dots: int = 0) -> ScoreEvent:
    return ScoreEvent(id=_uid(), type="rest", pitches=[], duration=duration, dots=dots)


def build_jasmine_flower() -> ScoreDocument:
    """16-measure Piano Grand Staff arrangement of 茉莉花 (Jasmine Flower) in C Major."""
    part_id = "part_piano"
    treble_key = f"{part_id}:0"
    bass_key = f"{part_id}:1"

    measures_spec: list[tuple[list[ScoreEvent], list[ScoreEvent], str | None, str]] = [
        # M1: 好一朵美丽的 | E4(q) E4(8) G4(8) A4(8) C5(8) C5(8) A4(8)
        (
            [
                _n("E", 4, "quarter", chord="C", lyric="好", dynamic="mp"),
                _n("E", 4, "eighth", lyric="一"),
                _n("G", 4, "eighth", lyric="朵"),
                _n("A", 4, "eighth", chord="Am", lyric="美"),
                _n("C", 5, "eighth", lyric="丽"),
                _n("C", 5, "eighth", lyric="的"),
                _n("A", 4, "eighth", lyric="茉"),
            ],
            [
                _n("C", 3, "half", extra_pitches=[("G", 3, 0)]),
                _n("A", 2, "half", extra_pitches=[("E", 3, 0)]),
            ],
            "A",
            "normal",
        ),
        # M2: 茉莉花 | G4(q) G4(8) A4(8) G4(h)
        (
            [
                _n("G", 4, "quarter", chord="C", lyric="莉"),
                _n("G", 4, "eighth", lyric="花"),
                _n("A", 4, "eighth"),
                _n("G", 4, "half", chord="G7"),
            ],
            [
                _n("C", 3, "half", extra_pitches=[("G", 3, 0)]),
                _n("G", 2, "half", extra_pitches=[("D", 3, 0), ("F", 3, 0)]),
            ],
            None,
            "normal",
        ),
        # M3: 好一朵美丽的 | E4(q) E4(8) G4(8) A4(8) C5(8) C5(8) A4(8)
        (
            [
                _n("E", 4, "quarter", chord="C", lyric="好"),
                _n("E", 4, "eighth", lyric="一"),
                _n("G", 4, "eighth", lyric="朵"),
                _n("A", 4, "eighth", chord="F", lyric="美"),
                _n("C", 5, "eighth", lyric="丽"),
                _n("C", 5, "eighth", lyric="的"),
                _n("A", 4, "eighth", lyric="茉"),
            ],
            [
                _n("C", 3, "half", extra_pitches=[("E", 3, 0), ("G", 3, 0)]),
                _n("F", 2, "half", extra_pitches=[("C", 3, 0), ("A", 3, 0)]),
            ],
            None,
            "normal",
        ),
        # M4: 茉莉花 | G4(q) G4(8) A4(8) G4(h)
        (
            [
                _n("G", 4, "quarter", chord="C", lyric="莉"),
                _n("G", 4, "eighth", lyric="花"),
                _n("A", 4, "eighth"),
                _n("G", 4, "half", chord="G"),
            ],
            [
                _n("C", 3, "half", extra_pitches=[("G", 3, 0)]),
                _n("G", 2, "half", extra_pitches=[("B", 2, 0), ("D", 3, 0)]),
            ],
            None,
            "normal",
        ),
        # M5: 芬芳美丽满枝桠 | G4(q) G4(q) G4(q) E4(8) G4(8)
        (
            [
                _n("G", 4, "quarter", chord="C", lyric="芬", dynamic="mf"),
                _n("G", 4, "quarter", lyric="芳"),
                _n("G", 4, "quarter", chord="Em", lyric="美"),
                _n("E", 4, "eighth", lyric="丽"),
                _n("G", 4, "eighth", lyric="满"),
            ],
            [
                _n("C", 3, "half", extra_pitches=[("G", 3, 0)]),
                _n("E", 3, "half", extra_pitches=[("B", 3, 0)]),
            ],
            "B",
            "normal",
        ),
        # M6: 枝桠 | A4(q) A4(q) G4(h)
        (
            [
                _n("A", 4, "quarter", chord="F", lyric="枝"),
                _n("A", 4, "quarter", lyric="桠"),
                _n("G", 4, "half", chord="C"),
            ],
            [
                _n("F", 2, "half", extra_pitches=[("C", 3, 0)]),
                _n("C", 3, "half", extra_pitches=[("E", 3, 0), ("G", 3, 0)]),
            ],
            None,
            "normal",
        ),
        # M7: 又香又白人人夸 | E4(q) D4(8) E4(8) G4(q) E4(8) D4(8)
        (
            [
                _n("E", 4, "quarter", chord="Am", lyric="又"),
                _n("D", 4, "eighth", lyric="香"),
                _n("E", 4, "eighth", lyric="又"),
                _n("G", 4, "quarter", chord="Dm7", lyric="白"),
                _n("E", 4, "eighth", lyric="人"),
                _n("D", 4, "eighth", lyric="人"),
            ],
            [
                _n("A", 2, "half", extra_pitches=[("E", 3, 0)]),
                _n("D", 3, "half", extra_pitches=[("A", 3, 0)]),
            ],
            None,
            "normal",
        ),
        # M8: 夸 | C4(q) C4(8) D4(8) C4(h)
        (
            [
                _n("C", 4, "quarter", chord="G7", lyric="夸"),
                _n("C", 4, "eighth"),
                _n("D", 4, "eighth"),
                _n("C", 4, "half", chord="C"),
            ],
            [
                _n("G", 2, "half", extra_pitches=[("F", 3, 0)]),
                _n("C", 3, "half", extra_pitches=[("E", 3, 0), ("G", 3, 0)]),
            ],
            None,
            "double",
        ),
        # M9: 让我来将你摘下 | E4(q) D4(q) C4(q) E4(q)
        (
            [
                _n("E", 4, "quarter", chord="C", lyric="让", dynamic="mp"),
                _n("D", 4, "quarter", lyric="我"),
                _n("C", 4, "quarter", chord="Am", lyric="来"),
                _n("E", 4, "quarter", lyric="将"),
            ],
            [
                _n("C", 3, "half", extra_pitches=[("G", 3, 0)]),
                _n("A", 2, "half", extra_pitches=[("E", 3, 0)]),
            ],
            "C",
            "normal",
        ),
        # M10: 你摘下 | D4(q) E4(8) G4(8) D4(h)
        (
            [
                _n("D", 4, "quarter", chord="Dm7", lyric="你"),
                _n("E", 4, "eighth", lyric="摘"),
                _n("G", 4, "eighth", lyric="下"),
                _n("D", 4, "half", chord="G7"),
            ],
            [
                _n("D", 3, "half", extra_pitches=[("F", 3, 0), ("A", 3, 0)]),
                _n("G", 2, "half", extra_pitches=[("D", 3, 0), ("F", 3, 0)]),
            ],
            None,
            "normal",
        ),
        # M11: 送给别人家 | C4(q) A3(8) C4(8) D4(q) E4(8) D4(8)
        (
            [
                _n("C", 4, "quarter", chord="Am", lyric="送"),
                _n("A", 3, "eighth", lyric="给"),
                _n("C", 4, "eighth", lyric="别"),
                _n("D", 4, "quarter", chord="Dm", lyric="人"),
                _n("E", 4, "eighth", lyric="家"),
                _n("D", 4, "eighth"),
            ],
            [
                _n("A", 2, "half", extra_pitches=[("E", 3, 0)]),
                _n("D", 3, "half", extra_pitches=[("A", 3, 0)]),
            ],
            None,
            "normal",
        ),
        # M12: 茉莉花呀茉莉花 | C4(q) D4(8) E4(8) G4(h)
        (
            [
                _n("C", 4, "quarter", chord="F", lyric="茉"),
                _n("D", 4, "eighth", lyric="莉"),
                _n("E", 4, "eighth", lyric="花"),
                _n("G", 4, "half", chord="G7", lyric="呀"),
            ],
            [
                _n("F", 2, "half", extra_pitches=[("C", 3, 0)]),
                _n("G", 2, "half", extra_pitches=[("D", 3, 0), ("F", 3, 0)]),
            ],
            None,
            "normal",
        ),
        # M13: 茉莉花呀茉莉花 (climax)
        (
            [
                _n("A", 4, "quarter", chord="F", lyric="茉", dynamic="f"),
                _n("C", 5, "eighth", lyric="莉"),
                _n("A", 4, "eighth", lyric="花"),
                _n("G", 4, "quarter", chord="C", lyric="呀"),
                _n("E", 4, "quarter", lyric="茉"),
            ],
            [
                _n("F", 2, "half", extra_pitches=[("C", 3, 0), ("A", 3, 0)]),
                _n("C", 3, "half", extra_pitches=[("G", 3, 0)]),
            ],
            None,
            "normal",
        ),
        # M14: 莉花
        (
            [
                _n("D", 4, "quarter", chord="Dm7", lyric="莉"),
                _n("E", 4, "quarter", lyric="花"),
                _n("G", 4, "half", chord="G7"),
            ],
            [
                _n("D", 3, "half", extra_pitches=[("A", 3, 0)]),
                _n("G", 2, "half", extra_pitches=[("D", 3, 0), ("F", 3, 0)]),
            ],
            None,
            "normal",
        ),
        # M15: 尾声渐弱
        (
            [
                _n("E", 4, "quarter", chord="Am", lyric="茉", dynamic="mp"),
                _n("D", 4, "quarter", lyric="莉"),
                _n("C", 4, "quarter", chord="G7", lyric="花"),
                _n("D", 4, "quarter"),
            ],
            [
                _n("A", 2, "half", extra_pitches=[("E", 3, 0)]),
                _n("G", 2, "half", extra_pitches=[("B", 2, 0), ("F", 3, 0)]),
            ],
            None,
            "normal",
        ),
        # M16: 终止
        (
            [
                _n("C", 4, "whole", chord="C", articulation="fermata", extra_pitches=[("E", 4, 0), ("G", 4, 0)]),
            ],
            [
                _n("C", 3, "whole", extra_pitches=[("G", 3, 0)]),
            ],
            None,
            "final",
        ),
    ]

    measures: list[Measure] = []
    for idx, (rh, lh, mark, barline) in enumerate(measures_spec, start=1):
        measures.append(
            Measure(
                id=_uid("m"),
                number=idx,
                rehearsalMark=mark,
                barline=barline,
                staves={
                    treble_key: StaffData(events=rh),
                    bass_key: StaffData(events=lh),
                },
            )
        )

    return ScoreDocument(
        title="茉莉花 (Jasmine Flower)",
        subtitle="钢琴弹唱 / 动态跟奏示范曲",
        composer="江苏民歌 · ScoreCut 编配",
        defaultTempo=88.0,
        defaultTimeSignature=TimeSignature(beats=4, beatType=4),
        defaultKeySignature=0,
        parts=[
            Part(
                id=part_id,
                name="钢琴",
                instrument="piano",
                clef="grand",
                volume=0.85,
                muted=False,
            )
        ],
        measures=measures,
    )


def build_ode_to_joy() -> ScoreDocument:
    """16-measure Ode to Joy (Beethoven) in C major for Piano Grand Staff."""
    part_id = "part_piano"
    treble_key = f"{part_id}:0"
    bass_key = f"{part_id}:1"

    spec = [
        # M1-M4
        ([_n("E",4,"quarter",chord="C",dynamic="mf"), _n("E",4,"quarter"), _n("F",4,"quarter"), _n("G",4,"quarter")],
         [_n("C",3,"whole",extra_pitches=[("G",3,0)])], "A", "normal"),
        ([_n("G",4,"quarter",chord="G7"), _n("F",4,"quarter"), _n("E",4,"quarter"), _n("D",4,"quarter")],
         [_n("G",2,"whole",extra_pitches=[("D",3,0),("F",3,0)])], None, "normal"),
        ([_n("C",4,"quarter",chord="C"), _n("C",4,"quarter"), _n("D",4,"quarter"), _n("E",4,"quarter")],
         [_n("C",3,"half",extra_pitches=[("G",3,0)]), _n("E",3,"half")], None, "normal"),
        ([_n("E",4,"quarter",dots=1,chord="G"), _n("D",4,"eighth"), _n("D",4,"half")],
         [_n("G",2,"whole",extra_pitches=[("D",3,0)])], None, "normal"),
        # M5-M8
        ([_n("E",4,"quarter",chord="C"), _n("E",4,"quarter"), _n("F",4,"quarter"), _n("G",4,"quarter")],
         [_n("C",3,"whole",extra_pitches=[("E",3,0),("G",3,0)])], None, "normal"),
        ([_n("G",4,"quarter",chord="G7"), _n("F",4,"quarter"), _n("E",4,"quarter"), _n("D",4,"quarter")],
         [_n("G",2,"whole",extra_pitches=[("B",2,0),("F",3,0)])], None, "normal"),
        ([_n("C",4,"quarter",chord="C"), _n("C",4,"quarter"), _n("D",4,"quarter",chord="G"), _n("E",4,"quarter")],
         [_n("C",3,"half",extra_pitches=[("G",3,0)]), _n("G",2,"half",extra_pitches=[("B",2,0)])], None, "normal"),
        ([_n("D",4,"quarter",dots=1,chord="G7"), _n("C",4,"eighth"), _n("C",4,"half",chord="C")],
         [_n("G",2,"half",extra_pitches=[("F",3,0)]), _n("C",3,"half",extra_pitches=[("E",3,0)])], None, "double"),
        # M9-M12
        ([_n("D",4,"quarter",chord="G",dynamic="mp"), _n("D",4,"quarter"), _n("E",4,"quarter"), _n("C",4,"quarter")],
         [_n("G",2,"half",extra_pitches=[("D",3,0)]), _n("C",3,"half",extra_pitches=[("G",3,0)])], "B", "normal"),
        ([_n("D",4,"quarter",chord="G"), _n("E",4,"eighth"), _n("F",4,"eighth"), _n("E",4,"quarter"), _n("C",4,"quarter")],
         [_n("G",2,"half",extra_pitches=[("D",3,0)]), _n("A",2,"half",extra_pitches=[("E",3,0)])], None, "normal"),
        ([_n("D",4,"quarter",chord="G"), _n("E",4,"eighth"), _n("F",4,"eighth"), _n("E",4,"quarter"), _n("D",4,"quarter")],
         [_n("G",2,"half",extra_pitches=[("D",3,0)]), _n("B",2,"half",extra_pitches=[("F",3,0)])], None, "normal"),
        ([_n("C",4,"quarter",chord="Am"), _n("D",4,"quarter",chord="D7"), _n("G",3,"half",chord="G")],
         [_n("A",2,"quarter"), _n("F",2,"quarter",alter=1), _n("G",2,"half",extra_pitches=[("D",3,0)])], None, "normal"),
        # M13-M16
        ([_n("E",4,"quarter",chord="C",dynamic="f"), _n("E",4,"quarter"), _n("F",4,"quarter"), _n("G",4,"quarter")],
         [_n("C",3,"half",extra_pitches=[("G",3,0)]), _n("E",3,"half",extra_pitches=[("C",4,0)])], None, "normal"),
        ([_n("G",4,"quarter",chord="G7"), _n("F",4,"quarter"), _n("E",4,"quarter"), _n("D",4,"quarter")],
         [_n("G",2,"half",extra_pitches=[("F",3,0)]), _n("B",2,"half",extra_pitches=[("F",3,0)])], None, "normal"),
        ([_n("C",4,"quarter",chord="C"), _n("C",4,"quarter"), _n("D",4,"quarter",chord="G7"), _n("E",4,"quarter")],
         [_n("C",3,"half",extra_pitches=[("G",3,0)]), _n("G",2,"half",extra_pitches=[("F",3,0)])], None, "normal"),
        ([_n("D",4,"quarter",dots=1,chord="G7"), _n("C",4,"eighth"), _n("C",4,"half",chord="C",articulation="fermata")],
         [_n("G",2,"half",extra_pitches=[("F",3,0)]), _n("C",3,"half",extra_pitches=[("E",3,0),("G",3,0)])], None, "final"),
    ]

    measures = [
        Measure(
            id=_uid("m"),
            number=idx,
            rehearsalMark=mark,
            barline=barline,
            staves={treble_key: StaffData(events=rh), bass_key: StaffData(events=lh)},
        )
        for idx, (rh, lh, mark, barline) in enumerate(spec, start=1)
    ]

    return ScoreDocument(
        title="欢乐颂 (Ode to Joy)",
        subtitle="第九交响曲主题 · 演奏跟奏版",
        composer="Ludwig van Beethoven",
        defaultTempo=112.0,
        defaultTimeSignature=TimeSignature(beats=4, beatType=4),
        defaultKeySignature=0,
        parts=[Part(id=part_id, name="钢琴", instrument="piano", clef="grand", volume=0.85)],
        measures=measures,
    )


def build_flute_solo() -> ScoreDocument:
    """18-measure Flute / Solo Chinese Melody in F Major (1=F, ♩=72) showcasing intro parens,
    cross-barline tie, grace notes, mordents, breath marks, repeat barlines ||: ... :||,
    and wide-span multi-measure 1st / 2nd endings (1. / 2.)."""
    part_id = "part_flute"
    skey = f"{part_id}:0"

    # In F major (1=F, fifths=-1): 1=F4, 2=G4, 3=A4, 4=Bb4, #4=B4, 5=C5, 6=D5, 7=E5
    # Low octave (below F4): 5.=C4, 6.=D4, 7.=E4
    measures: list[Measure] = []

    def _m(
        idx: int,
        evs: list[ScoreEvent],
        barline: str = "normal",
        repeat_start: bool = False,
        repeat_end: bool = False,
        intro_start: bool = False,
        intro_end: bool = False,
        ending: VoltaEnding | None = None,
    ) -> Measure:
        return Measure(
            id=_uid("m"),
            number=idx,
            barline=barline,
            repeatStart=repeat_start,
            repeatEnd=repeat_end,
            repeatTimes=2,
            introParenStart=intro_start,
            introParenEnd=intro_end,
            ending=ending,
            staves={skey: StaffData(events=evs)},
        )

    # Row 1: Intro ( M1..M4 )
    measures.append(_m(1, [_r("whole")], intro_start=True))  # ( 0 0 0 0
    measures.append(_m(2, [_n("A", 4, "half"), _n("E", 4, "half")]))  # 3 - 7. -
    measures.append(_m(3, [_n("D", 4, "whole")]))  # 6. - - -
    measures.append(_m(4, [_n("G", 4, "half", dots=1, slur="start"), _n("G", 4, "eighth", slur="end"), _n("A", 4, "eighth", tied=True)]))  # 2 - - 2_3 (cross-barline tie!)

    # Row 2: Intro melody M5..M8
    measures.append(_m(5, [_n("A", 4, "whole", articulation="breath")]))  # 3 - - - v
    measures.append(_m(6, [
        _n("D", 4, "quarter", dots=1, grace=[("C", 4, 0)]),  # 5/6.
        _n("F", 4, "eighth"),
        _n("G", 4, "eighth", slur="start"),
        _n("A", 4, "eighth", slur="end"),
        _n("C", 4, "eighth"),
        _n("E", 4, "eighth", grace=[("F", 4, 0)]),  # 1/7.
    ]))
    measures.append(_m(7, [_n("D", 4, "whole")]))
    measures.append(_m(8, [
        _n("F", 4, "quarter", dots=1, grace=[("D", 4, 0)]),  # 6./1
        _n("D", 4, "eighth"),
        _n("G", 4, "eighth", slur="start"),
        _n("A", 4, "eighth", slur="end"),
        _n("C", 5, "eighth"),
        _n("B", 4, "eighth", alter=0, articulation="mordent"),
    ]))

    # Row 3: End of intro M9..M12 )
    measures.append(_m(9, [_n("A", 4, "half", dots=1), _n("A", 4, "eighth", slur="start"), _n("C", 5, "eighth", slur="end")]))
    measures.append(_m(10, [
        _n("D", 4, "quarter", dots=1, grace=[("C", 4, 0)]),
        _n("F", 5, "eighth"),
        _n("D", 5, "quarter"),
        _n("C", 5, "eighth", slur="start"),
        _n("A", 4, "eighth", slur="end"),
    ]))
    measures.append(_m(11, [_n("G", 4, "whole", articulation="mordent")]))
    measures.append(_m(12, [
        _n("E", 4, "quarter", dots=1),
        _n("D", 4, "eighth"),
        _n("C", 4, "quarter"),
        _n("D", 4, "eighth"),
        _n("E", 4, "eighth"),
    ], intro_end=True))  # ... )

    # Row 4: Main section with ||: repeat start on M13, and wide 2-bar 1st ending (M15-M16 :||)
    measures.append(_m(13, [
        _n("D", 4, "quarter", dots=1, slur="start", grace=[("C", 4, 0)]),
        _n("F", 4, "eighth", slur="end"),
        _n("G", 4, "eighth", slur="start"),
        _n("A", 4, "eighth", slur="end"),
        _n("C", 4, "eighth"),
        _n("E", 4, "eighth"),
    ], barline="repeat-start", repeat_start=True))
    measures.append(_m(14, [_n("D", 4, "whole", articulation="breath")]))
    measures.append(_m(15, [
        _n("F", 4, "quarter", dots=1, grace=[("D", 4, 0)]),
        _n("D", 4, "eighth"),
        _n("G", 4, "eighth", slur="start"),
        _n("A", 4, "eighth", slur="end"),
        _n("C", 5, "eighth"),
        _n("B", 4, "eighth", alter=0, articulation="mordent"),
    ], ending=VoltaEnding(numbers="1", position="start", openRight=False)))
    measures.append(_m(16, [
        _n("A", 4, "half", dots=1, articulation="breath"),
        _n("G", 4, "eighth", grace=[("A", 4, 0)], slur="start"),  # 3/2
        _n("C", 5, "eighth", slur="end"),
    ], barline="repeat-end", repeat_end=True, ending=VoltaEnding(numbers="1", position="end", openRight=False)))

    # Row 5: Wide 2-bar 2nd ending (M17-M18) leading to final cadence
    measures.append(_m(17, [
        _n("A", 4, "half", dots=1),
        _n("G", 4, "eighth", slur="start"),
        _n("F", 4, "eighth", slur="end"),
    ], ending=VoltaEnding(numbers="2", position="start", openRight=False)))
    measures.append(_m(18, [
        _n("D", 4, "whole", articulation="fermata"),
    ], barline="final", ending=VoltaEnding(numbers="2", position="end", openRight=True)))

    return ScoreDocument(
        title="归  来 (竹笛独奏示范)",
        subtitle="筒音作 5 指法演奏",
        composer="示范编配 · ScoreCut",
        defaultTempo=72.0,
        defaultTimeSignature=TimeSignature(beats=4, beatType=4),
        defaultKeySignature=-1,
        parts=[Part(id=part_id, name="笛子", instrument="flute", clef="treble", volume=0.9)],
        measures=measures,
    )


def build_blank_score(grand: bool = False) -> ScoreDocument:
    part_id = "part_1"
    measures: list[Measure] = []
    for idx in range(1, 9):
        staves = {f"{part_id}:0": StaffData(events=[_r("whole")])}
        if grand:
            staves[f"{part_id}:1"] = StaffData(events=[_r("whole")])
        measures.append(
            Measure(
                id=_uid("m"),
                number=idx,
                barline="final" if idx == 8 else "normal",
                staves=staves,
            )
        )
    return ScoreDocument(
        title="未命名乐谱",
        subtitle="",
        composer="",
        defaultTempo=100.0,
        defaultTimeSignature=TimeSignature(beats=4, beatType=4),
        defaultKeySignature=0,
        parts=[
            Part(
                id=part_id,
                name="钢琴" if grand else "主旋律",
                instrument="piano",
                clef="grand" if grand else "treble",
                volume=0.85,
            )
        ],
        measures=measures,
    )
