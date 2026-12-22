import type {
  DurationName,
  Measure,
  Pitch,
  ScoreDocument,
  ScoreEvent,
  StepName,
  TimeSignature,
} from "../types/project";

export const STEPS: StepName[] = ["C", "D", "E", "F", "G", "A", "B"];
export const STEP_TO_SEMITONE: Record<StepName, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

export const DURATION_BEATS: Record<DurationName, number> = {
  whole: 4,
  half: 2,
  quarter: 1,
  eighth: 0.5,
  "16th": 0.25,
  "32nd": 0.125,
};

export const KEY_LABELS: Record<number, { major: string; jianpu: string; sharpFlats: string }> = {
  "-7": { major: "Cb 大调", jianpu: "1=bC", sharpFlats: "7降" },
  "-6": { major: "Gb 大调", jianpu: "1=bG", sharpFlats: "6降" },
  "-5": { major: "Db 大调", jianpu: "1=bD", sharpFlats: "5降" },
  "-4": { major: "Ab 大调", jianpu: "1=bA", sharpFlats: "4降" },
  "-3": { major: "Eb 大调", jianpu: "1=bE", sharpFlats: "3降" },
  "-2": { major: "Bb 大调", jianpu: "1=bB", sharpFlats: "2降" },
  "-1": { major: "F 大调", jianpu: "1=F", sharpFlats: "1降" },
  "0": { major: "C 大调", jianpu: "1=C", sharpFlats: "无升降" },
  "1": { major: "G 大调", jianpu: "1=G", sharpFlats: "1升" },
  "2": { major: "D 大调", jianpu: "1=D", sharpFlats: "2升" },
  "3": { major: "A 大调", jianpu: "1=A", sharpFlats: "3升" },
  "4": { major: "E 大调", jianpu: "1=E", sharpFlats: "4升" },
  "5": { major: "B 大调", jianpu: "1=B", sharpFlats: "5升" },
  "6": { major: "F# 大调", jianpu: "1=#F", sharpFlats: "6升" },
  "7": { major: "C# 大调", jianpu: "1=#C", sharpFlats: "7升" },
};

// Tonic pitch class (0..11) for major key by circle of fifths (-7..7)
export const FIFTHS_TO_TONIC_PC: Record<number, number> = {
  "-7": 11,
  "-6": 6,
  "-5": 1,
  "-4": 8,
  "-3": 3,
  "-2": 10,
  "-1": 5,
  "0": 0,
  "1": 7,
  "2": 2,
  "3": 9,
  "4": 4,
  "5": 11,
  "6": 6,
  "7": 1,
};

// Order of sharps and flats in key signatures
export const SHARP_ORDER: StepName[] = ["F", "C", "G", "D", "A", "E", "B"];
export const FLAT_ORDER: StepName[] = ["B", "E", "A", "D", "G", "C", "F"];

export function keyAlterForStep(fifths: number, step: StepName): number {
  if (fifths > 0) {
    return SHARP_ORDER.slice(0, fifths).includes(step) ? 1 : 0;
  }
  if (fifths < 0) {
    return FLAT_ORDER.slice(0, -fifths).includes(step) ? -1 : 0;
  }
  return 0;
}

export function eventBeats(ev: ScoreEvent): number {
  let b = DURATION_BEATS[ev.duration] ?? 1;
  if (ev.dots === 1) b *= 1.5;
  else if (ev.dots === 2) b *= 1.75;
  if (ev.tuplet && ev.tuplet.actual > 0) {
    b *= ev.tuplet.normal / ev.tuplet.actual;
  }
  return b;
}

export function measureCapacityBeats(ts: TimeSignature): number {
  return ts.beats * (4 / ts.beatType);
}

/**
 * Compute per-event quarter-beat durations for a staff inside a measure.
 * A single unadorned whole rest represents a full-measure rest (`measureCapacityBeats(ts)`)
 * in any time signature (e.g. 3.0 beats in 3/4, 2.0 in 2/4, 4.0 in 4/4).
 */
