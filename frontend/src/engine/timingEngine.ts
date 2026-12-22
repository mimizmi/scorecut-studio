import type { AudioTrack, Measure, ProjectData, ScoreDocument, TimeSignature } from "../types/project";
import { measureCapacityBeats, measureEffectiveQuarterBeats } from "./musicTheory";

export interface VoltaSpan {
  numbers: string;
  nums: number[];
  startIdx: number;
  endIdx: number;
  openRight: boolean;
}

export interface MeasureTiming {
  stepIndex: number;
  measureIndex: number;
  measureNumber: number;
  passNumber: number;
  totalPasses: number;
  startSec: number; // includes count-in shift
  endSec: number;
  musicalStartSec: number; // relative to step 0 = 0 (or syncStartSec)
  musicalEndSec: number;
  durationSec: number;
  timeSignature: TimeSignature;
  tempo: number;
  totalQuarterBeats: number;
  hasSyncAnchor: boolean;
  jumpLabel?: string | null; // cue shown on arrival (e.g. "第 2 遍 · 自第 5 小节反复")
  jumpFromEnd?: string | null; // cue shown right before leaving (e.g. "↻ 反复至第 5 小节")
}

export interface TimelineMap {
  measureTimings: MeasureTiming[]; // expanded playback sequence in chronological order!
  firstStepByMeasure: number[]; // measureIndex -> earliest stepIndex playing that measure
  countInSec: number;
  countInMeasures: number;
  countInBeatsPerMeasure: number;
  scoreEndSec: number;
  totalDurationSec: number;
  hasRepeats: boolean;
  voltaSpans: VoltaSpan[];
}

export interface PlayheadLocation {
  phase: "count-in" | "playing" | "ended";
  timeSec: number;
  countInBeatIndex: number;
  countInMeasureIndex: number;
  countInTotalBeats: number;
  stepIndex: number; // index into timeline.measureTimings
  measureIndex: number; // index into score.measures
  passNumber: number;
  totalPasses: number;
  jumpLabel: string | null;
  jumpFromEnd: string | null;
  quarterBeatInMeasure: number;
  beatNumberInMeasure: number;
  progressInMeasure: number;
}

export function hasRepeatStart(m: Measure): boolean {
  return Boolean(m.repeatStart || m.barline === "repeat-start");
}

export function hasRepeatEnd(m: Measure): boolean {
  return Boolean(m.repeatEnd || m.barline === "repeat-end");
}

export function parseEndingNumbers(raw: string | undefined | null): number[] {
  if (!raw) return [1];
  const s = raw.replace(/[.\s。，、]+/g, ",").replace(/[–—]/g, "-");
  const out = new Set<number>();
  for (const part of s.split(",")) {
    const p = part.trim();
    if (!p) continue;
    if (p.includes("-")) {
      const [aStr, bStr] = p.split("-", 2);
      const a = Number(aStr);
      const b = Number(bStr);
      if (Number.isInteger(a) && Number.isInteger(b) && a >= 1 && b >= a && b <= 16) {
        for (let k = a; k <= b; k++) out.add(k);
      }
    } else {
      const n = Number(p);
      if (Number.isInteger(n) && n >= 1 && n <= 16) out.add(n);
    }
  }
  return out.size > 0 ? Array.from(out).sort((a, b) => a - b) : [1];
}

/**
 * Resolve continuous volta brackets (1st / 2nd / 3rd endings) across multiple measures
 * and across system/page breaks — even if an imported/edited ending is missing an explicit "end".
 */
