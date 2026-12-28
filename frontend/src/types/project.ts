export type StepName = "C" | "D" | "E" | "F" | "G" | "A" | "B";
export type DurationName = "whole" | "half" | "quarter" | "eighth" | "16th" | "32nd";
export type ClefType = "treble" | "bass" | "alto" | "grand";
export type InstrumentType = "piano" | "violin" | "flute" | "guitar" | "cello" | "voice" | "synth";
export type BarlineType = "normal" | "double" | "final" | "repeat-start" | "repeat-end";
export type ArticulationType = "staccato" | "accent" | "tenuto" | "fermata" | "trill" | "mordent" | "breath";
export type VoltaPosition = "single" | "start" | "middle" | "end";
export type NavJumpType =
  | "D.C."
  | "D.C. al Fine"
  | "D.C. al Coda"
  | "D.S."
  | "D.S. al Fine"
  | "D.S. al Coda"
  | "To Coda"
  | "Fine";

export interface VoltaEnding {
  numbers: string; // e.g. "1", "2", "1,2", "3"
  position: VoltaPosition;
  openRight?: boolean;
}

export interface Pitch {
  step: StepName;
  octave: number;
  alter: number; // -2..2
  tiedToNext?: boolean;
  fingering?: string | null;
}

export interface TupletInfo {
  actual: number;
  normal: number;
}

export interface ScoreEvent {
  id: string;
  type: "note" | "rest";
  pitches: Pitch[];
  duration: DurationName;
  dots: number;
  tuplet?: TupletInfo | null;
  chordSymbol?: string | null;
  lyric?: string | null;
  dynamic?: string | null;
  articulation?: ArticulationType | null;
  slur?: "start" | "end" | null;
  introParenStart?: boolean;
  introParenEnd?: boolean;
  graceNotes?: Pitch[];
  annotation?: string | null;
}

export interface TimeSignature {
  beats: number;
  beatType: number;
}

export interface StaffData {
  events: ScoreEvent[];
}

export interface Measure {
  id: string;
  number: number;
  timeSignature?: TimeSignature | null;
  keySignature?: number | null;
  tempo?: number | null;
  rehearsalMark?: string | null;
  barline: BarlineType;
  repeatStart?: boolean;
  repeatEnd?: boolean;
  repeatTimes?: number;
  ending?: VoltaEnding | null;
  introParenStart?: boolean;
  introParenEnd?: boolean;
  segno?: boolean;
  coda?: boolean;
  navJump?: NavJumpType | null;
  syncStartSec?: number | null;
  staves: Record<string, StaffData>;
}

export interface Part {
  id: string;
  name: string;
  instrument: InstrumentType;
  clef: ClefType;
  volume: number;
  muted: boolean;
}

export interface ScoreDocument {
  title: string;
  subtitle: string;
  composer: string;
  defaultTempo: number;
  defaultTimeSignature: TimeSignature;
  defaultKeySignature: number;
  parts: Part[];
  measures: Measure[];
  stepSyncStartSecs?: Record<string, number>;
}

export interface AudioAnalysis {
  bpm: number;
  beats: number[];
  downbeats: number[];
  onsets: number[];
  peaks: number[];
  detectedKey: string;
  detectedKeyFifths: number;
  duration: number;
  firstOnsetSec?: number;
}

export interface AudioTrack {
  id: string;
  name: string;
  filename: string;
  url: string;
  duration: number;
  offsetSec: number;
  trimStartSec: number;
  trimEndSec: number;
  volume: number;
  pan: number;
  muted: boolean;
  solo: boolean;
  color: string;
  analysis?: AudioAnalysis | null;
}

export type ViewMode = "staff" | "staff-jianpu" | "jianpu";
export type LayoutMode = "page-flip" | "vertical-scroll";
export type VideoResolution = "1920x1080" | "1280x720" | "1080x1920" | "2560x1440";
export type VideoTheme = "concert-ivory" | "pure-white" | "stage-dark" | "midnight-blue";
export type HighlightStyle = "cursor-and-note" | "note-glow" | "cursor-bar";
export type WatermarkPosition = "bottom-right" | "bottom-left" | "top-right" | "top-left" | "center";
export type WatermarkStyle = "subtle" | "badge" | "seal";

export interface VideoConfig {
  viewMode: ViewMode;
  layoutMode: LayoutMode;
  resolution: VideoResolution;
  fps: 24 | 30 | 60;
  theme: VideoTheme;
  measuresPerSystem: number;
  systemsPerPage: number;
  notationScale?: number;
  highlightStyle: HighlightStyle;
  highlightColor: string;
  showChordSymbols: boolean;
  showLyrics: boolean;
  showMeasureNumbers: boolean;
  showTitleHeader: boolean;
  showProgressBar: boolean;
  countInMeasures: number;
  includeMetronomeInExport: boolean;
  includeScoreSynthInExport: boolean;
  scoreSynthVolume: number;
  metronomeVolume: number;
  jianpuMode: "movable" | "fixed";

  // Authorship & Anti-Piracy Distribution Watermark
  watermarkEnabled?: boolean;
  watermarkText?: string;
  watermarkSubtext?: string;
  watermarkPosition?: WatermarkPosition;
  watermarkStyle?: WatermarkStyle;
  watermarkOpacity?: number;
  watermarkScale?: number;
  watermarkTiled?: boolean;
  watermarkColor?: string;
  watermarkImage?: string | null;
}

export interface ProjectData {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  score: ScoreDocument;
  audioTracks: AudioTrack[];
  referenceImages?: string[];
  videoConfig: VideoConfig;
  scoreSynthMuted: boolean;
  scoreSynthVolume: number;
  metronomeEnabled: boolean;
  metronomeVolume: number;
}

export interface ProjectSummary {
  id: string;
  name: string;
  title: string;
  measureCount: number;
  audioTrackCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface OmrResult {
  score: ScoreDocument;
  engine: string;
  confidence: number;
  warnings: string[];
  previewImages: string[];
  detectedStaffCount: number;
  detectedNoteCount: number;
}

export interface SelectionState {
  measureIndex: number;
  endMeasureIndex?: number | null;
  partId: string;
  staffIndex: number;
  eventId: string | null;
  trackId: string | null;
}

export interface PendingVoltaState {
  numbers: string;
  startIdx: number;
  openRight: boolean;
  autoRepeatEnd: boolean;
}

export interface ExportedVideoItem {
  filename: string;
  sizeBytes: number;
  url: string;
  modifiedAt: number;
}