export function staffEventBeatsList(events: ScoreEvent[], ts: TimeSignature): number[] {
  const cap = Math.max(0.25, measureCapacityBeats(ts));
  if (
    events.length === 1 &&
    events[0].type === "rest" &&
    events[0].duration === "whole" &&
    (events[0].dots ?? 0) === 0
  ) {
    return [cap];
  }
  return events.map((e) => Math.max(0.125, eventBeats(e)));
}

/**
 * True rhythmic quarter-beat span of a measure: honors pickup/anacrusis measures (e.g. 1 or 2 beats),
 * full-bar whole rests in non-4/4 meters, and overfull OMR/edited measures without freezing or overlapping.
 */
export function measureEffectiveQuarterBeats(measure: Measure, ts: TimeSignature): number {
  const cap = Math.max(0.25, measureCapacityBeats(ts));
  let maxBeats = 0;
  for (const st of Object.values(measure.staves)) {
    if (!st || !st.events || st.events.length === 0) continue;
    const sum = staffEventBeatsList(st.events, ts).reduce((a, b) => a + b, 0);
    if (sum > maxBeats) maxBeats = sum;
  }
  return maxBeats > 0.01 ? maxBeats : cap;
}

export function pitchToMidi(p: Pitch): number {
  return Math.max(12, Math.min(120, (p.octave + 1) * 12 + STEP_TO_SEMITONE[p.step] + (p.alter || 0)));
}

export function pitchToHz(p: Pitch): number {
  return 440 * Math.pow(2, (pitchToMidi(p) - 69) / 12);
}

export function midiToPitch(midi: number, preferFlat = false): Pitch {
  const clamped = Math.max(24, Math.min(108, Math.round(midi)));
  const octave = Math.floor(clamped / 12) - 1;
  const pc = ((clamped % 12) + 12) % 12;
  const sharpTable: Array<[StepName, number]> = [
    ["C", 0], ["C", 1], ["D", 0], ["D", 1], ["E", 0], ["F", 0],
    ["F", 1], ["G", 0], ["G", 1], ["A", 0], ["A", 1], ["B", 0],
  ];
  const flatTable: Array<[StepName, number]> = [
    ["C", 0], ["D", -1], ["D", 0], ["E", -1], ["E", 0], ["F", 0],
    ["G", -1], ["G", 0], ["A", -1], ["A", 0], ["B", -1], ["B", 0],
  ];
  const [step, alter] = (preferFlat ? flatTable : sharpTable)[pc];
  return { step, octave, alter };
}

export function pitchToDiatonic(p: Pitch): number {
  return p.octave * 7 + STEPS.indexOf(p.step);
}

export function diatonicToPitch(diatonic: number, fifths = 0): Pitch {
  const clamped = Math.max(14, Math.min(55, diatonic));
  const octave = Math.floor(clamped / 7);
  const step = STEPS[((clamped % 7) + 7) % 7];
  const alter = keyAlterForStep(fifths, step);
  return { step, octave, alter };
}

/**
 * Staff position relative to bottom staff line (0 = bottom line, 8 = top line).
 * Treble bottom line = E4 (diatonic 30).
 * Bass bottom line   = G2 (diatonic 18).
 * Alto bottom line   = F3 (diatonic 24).
 */
export function staffStepForPitch(p: Pitch, clef: "treble" | "bass" | "alto"): number {
  const base = clef === "bass" ? 18 : clef === "alto" ? 24 : 30;
  return pitchToDiatonic(p) - base;
}

export function pitchForStaffStep(
  staffStep: number,
  clef: "treble" | "bass" | "alto",
  fifths = 0
): Pitch {
  const base = clef === "bass" ? 18 : clef === "alto" ? 24 : 30;
  return diatonicToPitch(base + staffStep, fifths);
}

export interface JianpuNote {
  digit: string; // "1".."7" or "0"
  accidental: "" | "#" | "b";
  octaveShift: number; // +1 = 1 dot above, -1 = 1 dot below, 0 = middle
}