export function resolveVoltaSpans(measures: Measure[]): VoltaSpan[] {
  const spans: VoltaSpan[] = [];
  const n = measures.length;
  let i = 0;

  while (i < n) {
    const endInfo = measures[i].ending;
    if (!endInfo) {
      i++;
      continue;
    }

    const numbers = (endInfo.numbers || "1").trim() || "1";
    const startIdx = i;
    let endIdx = i;
    let openRight = Boolean(endInfo.openRight);

    if (endInfo.position === "single") {
      spans.push({ numbers, nums: parseEndingNumbers(numbers), startIdx, endIdx, openRight });
      i++;
      continue;
    }

    let j = i + 1;
    let closedExplicitly = false;
    while (j < n) {
      const mNext = measures[j];
      const nextEnd = mNext.ending;
      if (nextEnd) {
        const sameLabel = (nextEnd.numbers || "1").trim() === numbers;
        if (sameLabel && nextEnd.position === "middle") {
          endIdx = j;
          j++;
          continue;
        }
        if (sameLabel && nextEnd.position === "end") {
          endIdx = j;
          if (nextEnd.openRight) openRight = true;
          closedExplicitly = true;
          j++;
          break;
        }
        // Encountered a new ending (e.g. "2." start) -> close previous cleanly
        break;
      }
      // Unlabeled measure after a "start" without explicit "end": stop if previous measure had repeatEnd
      if (hasRepeatEnd(measures[j - 1])) {
        break;
      }
      // Auto-close gracefully after at most 8 measures if user never closed a "start"
      if (j - startIdx >= 8) break;
      break;
    }

    if (!closedExplicitly && endIdx === startIdx && startIdx > 0 && hasRepeatEnd(measures[startIdx])) {
      openRight = false;
    }
    spans.push({ numbers, nums: parseEndingNumbers(numbers), startIdx, endIdx, openRight });
    i = Math.max(i + 1, endIdx + 1);
  }

  return spans;
}

interface RawStep {
  measureIndex: number;
  passNumber: number;
  jumpLabel: string | null;
  jumpFromEnd: string | null;
}

/**
 * Expand canonical measure list into the ACTUAL chronological playback sequence
 * honoring ||: / :|| repeats, repeatTimes, multi-measure 1st/2nd/3rd volta endings,
 * Segno / Coda / D.S. / D.C. / To Coda / Fine jumps!
 * Matches backend/app/audio/synth_export.py expand_playback_sequence identically!
 */
export function expandPlaybackSequence(score: ScoreDocument): {
  steps: RawStep[];
  voltaSpans: VoltaSpan[];
  hasRepeats: boolean;
} {
  const measures = score.measures;
  const n = measures.length;
  if (n === 0) return { steps: [], voltaSpans: [], hasRepeats: false };

  const voltaSpans = resolveVoltaSpans(measures);
  const spanByStart = new Map<number, VoltaSpan>();
  for (const sp of voltaSpans) spanByStart.set(sp.startIdx, sp);

  const segnoIdx = measures.findIndex((m) => m.segno);
  const codaIdx = measures.findIndex((m) => m.coda);

  const steps: RawStep[] = [];
  const maxSteps = Math.max(64, n * 6);

  let idx = 0;
  let sectionStart = 0;
  let activePass = 1;
  const repeatPassDone = new Map<number, number>(); // repeatEndIdx -> completed passes so far
  let dsDcTaken = false;
  let dsDcMode: "none" | "fine" | "coda" = "none";
  let pendingJumpLabel: string | null = null;
  let jumpedIntoRepeatStart = false;

  while (idx >= 0 && idx < n && steps.length < maxSteps) {
    const m = measures[idx];

    // Update sectionStart when entering a ||: measure normally (not immediately after jumping back to it)
    if (hasRepeatStart(m) && !jumpedIntoRepeatStart) {
      sectionStart = idx;
      if (!dsDcTaken) {
        activePass = 1;
      }
    }
    jumpedIntoRepeatStart = false;

    // Volta ending check (1st / 2nd / 3rd endings)
    const span = spanByStart.get(idx);
    if (span) {
      const targetPass = dsDcTaken ? Math.max(...span.nums) : activePass;
      if (dsDcTaken) {
        // After D.C./D.S., skip straight to the final ending if there's another ending ahead
        const maxInGroup = span.nums[span.nums.length - 1];
        const nextEnding = spanByStart.get(span.endIdx + 1);
        if (nextEnding && Math.max(...nextEnding.nums) > maxInGroup) {
          if (steps.length > 0) {
            steps[steps.length - 1].jumpFromEnd = `→ 跳过 ${span.numbers} 房子`;
          }
          pendingJumpLabel = `直入 ${nextEnding.numbers} 房子`;
          idx = span.endIdx + 1;
          continue;
        }
      } else if (!span.nums.includes(targetPass)) {
        if (steps.length > 0) {
          steps[steps.length - 1].jumpFromEnd = `→ 跳过 ${span.numbers} 房子`;
        }
        const nextAfter = span.endIdx + 1;
        if (nextAfter < n && spanByStart.has(nextAfter)) {
          pendingJumpLabel = `进入 ${spanByStart.get(nextAfter)!.numbers} 房子`;
        } else {
          pendingJumpLabel = `跳过 ${span.numbers} 房子`;
        }
        idx = nextAfter;
        continue;
      }
    }

    const step: RawStep = {
      measureIndex: idx,
      passNumber: activePass,
      jumpLabel: pendingJumpLabel,
      jumpFromEnd: null,
    };
    pendingJumpLabel = null;
    steps.push(step);

    // D.C. / D.S. / Fine / To Coda navigation checks
    const nav = m.navJump;
    if (dsDcTaken) {
      if (dsDcMode === "fine" && nav === "Fine") {
        step.jumpFromEnd = "Fine 结束";
        break;
      }
      if (dsDcMode === "coda" && nav === "To Coda" && codaIdx >= 0 && codaIdx !== idx) {
        step.jumpFromEnd = `→ 跳至 𝄌 (第 ${codaIdx + 1} 小节)`;
        pendingJumpLabel = "𝄌 尾声 Coda";
        dsDcMode = "none";
        idx = codaIdx;
        continue;
      }
    } else if (nav && (nav.startsWith("D.C.") || nav.startsWith("D.S."))) {
      const target = nav.startsWith("D.S.") ? (segnoIdx >= 0 ? segnoIdx : 0) : 0;
      dsDcTaken = true;
      dsDcMode = nav.includes("al Fine") ? "fine" : nav.includes("al Coda") ? "coda" : "none";
      const label = nav.startsWith("D.S.") ? "𝄋 记号处" : "开头";
      step.jumpFromEnd = `↺ ${nav}`;
      pendingJumpLabel = `自${label}反复`;
      idx = target;
      activePass = 1;
      jumpedIntoRepeatStart = true;
      continue;
    }

    // Repeat-end (:||) check
    if (hasRepeatEnd(m) && !dsDcTaken) {
      const doneCount = (repeatPassDone.get(idx) ?? 0) + 1;
      const times = Math.max(2, Math.min(8, m.repeatTimes ?? 2));
      if (doneCount < times) {
        repeatPassDone.set(idx, doneCount);
        const jumpTarget = Math.max(0, Math.min(idx, sectionStart));
        activePass = doneCount + 1;
        step.jumpFromEnd = `↻ 反复至第 ${jumpTarget + 1} 小节 (第 ${activePass} 遍)`;
        pendingJumpLabel = `第 ${activePass}/${times} 遍`;
        idx = jumpTarget;
        jumpedIntoRepeatStart = true;
        continue;
      } else {
        // Finished all passes of this repeat section
        repeatPassDone.delete(idx);
        activePass = 1;
        sectionStart = idx + 1;
      }
    }

    idx++;
  }

  // Compute totalPasses per measureIndex for UI badges
  const hasRepeats = steps.length !== n || steps.some((s, i) => s.measureIndex !== i);
  return { steps, voltaSpans, hasRepeats };
}

