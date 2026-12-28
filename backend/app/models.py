from __future__ import annotations

from typing import Literal, Optional
from pydantic import BaseModel, Field, field_validator


StepName = Literal["C", "D", "E", "F", "G", "A", "B"]
DurationName = Literal["whole", "half", "quarter", "eighth", "16th", "32nd"]
ClefType = Literal["treble", "bass", "alto", "grand"]
InstrumentType = Literal["piano", "violin", "flute", "guitar", "cello", "voice", "synth"]
BarlineType = Literal["normal", "double", "final", "repeat-start", "repeat-end"]
ArticulationType = Literal["staccato", "accent", "tenuto", "fermata", "trill", "mordent", "breath"]
VoltaPosition = Literal["single", "start", "middle", "end"]
NavJumpType = Literal[
    "D.C.",
    "D.C. al Fine",
    "D.C. al Coda",
    "D.S.",
    "D.S. al Fine",
    "D.S. al Coda",
    "To Coda",
    "Fine",
]


class VoltaEnding(BaseModel):
    numbers: str = "1"
    position: VoltaPosition = "single"
    openRight: bool = False


class Pitch(BaseModel):
    step: StepName
    octave: int = Field(ge=1, le=8)
    alter: int = Field(default=0, ge=-2, le=2)
    tiedToNext: bool = False
    fingering: Optional[str] = None


class TupletInfo(BaseModel):
    actual: int = 3
    normal: int = 2


class ScoreEvent(BaseModel):
    id: str
    type: Literal["note", "rest"] = "note"
    pitches: list[Pitch] = Field(default_factory=list)
    duration: DurationName = "quarter"
    dots: int = Field(default=0, ge=0, le=2)
    tuplet: Optional[TupletInfo] = None
    chordSymbol: Optional[str] = None
    lyric: Optional[str] = None
    dynamic: Optional[str] = None
    articulation: Optional[ArticulationType] = None
    slur: Optional[Literal["start", "end"]] = None
    introParenStart: bool = False
    introParenEnd: bool = False
    graceNotes: list[Pitch] = Field(default_factory=list)
    annotation: Optional[str] = None


class TimeSignature(BaseModel):
    beats: int = Field(default=4, ge=1, le=16)
    beatType: int = Field(default=4, ge=1, le=16)


class StaffData(BaseModel):
    events: list[ScoreEvent] = Field(default_factory=list)


class Measure(BaseModel):
    id: str
    number: int
    timeSignature: Optional[TimeSignature] = None
    keySignature: Optional[int] = Field(default=None, ge=-7, le=7)
    tempo: Optional[float] = Field(default=None, ge=20, le=320)
    rehearsalMark: Optional[str] = None
    barline: BarlineType = "normal"
    repeatStart: bool = False
    repeatEnd: bool = False
    repeatTimes: int = Field(default=2, ge=2, le=8)
    ending: Optional[VoltaEnding] = None
    introParenStart: bool = False
    introParenEnd: bool = False
    segno: bool = False
    coda: bool = False
    navJump: Optional[NavJumpType] = None
    syncStartSec: Optional[float] = None
    staves: dict[str, StaffData] = Field(default_factory=dict)


class Part(BaseModel):
    id: str
    name: str
    instrument: InstrumentType = "piano"
    clef: ClefType = "treble"
    volume: float = Field(default=0.85, ge=0.0, le=2.0)
    muted: bool = False


class ScoreDocument(BaseModel):
    title: str = "未命名乐谱"
    subtitle: str = ""
    composer: str = ""
    defaultTempo: float = Field(default=100.0, ge=20, le=320)
    defaultTimeSignature: TimeSignature = Field(default_factory=TimeSignature)
    defaultKeySignature: int = Field(default=0, ge=-7, le=7)
    parts: list[Part] = Field(default_factory=list)
    measures: list[Measure] = Field(default_factory=list)
    stepSyncStartSecs: dict[str, float] = Field(default_factory=dict)


class AudioAnalysis(BaseModel):
    bpm: float = 100.0
    beats: list[float] = Field(default_factory=list)
    downbeats: list[float] = Field(default_factory=list)
    onsets: list[float] = Field(default_factory=list)
    peaks: list[float] = Field(default_factory=list)
    detectedKey: str = "C major"
    detectedKeyFifths: int = 0
    duration: float = 0.0
    firstOnsetSec: float = 0.0