const MAJOR_SEMITONES_TO_JIANPU: Array<{ digit: string; accidental: "" | "#" | "b" }> = [
  { digit: "1", accidental: "" },
  { digit: "1", accidental: "#" },
  { digit: "2", accidental: "" },
  { digit: "3", accidental: "b" },
  { digit: "3", accidental: "" },
  { digit: "4", accidental: "" },
  { digit: "4", accidental: "#" },
  { digit: "5", accidental: "" },
  { digit: "5", accidental: "#" },
  { digit: "6", accidental: "" },
  { digit: "7", accidental: "b" },
  { digit: "7", accidental: "" },
];

/**
 * Convert a concrete Pitch to Chinese Jianpu (numbered notation).
 * Movable-do uses key signature tonic (1=key); Fixed-do treats C4 as middle 1.
 */
export function pitchToJianpu(
  p: Pitch,
  fifths = 0,
  mode: "movable" | "fixed" = "movable"
): JianpuNote {
  const midi = pitchToMidi(p);
  const tonicPc = mode === "fixed" ? 0 : (FIFTHS_TO_TONIC_PC[fifths] ?? 0);
  // Reference middle tonic around C4..B4 (MIDI 60..71, or G3..F#4 if tonic > 7)
  const baseMidi = 60 + (tonicPc > 7 ? tonicPc - 12 : tonicPc);
  const diff = midi - baseMidi;
  const octaveShift = Math.floor(diff / 12);
  const rel = ((diff % 12) + 12) % 12;
  const mapped = MAJOR_SEMITONES_TO_JIANPU[rel];
  return {
    digit: mapped.digit,
    accidental: mapped.accidental,
    octaveShift: Math.max(-2, Math.min(2, octaveShift)),
  };
}

export function transposePitch(p: Pitch, semitones: number, preferFlat = false): Pitch {
  const next = midiToPitch(pitchToMidi(p) + semitones, preferFlat);
  return {
    ...p,
    step: next.step,
    octave: next.octave,
    alter: next.alter,
  };
}

export function formatPitchLabel(p: Pitch): string {
  const acc = p.alter === 1 ? "#" : p.alter === -1 ? "b" : p.alter === 2 ? "##" : p.alter === -2 ? "bb" : "";
  return `${p.step}${acc}${p.octave}`;
}

export function uid(prefix = "ev"): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export function splitBeatsToRests(beats: number): ScoreEvent[] {
  const units: Array<[number, DurationName, number]> = [
    [4, "whole", 0],
    [3, "half", 1],
    [2, "half", 0],
    [1.5, "quarter", 1],
    [1, "quarter", 0],
    [0.75, "eighth", 1],
    [0.5, "eighth", 0],
    [0.375, "16th", 1],
    [0.25, "16th", 0],
    [0.125, "32nd", 0],
  ];
  const out: ScoreEvent[] = [];
  let rem = Math.round(beats * 8) / 8;
  while (rem >= 0.12) {
    let matched = false;
    for (const [val, dur, dots] of units) {
      if (val <= rem + 0.005) {
        out.push({ id: uid("ev"), type: "rest", pitches: [], duration: dur, dots });
        rem = Math.round((rem - val) * 8) / 8;
        matched = true;
        break;
      }
    }
    if (!matched) break;
  }
  return out;
}

export function getEffectiveMeasureMeta(score: ScoreDocument, measureIndex: number): {
  timeSignature: TimeSignature;
  keySignature: number;
  tempo: number;
} {
  let ts = score.defaultTimeSignature;
  let ks = score.defaultKeySignature;
  let tempo = score.defaultTempo;
  for (let i = 0; i <= measureIndex && i < score.measures.length; i++) {
    const m: Measure = score.measures[i];
    if (m.timeSignature) ts = m.timeSignature;
    if (m.keySignature !== null && m.keySignature !== undefined) ks = m.keySignature;
    if (m.tempo !== null && m.tempo !== undefined) tempo = m.tempo;
  }
  return { timeSignature: ts, keySignature: ks, tempo };
}