/**
 * Matches backend/app/audio/synth_export.py compute_measure_timings identically!
 */
export function buildTimelineMap(
  score: ScoreDocument,
  countInMeasures: number,
  audioTracks: AudioTrack[] = []
): TimelineMap {
  const n = score.measures.length;
  if (n === 0) {
    return {
      measureTimings: [],
      firstStepByMeasure: [],
      countInSec: 0,
      countInMeasures: 0,
      countInBeatsPerMeasure: 4,
      scoreEndSec: 0,
      totalDurationSec: 4,
      hasRepeats: false,
      voltaSpans: [],
    };
  }

  // Precompute effective tempo, time signature & true rhythmic quarter-beat duration per measure
  let curTempo = score.defaultTempo;
  let curTs = score.defaultTimeSignature;
  const canonTs: TimeSignature[] = [];
  const canonTempo: number[] = [];
  const canonBeats: number[] = [];
  const canonNomDur: number[] = [];
  for (const m of score.measures) {
    if (m.tempo !== null && m.tempo !== undefined) curTempo = m.tempo;
    if (m.timeSignature) curTs = m.timeSignature;
    canonTs.push(curTs);
    canonTempo.push(curTempo);
    const mBeats = measureEffectiveQuarterBeats(m, curTs);
    canonBeats.push(mBeats);
    canonNomDur.push(mBeats * (60 / curTempo));
  }

  const { steps, voltaSpans, hasRepeats } = expandPlaybackSequence(score);
  const sCount = steps.length;
  const ciCount = Math.max(0, Math.floor(countInMeasures));
  const firstMIdx = steps[0]?.measureIndex ?? 0;
  const firstFullMeasureDur =
    measureCapacityBeats(canonTs[firstMIdx] ?? score.defaultTimeSignature) *
    (60 / Math.max(20, canonTempo[firstMIdx] ?? score.defaultTempo));
  const countInSec = ciCount * firstFullMeasureDur;

  // Count how many times each measure is played
  const passTotals = new Map<number, number>();
  for (const st of steps) {
    passTotals.set(st.measureIndex, (passTotals.get(st.measureIndex) ?? 0) + 1);
  }

  // Build step durations respecting per-step stepSyncStartSecs (supports repeats!) or legacy measure.syncStartSec
  const stepSyncMap = score.stepSyncStartSecs ?? {};
  const seenAnchorMeasure = new Set<number>();
  const anchors: Array<{ stepIdx: number; sec: number }> = [];
  const stepNomDurs: number[] = [];
  let prevAnchorSec = -1;

  for (let sIdx = 0; sIdx < sCount; sIdx++) {
    const mIdx = steps[sIdx].measureIndex;
    stepNomDurs.push(canonNomDur[mIdx]);
    const m = score.measures[mIdx];

    const stepAnchor = stepSyncMap[String(sIdx)];
    if (stepAnchor !== undefined && stepAnchor !== null && Number.isFinite(stepAnchor)) {
      const safeSec = Math.max(prevAnchorSec + 0.05, Math.max(0, Number(stepAnchor)));
      anchors.push({ stepIdx: sIdx, sec: safeSec });
      prevAnchorSec = safeSec;
      seenAnchorMeasure.add(mIdx);
    } else if (
      !seenAnchorMeasure.has(mIdx) &&
      m.syncStartSec !== null &&
      m.syncStartSec !== undefined &&
      Number.isFinite(m.syncStartSec)
    ) {
      seenAnchorMeasure.add(mIdx);
      const safeSec = Math.max(prevAnchorSec + 0.05, Math.max(0, m.syncStartSec));
      anchors.push({ stepIdx: sIdx, sec: safeSec });
      prevAnchorSec = safeSec;
    }
  }

  const starts = new Array<number>(sCount + 1).fill(0);
  if (anchors.length === 0) {
    let t = 0;
    for (let i = 0; i < sCount; i++) {
      starts[i] = t;
      t += stepNomDurs[i];
    }
    starts[sCount] = t;
  } else {
    // Infer initial/trailing local tempo scale from nearest anchored interval so un-anchored tail doesn't snap to old BPM
    let leadScale = 1.0;
    let tailScale = 1.0;
    if (anchors.length >= 2) {
      const a0 = anchors[0];
      const a1 = anchors[1];
      let leadNom = 0;
      for (let k = a0.stepIdx; k < a1.stepIdx; k++) leadNom += stepNomDurs[k];
      if (leadNom > 0.01) leadScale = Math.max(0.25, Math.min(4.0, (a1.sec - a0.sec) / leadNom));

      const al0 = anchors[anchors.length - 2];
      const al1 = anchors[anchors.length - 1];
      let tailNom = 0;
      for (let k = al0.stepIdx; k < al1.stepIdx; k++) tailNom += stepNomDurs[k];
      if (tailNom > 0.01) tailScale = Math.max(0.25, Math.min(4.0, (al1.sec - al0.sec) / tailNom));
    }

    const first = anchors[0];
    starts[first.stepIdx] = first.sec;
    for (let i = first.stepIdx - 1; i >= 0; i--) {
      starts[i] = Math.max(0, starts[i + 1] - stepNomDurs[i] * leadScale);
    }
    for (let a = 0; a < anchors.length - 1; a++) {
      const i0 = anchors[a].stepIdx;
      const t0 = anchors[a].sec;
      const i1 = anchors[a + 1].stepIdx;
      const t1 = anchors[a + 1].sec;
      const span = Math.max(0.05, t1 - t0);
      let nomSum = 0;
      for (let k = i0; k < i1; k++) nomSum += stepNomDurs[k];
      if (nomSum <= 0) nomSum = 1;
      let cur = t0;
      for (let k = i0; k < i1; k++) {
        starts[k] = cur;
        cur += span * (stepNomDurs[k] / nomSum);
      }
      starts[i1] = t1;
    }
    const last = anchors[anchors.length - 1];
    starts[last.stepIdx] = last.sec;
    for (let i = last.stepIdx; i < sCount; i++) {
      starts[i + 1] = starts[i] + stepNomDurs[i] * tailScale;
    }
  }

  const firstStepByMeasure = new Array<number>(n).fill(-1);
  const measureTimings: MeasureTiming[] = [];
  for (let sIdx = 0; sIdx < sCount; sIdx++) {
    const st = steps[sIdx];
    const mIdx = st.measureIndex;
    if (firstStepByMeasure[mIdx] < 0) firstStepByMeasure[mIdx] = sIdx;
    const ms = starts[sIdx];
    const me = Math.max(ms + 0.05, starts[sIdx + 1]);
    const s = ms + countInSec;
    const e = me + countInSec;
    const m = score.measures[mIdx];
    const effQBeats = canonBeats[mIdx];
    const durSec = e - s;
    const hasStepAnchor =
      stepSyncMap[String(sIdx)] !== undefined && stepSyncMap[String(sIdx)] !== null;
    const hasLegacyAnchor =
      st.passNumber === 1 && m.syncStartSec !== null && m.syncStartSec !== undefined;
    measureTimings.push({
      stepIndex: sIdx,
      measureIndex: mIdx,
      measureNumber: m.number,
      passNumber: st.passNumber,
      totalPasses: passTotals.get(mIdx) ?? 1,
      startSec: s,
      endSec: e,
      musicalStartSec: ms,
      musicalEndSec: me,
      durationSec: durSec,
      timeSignature: canonTs[mIdx],
      tempo: Math.round((effQBeats * 60) / Math.max(0.05, durSec) * 10) / 10,
      totalQuarterBeats: effQBeats,
      hasSyncAnchor: hasStepAnchor || hasLegacyAnchor,
      jumpLabel: st.jumpLabel,
      jumpFromEnd: st.jumpFromEnd,
    });
  }

  const scoreEndSec = measureTimings[sCount - 1]?.endSec ?? 0;
  let audioMaxEnd = 0;
  for (const tr of audioTracks) {
    if (tr.muted) continue;
    const clipLen =
      tr.trimEndSec > tr.trimStartSec
        ? tr.trimEndSec - tr.trimStartSec
        : Math.max(0, tr.duration - tr.trimStartSec);
    const end = countInSec + tr.offsetSec + clipLen;
    if (end > audioMaxEnd) audioMaxEnd = end;
  }

  const totalDurationSec = Math.max(scoreEndSec, audioMaxEnd, 2.0);
  return {
    measureTimings,
    firstStepByMeasure,
    countInSec,
    countInMeasures: ciCount,
    countInBeatsPerMeasure: canonTs[steps[0]?.measureIndex ?? 0]?.beats ?? 4,
    scoreEndSec,
    totalDurationSec,
    hasRepeats,
    voltaSpans,
  };
}