class AudioTrack(BaseModel):
    id: str
    name: str
    filename: str
    url: str
    duration: float = 0.0
    offsetSec: float = 0.0
    trimStartSec: float = 0.0
    trimEndSec: float = 0.0
    volume: float = Field(default=1.0, ge=0.0, le=2.0)
    pan: float = Field(default=0.0, ge=-1.0, le=1.0)
    muted: bool = False
    solo: bool = False
    color: str = "#38bdf8"
    analysis: Optional[AudioAnalysis] = None


class VideoConfig(BaseModel):
    viewMode: Literal["staff", "staff-jianpu", "jianpu"] = "staff-jianpu"
    layoutMode: Literal["page-flip", "vertical-scroll"] = "page-flip"
    resolution: Literal["1920x1080", "1280x720", "1080x1920", "2560x1440"] = "1920x1080"
    fps: Literal[24, 30, 60] = 30
    theme: Literal["concert-ivory", "pure-white", "stage-dark", "midnight-blue"] = "concert-ivory"
    measuresPerSystem: int = Field(default=4, ge=1, le=8)
    systemsPerPage: int = Field(default=3, ge=1, le=6)
    notationScale: float = Field(default=1.0, ge=0.75, le=1.45)
    highlightStyle: Literal["cursor-and-note", "note-glow", "cursor-bar"] = "cursor-and-note"
    highlightColor: str = "#2563eb"
    showChordSymbols: bool = True
    showLyrics: bool = True
    showMeasureNumbers: bool = True
    showTitleHeader: bool = True
    showProgressBar: bool = True
    countInMeasures: int = Field(default=1, ge=0, le=2)
    includeMetronomeInExport: bool = False
    includeScoreSynthInExport: bool = True
    scoreSynthVolume: float = Field(default=0.75, ge=0.0, le=2.0)
    metronomeVolume: float = Field(default=0.6, ge=0.0, le=2.0)
    jianpuMode: Literal["movable", "fixed"] = "movable"

    # Authorship & Anti-Piracy Distribution Watermark
    watermarkEnabled: bool = False
    watermarkText: str = ""
    watermarkSubtext: str = ""
    watermarkPosition: Literal["bottom-right", "bottom-left", "top-right", "top-left", "center"] = "bottom-right"
    watermarkStyle: Literal["subtle", "badge", "seal"] = "badge"
    watermarkOpacity: float = Field(default=0.48, ge=0.05, le=1.0)
    watermarkScale: float = Field(default=1.0, ge=0.5, le=2.5)
    watermarkTiled: bool = False
    watermarkColor: str = ""
    watermarkImage: Optional[str] = None

    @field_validator("layoutMode", mode="before")
    @classmethod
    def _migrate_layout_mode(cls, v: object) -> str:
        if v == "horizontal-scroll":
            return "vertical-scroll"
        return str(v) if v in ("page-flip", "vertical-scroll") else "page-flip"


class ProjectData(BaseModel):
    id: str
    name: str
    createdAt: str
    updatedAt: str
    score: ScoreDocument
    audioTracks: list[AudioTrack] = Field(default_factory=list)
    referenceImages: list[str] = Field(default_factory=list)
    videoConfig: VideoConfig = Field(default_factory=VideoConfig)
    scoreSynthMuted: bool = False
    scoreSynthVolume: float = Field(default=0.75, ge=0.0, le=2.0)
    metronomeEnabled: bool = False
    metronomeVolume: float = Field(default=0.6, ge=0.0, le=2.0)


class ProjectSummary(BaseModel):
    id: str
    name: str
    title: str
    measureCount: int
    audioTrackCount: int
    createdAt: str
    updatedAt: str


class CreateProjectRequest(BaseModel):
    name: str = "新项目"
    template: Literal["demo-jasmine", "demo-ode", "demo-flute", "blank-treble", "blank-piano"] = "demo-jasmine"


class OmrResult(BaseModel):
    score: ScoreDocument
    engine: str
    confidence: float
    warnings: list[str] = Field(default_factory=list)
    previewImages: list[str] = Field(default_factory=list)
    detectedStaffCount: int = 0
    detectedNoteCount: int = 0