export function buildProjectTimeline(project: ProjectData): TimelineMap {
  return buildTimelineMap(project.score, project.videoConfig.countInMeasures, project.audioTracks);
}

export function locatePlayhead(timeline: TimelineMap, timeSec: number): PlayheadLocation {
  const t = Math.max(0, timeSec);
  if (timeline.measureTimings.length === 0) {
    return {
      phase: "ended",
      timeSec: t,
      countInBeatIndex: 0,
      countInMeasureIndex: 0,
      countInTotalBeats: 4,
      stepIndex: 0,
      measureIndex: 0,
      passNumber: 1,
      totalPasses: 1,
      jumpLabel: null,
      jumpFromEnd: null,
      quarterBeatInMeasure: 0,
      beatNumberInMeasure: 1,
      progressInMeasure: 0,
    };
  }

  if (timeline.countInSec > 0.001 && t < timeline.countInSec) {
    const ciMeasures = Math.max(1, timeline.countInMeasures);
    const beatsPerM = Math.max(1, timeline.countInBeatsPerMeasure);
    const mDur = timeline.countInSec / ciMeasures;
    const mIdx = Math.min(ciMeasures - 1, Math.floor(t / mDur));
    const inM = (t - mIdx * mDur) / mDur;
    const beatIdx = Math.min(beatsPerM - 1, Math.floor(inM * beatsPerM));
    const firstMt = timeline.measureTimings[0];
    return {
      phase: "count-in",
      timeSec: t,
      countInBeatIndex: beatIdx,
      countInMeasureIndex: mIdx,
      countInTotalBeats: beatsPerM,
      stepIndex: 0,
      measureIndex: firstMt.measureIndex,
      passNumber: 1,
      totalPasses: firstMt.totalPasses,
      jumpLabel: null,
      jumpFromEnd: null,
      quarterBeatInMeasure: 0,
      beatNumberInMeasure: beatIdx + 1,
      progressInMeasure: 0,
    };
  }

  const timings = timeline.measureTimings;
  let lo = 0;
  let hi = timings.length - 1;
  let found = timings.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (t < timings[mid].startSec) hi = mid - 1;
    else if (t >= timings[mid].endSec) lo = mid + 1;
    else {
      found = mid;
      break;
    }
  }

  if (t >= timings[timings.length - 1].endSec) {
    const last = timings[timings.length - 1];
    return {
      phase: "ended",
      timeSec: t,
      countInBeatIndex: 0,
      countInMeasureIndex: 0,
      countInTotalBeats: timeline.countInBeatsPerMeasure,
      stepIndex: last.stepIndex,
      measureIndex: last.measureIndex,
      passNumber: last.passNumber,
      totalPasses: last.totalPasses,
      jumpLabel: null,
      jumpFromEnd: null,
      quarterBeatInMeasure: last.totalQuarterBeats,
      beatNumberInMeasure: last.timeSignature.beats,
      progressInMeasure: 1,
    };
  }

  const mt = timings[found];
  const prog = Math.max(0, Math.min(1, (t - mt.startSec) / Math.max(0.01, mt.durationSec)));
  const qBeat = prog * mt.totalQuarterBeats;
  const beatUnitQ = 4 / Math.max(1, mt.timeSignature.beatType);
  const effBeatCount = Math.max(1, Math.round(mt.totalQuarterBeats / beatUnitQ));
  const beatNum = Math.min(effBeatCount, Math.floor(qBeat / beatUnitQ) + 1);

  return {
    phase: "playing",
    timeSec: t,
    countInBeatIndex: 0,
    countInMeasureIndex: 0,
    countInTotalBeats: timeline.countInBeatsPerMeasure,
    stepIndex: mt.stepIndex,
    measureIndex: mt.measureIndex,
    passNumber: mt.passNumber,
    totalPasses: mt.totalPasses,
    jumpLabel: mt.jumpLabel ?? null,
    jumpFromEnd: mt.jumpFromEnd ?? null,
    quarterBeatInMeasure: qBeat,
    beatNumberInMeasure: beatNum,
    progressInMeasure: prog,
  };
}

export function formatTimecode(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const secs = Math.floor(s % 60);
  const cs = Math.floor((s - Math.floor(s)) * 100);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

/**
 * Resolve half-time / double-time BPM detection ambiguity against reference score tempo.
 * E.g. if score is 68 BPM and audio detector picked eighth-note pulse 136 BPM, returns { bpm: 68, beatRatio: 2 }.
 */
export function resolveBestAudioBpm(
  rawBpm: number,
  referenceTempo: number
): { bpm: number; beatRatio: number } {
  if (!Number.isFinite(rawBpm) || rawBpm <= 0) {
    return { bpm: Math.max(30, referenceTempo || 100), beatRatio: 1 };
  }
  const ref = Math.max(30, Math.min(240, referenceTempo || 100));
  const candidates = [
    { bpm: rawBpm * 0.5, beatRatio: 2 },
    { bpm: rawBpm, beatRatio: 1 },
    { bpm: rawBpm * 2.0, beatRatio: 0.5 },
  ].filter((c) => c.bpm >= 32 && c.bpm <= 240);

  if (candidates.length === 0) return { bpm: Math.round(rawBpm * 10) / 10, beatRatio: 1 };

  let best = candidates.find((c) => c.beatRatio === 1) ?? candidates[0];
  let bestDist = Math.abs(Math.log2(best.bpm / ref));
  for (const c of candidates) {
    // Small penalty on octave shift so we only halve/double when clearly closer to score tempo
    const dist = Math.abs(Math.log2(c.bpm / ref)) + (c.beatRatio === 1 ? 0 : 0.14);
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  return { bpm: Math.round(best.bpm * 10) / 10, beatRatio: best.beatRatio };
}

export interface AudioSyncDiagnosis {
  track: AudioTrack;
  scoreTempo: number;
  rawTrackBpm: number;
  resolvedBpm: number;
  beatRatio: number;
  firstOnsetSec: number;
  musicalFirstEntrySec: number;
  anchorCount: number;
  totalSteps: number;
  bpmDiffPct: number;
  scoreSpanSec: number;
  trackSpanSec: number;
  needsSync: boolean;
  reason: string;
}

export function diagnoseAudioScoreSync(
  project: ProjectData,
  timeline: TimelineMap,
  preferredTrackId?: string | null
): AudioSyncDiagnosis | null {
  const activeTracks = project.audioTracks.filter((t) => !t.muted);
  if (activeTracks.length === 0) return null;
  const track =
    activeTracks.find((t) => t.id === preferredTrackId) ??
    activeTracks.find((t) => t.analysis && t.analysis.bpm > 0) ??
    activeTracks[0];
  if (!track || !track.analysis) return null;

  const analysis = track.analysis;
  const scoreTempo = project.score.defaultTempo;
  const resolved = resolveBestAudioBpm(analysis.bpm, scoreTempo);
  const firstOnsetSec = analysis.firstOnsetSec ?? analysis.downbeats[0] ?? analysis.beats[0] ?? 0;
  const musicalFirstEntrySec = Math.max(
    0,
    Number((track.offsetSec + Math.max(0, firstOnsetSec - track.trimStartSec)).toFixed(3))
  );

  const stepMap = project.score.stepSyncStartSecs ?? {};
  const stepAnchorCount = Object.keys(stepMap).filter((k) => stepMap[k] !== undefined && stepMap[k] !== null).length;
  const legacyAnchorCount = project.score.measures.filter(
    (m) => m.syncStartSec !== null && m.syncStartSec !== undefined
  ).length;
  const anchorCount = Math.max(stepAnchorCount, legacyAnchorCount);
  const totalSteps = timeline.measureTimings.length;

  const firstStepMusicalStart = timeline.measureTimings[0]?.musicalStartSec ?? 0;
  const lastStepMusicalEnd =
    timeline.measureTimings[totalSteps - 1]?.musicalEndSec ?? Math.max(0, timeline.scoreEndSec - timeline.countInSec);
  const scoreSpanSec = Math.max(0.1, lastStepMusicalEnd - firstStepMusicalStart);

  const trimStart = Math.max(0, track.trimStartSec);
  const trimEnd = track.trimEndSec > trimStart ? Math.min(track.duration, track.trimEndSec) : track.duration;
  const trackSpanSec = Math.max(0.1, trimEnd - Math.max(trimStart, firstOnsetSec));

  const bpmDiffPct = Math.round((Math.abs(scoreTempo - resolved.bpm) / Math.max(20, resolved.bpm)) * 100);
  const startGapSec = Math.abs(firstStepMusicalStart - musicalFirstEntrySec);
  const spanRatioDiff = Math.abs(scoreSpanSec - trackSpanSec) / Math.max(4, trackSpanSec);

  let needsSync = false;
  let reason = `音画节奏已匹配（♩=${Math.round(scoreTempo * 10) / 10}）`;

  if (anchorCount >= Math.min(2, totalSteps)) {
    needsSync = false;
    reason = `已锁定 ${anchorCount}/${totalSteps} 个小节拍点锚点`;
  } else if (bpmDiffPct >= 4) {
    needsSync = true;
    reason = `曲谱速度 ♩=${scoreTempo} 与音轨实测 ♩=${resolved.bpm} 偏差 ${bpmDiffPct}%`;
  } else if (startGapSec >= 0.38) {
    needsSync = true;
    reason = `音轨起音点 (${musicalFirstEntrySec.toFixed(2)}s) 与第 1 小节起点 (${firstStepMusicalStart.toFixed(2)}s) 未对齐`;
  } else if (spanRatioDiff >= 0.14 && totalSteps >= 4) {
    needsSync = true;
    reason = `曲谱演奏时长 (${scoreSpanSec.toFixed(1)}s) 与音轨有效时长 (${trackSpanSec.toFixed(1)}s) 存在偏差`;
  }

  return {
    track,
    scoreTempo,
    rawTrackBpm: analysis.bpm,
    resolvedBpm: resolved.bpm,
    beatRatio: resolved.beatRatio,
    firstOnsetSec,
    musicalFirstEntrySec,
    anchorCount,
    totalSteps,
    bpmDiffPct,
    scoreSpanSec,
    trackSpanSec,
    needsSync,
    reason,
  };
}
