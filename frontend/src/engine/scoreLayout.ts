import type {
  BarlineType,
  DurationName,
  NavJumpType,
  Pitch,
  ScoreDocument,
  ScoreEvent,
  TimeSignature,
  VideoConfig,
} from "../types/project";
import {
  eventBeats,
  keyAlterForStep,
  measureEffectiveQuarterBeats,
  pitchToJianpu,
  staffEventBeatsList,
  staffStepForPitch,
  type JianpuNote,
} from "./musicTheory";
import { hasRepeatEnd, hasRepeatStart, type TimelineMap, type VoltaSpan } from "./timingEngine";

export interface NoteheadLayout {
  pitch: Pitch;
  y: number;
  xOffset: number;
  staffStep: number;
  accidentalToDraw: -2 | -1 | 0 | 1 | 2 | null;
  jianpu: JianpuNote;
}

export interface EventLayout {
  event: ScoreEvent;
  measureIndex: number;
  partId: string;
  staffIndex: number;
  staffKey: string;
  x: number; // slot left x
  width: number; // slot width
  centerX: number; // primary notehead / digit center x
  dashXs: number[]; // beat-aligned X positions for Jianpu prolonging dashes "-" or repeated whole-rest zeros
  beatStart: number; // quarter beats from measure start
  beatDuration: number;
  timeStartSec: number;
  timeEndSec: number;
  noteheads: NoteheadLayout[];
  stemDir: 1 | -1;
  stemX: number;
  stemBaseY: number;
  stemTipY: number;
  beamCount: number; // 0 = none, 1 = 8th, 2 = 16th, 3 = 32nd
  beamGroupId: string | null;
}

export interface BeamGroupLayout {
  id: string;
  staffKey: string;
  measureIndex: number;
  events: EventLayout[];
  stemDir: 1 | -1;
  yStart: number;
  yEnd: number;
}

export interface StaffRowLayout {
  partId: string;
  partName: string;
  staffIndex: number;
  staffKey: string;
  clef: "treble" | "bass" | "alto";
  isGrandTop: boolean;
  isGrandBottom: boolean;
  topY: number; // top staff line y (or visual top in pure Jianpu)
  bottomY: number; // bottom staff line y (or visual bottom in pure Jianpu)
  lineSpacing: number;
  jianpuSize: number; // explicit font px height for Jianpu digits
  jianpuY: number | null; // center Y of Jianpu digits
  chordY: number | null;
  lyricY: number | null;
}

export interface MeasureLayout {
  measureIndex: number;
  measureNumber: number;
  systemIndex: number;
  pageIndex: number;
  x: number;
  width: number;
  contentStartX: number;
  contentEndX: number;
  topY: number;
  bottomY: number;
  showClef: boolean;
  showKeySignature: boolean;
  showTimeSignature: boolean;
  keySignature: number;
  timeSignature: TimeSignature;
  tempo: number;
  showTempo: boolean;
  rehearsalMark: string | null;
  barline: BarlineType;
  repeatStart: boolean;
  repeatEnd: boolean;
  repeatTimes: number;
  introParenStart: boolean;
  introParenEnd: boolean;
  segno: boolean;
  coda: boolean;
  navJump: NavJumpType | null;
  timeStartSec: number;
  timeEndSec: number;
  totalQuarterBeats: number;
  eventsByStaff: Record<string, EventLayout[]>;
  beamGroups: BeamGroupLayout[];
}

export interface SystemLayout {
  systemIndex: number;
  pageIndex: number;
  x: number;
  width: number;
  topY: number;
  bottomY: number;
  hasVoltaRow: boolean;
  staffRows: StaffRowLayout[];
  measures: MeasureLayout[];
}

export interface PageLayout {
  pageIndex: number;
  systems: SystemLayout[];
  firstMeasureIndex: number;
  lastMeasureIndex: number;
}

export interface ScoreLayout {
  width: number;
  height: number;
  scale: number;
  lineSpacing: number;
  jianpuSize: number;
  headerHeight: number;
  footerHeight: number;
  pages: PageLayout[];
  allSystems: SystemLayout[];
  measuresByIndex: MeasureLayout[];
  voltaSpans: VoltaSpan[];
  totalSheetHeight: number; // total height in vertical-scroll mode
}

export function getResolutionSize(res: VideoConfig["resolution"]): { width: number; height: number } {
  const [w, h] = res.split("x").map(Number);
  return { width: w || 1920, height: h || 1080 };
}

function durationBeamCount(d: DurationName): number {
  if (d === "eighth") return 1;
  if (d === "16th") return 2;
  if (d === "32nd") return 3;
  return 0;
}

/**
 * Compute authentic musical visual width units for a single event.
 * In Jianpu, prolonging dashes ("6 - - -") and multi-beat whole rests ("0 0 0 0")
 * occupy balanced beat units, while beamed eighth/16th notes sit closer together
 * inside each beat group.
 */
function computeEventVisualUnits(
  ev: ScoreEvent,
  mTotalBeats: number,
  isPureJianpu: boolean,
  hasAccidental: boolean
): { totalUnits: number; subSlots: number } {
  const b = Math.max(0.125, eventBeats(ev));

  const parenExtra = (ev.introParenStart ? 0.36 : 0) + (ev.introParenEnd ? 0.36 : 0);

  if (isPureJianpu) {
    // Whole-measure rest renders as beat zeros (e.g. "0  0  0  0" in 4/4)
    if (ev.type === "rest" && ev.duration === "whole" && (ev.dots ?? 0) === 0) {
      const zeros = Math.max(1, Math.min(6, Math.round(mTotalBeats)));
      return { totalUnits: zeros * 1.05 + parenExtra, subSlots: zeros };
    }
    const graceExtra = ev.graceNotes && ev.graceNotes.length > 0 ? ev.graceNotes.length * 0.42 : 0;
    const accExtra = (hasAccidental ? 0.36 : 0) + graceExtra + parenExtra;
    if (ev.type === "note") {
      if (ev.duration === "whole") return { totalUnits: 3.9 + accExtra, subSlots: 4 };
      if (ev.duration === "half" && ev.dots === 1) return { totalUnits: 3.05 + accExtra, subSlots: 3 };
      if (ev.duration === "half") return { totalUnits: 2.15 + accExtra, subSlots: 2 };
    } else {
      if (ev.duration === "half" && ev.dots === 1) return { totalUnits: 2.8, subSlots: 3 };
      if (ev.duration === "half") return { totalUnits: 2.0, subSlots: 2 };
    }
    if (ev.duration === "quarter" && ev.dots >= 1) return { totalUnits: 1.52 + accExtra, subSlots: 1 };
    if (ev.duration === "quarter") return { totalUnits: 1.08 + accExtra, subSlots: 1 };
    if (ev.duration === "eighth" && ev.dots >= 1) return { totalUnits: 1.15 + accExtra, subSlots: 1 };
    if (ev.duration === "eighth") return { totalUnits: 0.78 + accExtra, subSlots: 1 };
    if (ev.duration === "16th") return { totalUnits: 0.64 + accExtra, subSlots: 1 };
    return { totalUnits: 0.56 + accExtra, subSlots: 1 };
  }

  // Staff & Staff+Jianpu mode: classic engraving spacing (gentle sub-linear power curve)
  const graceExtra = ev.graceNotes && ev.graceNotes.length > 0 ? ev.graceNotes.length * 0.38 : 0;
  const base =
    Math.pow(b, 0.58) * 1.18 +
    (hasAccidental ? 0.32 : 0) +
    (ev.dots > 0 ? 0.2 : 0) +
    graceExtra +
    parenExtra;
  const subSlots =
    ev.type === "note" && ev.duration === "whole"
      ? 4
      : ev.type === "note" && ev.duration === "half"
        ? ev.dots >= 1
          ? 3
          : 2
        : 1;
  return { totalUnits: Math.max(0.65, base), subSlots };
}

export function computeScoreLayout(
  score: ScoreDocument,
  config: VideoConfig,
  timeline: TimelineMap,
  targetWidth: number,
  targetHeight: number
): ScoreLayout {
  const isVertical = targetHeight > targetWidth;
  const scale = Math.min(
    targetWidth / (isVertical ? 1080 : 1920),
    targetHeight / (isVertical ? 1920 : 1080)
  );
  const userScale = Math.max(0.75, Math.min(1.45, config.notationScale ?? 1.0));

  const showStaff = config.viewMode !== "jianpu";
  const showJianpu = config.viewMode !== "staff";
  const isPureJianpu = config.viewMode === "jianpu";

  const padX = Math.round((isVertical ? 54 : 84) * scale);
  const headerHeight = config.showTitleHeader
    ? Math.round((isVertical ? 195 : 168) * scale)
    : Math.round(32 * scale);
  const footerHeight = config.showProgressBar ? Math.round(56 * scale) : Math.round(24 * scale);

  // Build flat list of visual staff rows per system
  interface RowSpec {
    partId: string;
    partName: string;
    staffIndex: number;
    staffKey: string;
    clef: "treble" | "bass" | "alto";
    isGrandTop: boolean;
    isGrandBottom: boolean;
  }

  const rowSpecs: RowSpec[] = [];
  for (const part of score.parts) {
    if (part.clef === "grand") {
      rowSpecs.push({
        partId: part.id,
        partName: part.name,
        staffIndex: 0,
        staffKey: `${part.id}:0`,
        clef: "treble",
        isGrandTop: true,
        isGrandBottom: false,
      });
      // In pure Jianpu mode, keep treble melody clean unless there are multiple parts;
      // actually showing both hands when grand staff is OK, or showing only melody if pure Jianpu?
      // Show both hands in grand staff so piano players still see accompaniment, with generous sizing!
      rowSpecs.push({
        partId: part.id,
        partName: part.name,
        staffIndex: 1,
        staffKey: `${part.id}:1`,
        clef: "bass",
        isGrandTop: false,
        isGrandBottom: true,
      });
    } else {
      rowSpecs.push({
        partId: part.id,
        partName: part.name,
        staffIndex: 0,
        staffKey: `${part.id}:0`,
        clef: part.clef,
        isGrandTop: false,
        isGrandBottom: false,
      });
    }
  }
  if (rowSpecs.length === 0) {
    rowSpecs.push({
      partId: "part_1",
      partName: "主旋律",
      staffIndex: 0,
      staffKey: "part_1:0",
      clef: "treble",
      isGrandTop: false,
      isGrandBottom: false,
    });
  }

  // Detect whether the score actually contains any lyrics or chords so we don't waste empty vertical space!
  const hasAnyLyrics =
    config.showLyrics &&
    score.measures.some((m) =>
      Object.values(m.staves).some((st) => st.events.some((e) => Boolean(e.lyric && e.lyric.trim())))
    );
  const hasAnyChords =
    config.showChordSymbols &&
    score.measures.some((m) =>
      Object.values(m.staves).some((st) =>
        st.events.some((e) => Boolean(e.chordSymbol && e.chordSymbol.trim()))
      )
    );

  const hasAnyVoltaOrNav = score.measures.some(
    (m) => Boolean(m.ending || m.segno || m.coda || m.navJump || m.rehearsalMark)
  );
  const voltaSpans = timeline.voltaSpans;

  const isVerticalScroll = (config.layoutMode as string) === "vertical-scroll" || (config.layoutMode as string) === "horizontal-scroll";
  const measuresPerSystem = Math.max(
    1,
    Math.min(8, isVertical ? Math.min(config.measuresPerSystem, 3) : config.measuresPerSystem)
  );

  // Build system slices first
  const allSystemsIndices: number[][] = [];
  for (let i = 0; i < score.measures.length; i += measuresPerSystem) {
    const slice: number[] = [];
    for (let j = i; j < Math.min(score.measures.length, i + measuresPerSystem); j++) {
      slice.push(j);
    }
    allSystemsIndices.push(slice);
  }

  // Smart system count per page in page-flip mode; in vertical-scroll ALL systems live in one scrollable column
  const staffCount = rowSpecs.length;
  const pageSystemsCount = isVerticalScroll
    ? Math.max(1, allSystemsIndices.length)
    : (() => {
        let sp = Math.max(1, Math.min(6, config.systemsPerPage));
        if (!isVertical && staffCount >= 2 && showStaff && sp > 2 && userScale >= 0.95) {
          sp = Math.min(sp, 3);
        }
        return sp;
      })();

  // Target visual count for font sizing (so vertical-scroll uses the exact same generous performer sizing as page-flip!)
  const sizingSystemsPerScreen = Math.max(
    1,
    Math.min(6, !isVertical && staffCount >= 2 && showStaff ? Math.min(config.systemsPerPage, 2) : config.systemsPerPage)
  );

  const availH = Math.max(240, targetHeight - headerHeight - footerHeight);
  const availW = Math.max(360, targetWidth - padX * 2);

  // -------------------------------------------------------------------------
  // Performer-Grade Vertical Sizing (Huge, High-Contrast, Airy Proportions!)
  // -------------------------------------------------------------------------
  let lineSpacing: number;
  let jianpuSize: number;
  let actualSystemH: number;
  let actualGapH: number;
  const extraVoltaH = hasAnyVoltaOrNav ? 1 : 0;

  if (isPureJianpu) {
    const topUnits = (hasAnyChords ? 0.92 : 0.68) + extraVoltaH * 0.45;
    const perRowUnits = 1.48;
    const lyricUnits = hasAnyLyrics ? 0.72 : 0;
    const interRowUnits = staffCount > 1 ? 0.55 : 0;
    const singleSysUnits = topUnits + staffCount * perRowUnits + (staffCount - 1) * interRowUnits + lyricUnits;
    const sysGapUnits = staffCount === 1 ? 0.85 : 0.95;
    const totalUnits = sizingSystemsPerScreen * singleSysUnits + Math.max(0, sizingSystemsPerScreen - 1) * sysGapUnits;

    const maxJs = (staffCount === 1 ? 64 : 46) * scale * userScale;
    const fitJs = (availH / Math.max(2.5, totalUnits)) * 0.94;
    jianpuSize = Math.max(22 * scale, Math.min(maxJs, fitJs));
    lineSpacing = jianpuSize * 0.36;

    actualSystemH = singleSysUnits * jianpuSize;
    actualGapH = isVerticalScroll
      ? jianpuSize * 0.92
      : sizingSystemsPerScreen > 1
        ? Math.min(
            jianpuSize * 1.35,
            Math.max(jianpuSize * 0.55, (availH - sizingSystemsPerScreen * actualSystemH) / (sizingSystemsPerScreen - 1))
          )
        : 0;
  } else {
    let unitH = 0;
    for (let r = 0; r < staffCount; r++) {
      const isTopRow = r === 0;
      const isBottomRow = r === staffCount - 1;
      if (isTopRow) unitH += (hasAnyChords ? 3.2 : 2.1) + extraVoltaH * 1.7;
      unitH += 4.0;
      if (isTopRow) {
        if (showJianpu) unitH += 4.2;
        if (hasAnyLyrics) unitH += 2.1;
      }
      if (!isBottomRow) unitH += rowSpecs[r].isGrandTop ? 2.6 : 3.6;
      if (isBottomRow) unitH += 1.6;
    }
    const systemGapUnits = 2.6;
    const totalUnits = sizingSystemsPerScreen * unitH + Math.max(0, sizingSystemsPerScreen - 1) * systemGapUnits;

    const maxLs = (staffCount === 1 ? 24 : 20) * scale * userScale;
    const fitLs = (availH / Math.max(7, totalUnits)) * 0.94;
    lineSpacing = Math.max(10.5 * scale, Math.min(maxLs, fitLs));
    jianpuSize = Math.round(lineSpacing * 1.72);

    actualSystemH = unitH * lineSpacing;
    actualGapH = isVerticalScroll
      ? lineSpacing * 2.8
      : sizingSystemsPerScreen > 1
        ? Math.min(
            lineSpacing * 3.8,
            Math.max(lineSpacing * 1.6, (availH - sizingSystemsPerScreen * actualSystemH) / (sizingSystemsPerScreen - 1))
          )
        : 0;
  }

  const totalBlockH = isVerticalScroll
    ? allSystemsIndices.length * actualSystemH + Math.max(0, allSystemsIndices.length - 1) * actualGapH
    : sizingSystemsPerScreen * actualSystemH + Math.max(0, sizingSystemsPerScreen - 1) * actualGapH;
  const pageStartY = isVerticalScroll
    ? headerHeight + Math.round(28 * scale)
    : headerHeight + Math.max(8 * scale, (availH - totalBlockH) / 2.4);
  const totalSheetHeight = isVerticalScroll
    ? pageStartY + totalBlockH + footerHeight + Math.round(140 * scale)
    : targetHeight;

  // Pre-calculate effective key, time sig, tempo per measure
  const effMeta: Array<{
    ts: TimeSignature;
    ks: number;
    tempo: number;
    tsChanged: boolean;
    ksChanged: boolean;
    tempoChanged: boolean;
  }> = [];
  let curTs = score.defaultTimeSignature;
  let curKs = score.defaultKeySignature;
  let curTempo = score.defaultTempo;

  for (let i = 0; i < score.measures.length; i++) {
    const m = score.measures[i];
    const tsChanged = Boolean(
      m.timeSignature &&
        (m.timeSignature.beats !== curTs.beats || m.timeSignature.beatType !== curTs.beatType)
    );
    const ksChanged =
      m.keySignature !== null && m.keySignature !== undefined && m.keySignature !== curKs;
    const tempoChanged =
      m.tempo !== null && m.tempo !== undefined && m.tempo !== curTempo;
    if (m.timeSignature) curTs = m.timeSignature;
    if (m.keySignature !== null && m.keySignature !== undefined) curKs = m.keySignature;
    if (m.tempo !== null && m.tempo !== undefined) curTempo = m.tempo;
    effMeta.push({ ts: curTs, ks: curKs, tempo: curTempo, tsChanged, ksChanged, tempoChanged });
  }

  const pages: PageLayout[] = [];
  const allSystems: SystemLayout[] = [];
  const measuresByIndex: MeasureLayout[] = new Array(score.measures.length);

  for (let pStart = 0; pStart < allSystemsIndices.length; pStart += pageSystemsCount) {
    const pageIndex = pages.length;
    const pageSysSlices = allSystemsIndices.slice(pStart, pStart + pageSystemsCount);
    const systems: SystemLayout[] = [];

    for (let sLocal = 0; sLocal < pageSysSlices.length; sLocal++) {
      const sysIndices = pageSysSlices[sLocal];
      const sysTopY = pageStartY + sLocal * (actualSystemH + actualGapH);
      const hasVoltaRow = sysIndices.some((mIdx) => {
        const m = score.measures[mIdx];
        return Boolean(m.ending || m.segno || m.coda || m.navJump || m.rehearsalMark);
      });

      // Compute vertical coordinates for every staffRow inside this system
      const staffRows: StaffRowLayout[] = [];
      const topExtraJ = hasAnyVoltaOrNav ? jianpuSize * 0.45 : 0;
      const topExtraS = hasAnyVoltaOrNav ? lineSpacing * 1.7 : 0;
      if (isPureJianpu) {
        let curY = sysTopY + (hasAnyChords ? jianpuSize * 0.92 : jianpuSize * 0.68) + topExtraJ;
        for (let r = 0; r < rowSpecs.length; r++) {
          const spec = rowSpecs[r];
          const isFirstRow = r === 0;
          const chordY = isFirstRow && hasAnyChords ? curY - jianpuSize * 0.72 : null;
          const jianpuY = curY + jianpuSize * 0.45;
          const topY = curY - jianpuSize * 0.15;
          const bottomY = jianpuY + jianpuSize * 0.85;
          const lyricY = isFirstRow && hasAnyLyrics ? bottomY + jianpuSize * 0.56 : null;
          const afterY = lyricY !== null ? lyricY + jianpuSize * 0.2 : bottomY;
          staffRows.push({
            ...spec,
            topY,
            bottomY,
            lineSpacing,
            jianpuSize,
            jianpuY,
            chordY,
            lyricY,
          });
          curY = afterY + jianpuSize * 0.55;
        }
      } else {
        let curY = sysTopY + (hasAnyChords ? lineSpacing * 3.1 : lineSpacing * 2.0) + topExtraS;
        for (let r = 0; r < rowSpecs.length; r++) {
          const spec = rowSpecs[r];
          const isFirstRow = r === 0;
          const isLastRow = r === rowSpecs.length - 1;
          const chordY = isFirstRow && hasAnyChords ? curY - lineSpacing * 1.45 : null;
          const topY = curY;
          const bottomY = topY + lineSpacing * 4;
          let jianpuY: number | null = null;
          let afterY = bottomY;
          if (showJianpu && isFirstRow) {
            jianpuY = bottomY + lineSpacing * 3.05;
            afterY = jianpuY + lineSpacing * 1.45;
          }
          const lyricY = isFirstRow && hasAnyLyrics ? afterY + lineSpacing * 1.9 : null;
          if (lyricY !== null) afterY = lyricY + lineSpacing * 0.5;
          staffRows.push({
            ...spec,
            topY,
            bottomY,
            lineSpacing,
            jianpuSize,
            jianpuY,
            chordY,
            lyricY,
          });
          curY = !isLastRow
            ? afterY + lineSpacing * (spec.isGrandTop ? 2.5 : 3.5)
            : afterY + lineSpacing * 1.2;
        }
      }

      const sysBottomY = staffRows[staffRows.length - 1]?.bottomY ?? sysTopY + lineSpacing * 4;

      // Content-driven proportional measure widths (full width in BOTH page-flip & vertical-scroll!)
      const weights = sysIndices.map((mIdx, localIdx) => {
        const m = score.measures[mIdx];
        const meta = effMeta[mIdx];
        const mTotalB = measureEffectiveQuarterBeats(m, meta.ts);
        let maxUnits = Math.min(3.2, Math.max(1.3, mTotalB * 0.92));
        for (const r of rowSpecs) {
          const evs = m.staves[r.staffKey]?.events ?? [];
          let sumU = 0;
          for (const e of evs) {
            const hasAcc =
              e.type === "note" &&
              e.pitches.some((p) => pitchToJianpu(p, meta.ks, config.jianpuMode).accidental !== "");
            sumU += computeEventVisualUnits(e, mTotalB, isPureJianpu, hasAcc).totalUnits;
          }
          if (sumU > maxUnits) maxUnits = sumU;
        }
        const prefixBonus = showStaff
          ? (localIdx === 0 ? 2.4 : 0) +
            (meta.tsChanged || mIdx === 0 ? 1.1 : 0) +
            (meta.ks !== 0 && localIdx === 0 ? Math.abs(meta.ks) * 0.32 : 0) +
            (hasRepeatStart(m) ? 0.9 : 0)
          : (hasRepeatStart(m) ? 0.85 : 0) + (meta.tsChanged ? 0.9 : 0) + (m.introParenStart ? 0.5 : 0);
        return maxUnits + prefixBonus + 1.15;
      });
      const weightSum = weights.reduce((a, b) => a + b, 0) || 1;
      const sysWidth = availW;

      let cursorX = padX;
      const measureLayouts: MeasureLayout[] = [];

      for (let localIdx = 0; localIdx < sysIndices.length; localIdx++) {
        const mIdx = sysIndices[localIdx];
        const m = score.measures[mIdx];
        const meta = effMeta[mIdx];
        const firstStepIdx = timeline.firstStepByMeasure[mIdx] ?? -1;
        const mt = firstStepIdx >= 0 ? timeline.measureTimings[firstStepIdx] : undefined;
        const mWidth = (weights[localIdx] / weightSum) * sysWidth;

        const repStart = hasRepeatStart(m);
        const repEnd = hasRepeatEnd(m);
        const showClef = showStaff && localIdx === 0;
        const showKeySignature = showStaff && (localIdx === 0 || meta.ksChanged) && meta.ks !== 0;
        const showTimeSignature = showStaff ? mIdx === 0 || meta.tsChanged : meta.tsChanged;
        const showTempo = mIdx === 0 || meta.tempoChanged;

        let prefixW = isPureJianpu ? jianpuSize * 0.44 : lineSpacing * 1.45;
        if (showClef) prefixW += lineSpacing * 3.15;
        if (showKeySignature) prefixW += Math.abs(meta.ks) * lineSpacing * 0.78 + lineSpacing * 0.55;
        if (showTimeSignature) prefixW += isPureJianpu ? jianpuSize * 0.95 : lineSpacing * 2.15;
        if (repStart) prefixW += isPureJianpu ? jianpuSize * 0.68 : lineSpacing * 1.45;
        if (m.introParenStart) prefixW += isPureJianpu ? jianpuSize * 0.42 : lineSpacing * 0.9;

        const rightPad = isPureJianpu
          ? jianpuSize * (m.barline === "final" || repEnd ? 0.62 : 0.42) + (m.introParenEnd ? jianpuSize * 0.36 : 0)
          : lineSpacing * (m.barline === "final" || repEnd ? 1.85 : 1.2) + (m.introParenEnd ? lineSpacing * 0.85 : 0);

        const contentStartX = cursorX + prefixW;
        const contentEndX = Math.max(contentStartX + lineSpacing * 2, cursorX + mWidth - rightPad);
        const contentW = contentEndX - contentStartX;

        const eventsByStaff: Record<string, EventLayout[]> = {};
        const beamGroups: BeamGroupLayout[] = [];

        const mStartSec = mt?.startSec ?? 0;
        const mEndSec = mt?.endSec ?? 2;
        const mTotalQ = mt?.totalQuarterBeats ?? measureEffectiveQuarterBeats(m, meta.ts);

        for (const row of staffRows) {
          const staffData = m.staves[row.staffKey];
          const rawEvents = staffData?.events ?? [];
          const evLayouts: EventLayout[] = [];
          const measureAccState = new Map<string, number>();

          const groupSpan = meta.ts.beatType === 8 && meta.ts.beats % 3 === 0 ? 1.5 : 1.0;

          // Compute exact visual units + subtle inter-beat group breathing gap!
          const durations = staffEventBeatsList(rawEvents, meta.ts);
          const beatStarts: number[] = [];
          let bAcc = 0;
          for (const d of durations) {
            beatStarts.push(bAcc);
            bAcc += d;
          }

          const eventUnitMeta = rawEvents.map((ev, eIdx) => {
            const hasAcc =
              ev.type === "note" &&
              ev.pitches.some((p) => {
                if (isPureJianpu) {
                  return pitchToJianpu(p, meta.ks, config.jianpuMode).accidental !== "";
                }
                return (p.alter || 0) !== keyAlterForStep(meta.ks, p.step);
              });
            const u = computeEventVisualUnits(ev, mTotalQ, isPureJianpu, hasAcc);
            // Add subtle extra breathing space right BEFORE a new beat group (so beamed pairs "2 3   5 7" separate crisply!)
            let preGap = 0;
            if (eIdx > 0) {
              const prevBucket = Math.floor((beatStarts[eIdx - 1] + 0.001) / groupSpan);
              const curBucket = Math.floor((beatStarts[eIdx] + 0.001) / groupSpan);
              if (curBucket !== prevBucket) {
                preGap = isPureJianpu ? 0.24 : 0.14;
              }
              if (ev.introParenStart || rawEvents[eIdx - 1]?.introParenEnd) {
                preGap += isPureJianpu ? 0.22 : 0.16;
              }
            } else if (ev.introParenStart && !m.introParenStart) {
              preGap += isPureJianpu ? 0.18 : 0.14;
            }
            return { ...u, preGap };
          });

          const totalVisUnits =
            eventUnitMeta.reduce((acc, u) => acc + u.totalUnits + u.preGap, 0) || 1;
          const totalActualBeats = durations.reduce((a, b) => a + b, 0);
          const fillRatio = Math.min(1.0, totalActualBeats / Math.max(0.5, mTotalQ));
          const usableW = contentW * Math.max(0.3, fillRatio);

          let xCursor = contentStartX;

          for (let eIdx = 0; eIdx < rawEvents.length; eIdx++) {
            const ev = rawEvents[eIdx];
            const bStart = beatStarts[eIdx];
            const bDur = durations[eIdx];
            const uMeta = eventUnitMeta[eIdx];

            const preGapPx = (uMeta.preGap / totalVisUnits) * usableW;
            xCursor += preGapPx;
            const slotW = (uMeta.totalUnits / totalVisUnits) * usableW;

            // Compute sub-slot centers for Jianpu dashes / multi-zero whole rests!
            const subSlots = uMeta.subSlots;
            let centerX: number;
            const dashXs: number[] = [];
            if (subSlots > 1) {
              const subW = slotW / subSlots;
              centerX = xCursor + subW * 0.5;
              for (let s = 1; s < subSlots; s++) {
                dashXs.push(xCursor + subW * (s + 0.5));
              }
            } else {
              centerX = isPureJianpu
                ? xCursor + slotW * 0.5
                : xCursor + Math.min(slotW * 0.42, lineSpacing * 1.9);
            }

            const tStart = mStartSec + (bStart / Math.max(0.1, mTotalQ)) * (mEndSec - mStartSec);
            const tEnd = mStartSec + ((bStart + bDur) / Math.max(0.1, mTotalQ)) * (mEndSec - mStartSec);

            const noteheads: NoteheadLayout[] = [];
            if (ev.type === "note" && ev.pitches.length > 0) {
              const sorted = [...ev.pitches].sort(
                (a, b) => staffStepForPitch(a, row.clef) - staffStepForPitch(b, row.clef)
              );
              let prevStep = -999;
              let shifted = false;
              for (const pitch of sorted) {
                const stp = staffStepForPitch(pitch, row.clef);
                const y = row.bottomY - stp * (lineSpacing * 0.5);
                let xOff = 0;
                if (stp - prevStep === 1 && !shifted) {
                  xOff = lineSpacing * 1.05;
                  shifted = true;
                } else {
                  shifted = false;
                }
                prevStep = stp;

                const keyKey = `${pitch.step}${pitch.octave}`;
                const expectedAlter = measureAccState.has(keyKey)
                  ? (measureAccState.get(keyKey) as number)
                  : keyAlterForStep(meta.ks, pitch.step);
                let accidentalToDraw: -2 | -1 | 0 | 1 | 2 | null = null;
                if ((pitch.alter || 0) !== expectedAlter) {
                  accidentalToDraw = (pitch.alter || 0) as -2 | -1 | 0 | 1 | 2;
                  measureAccState.set(keyKey, pitch.alter || 0);
                }

                noteheads.push({
                  pitch,
                  y,
                  xOffset: xOff,
                  staffStep: stp,
                  accidentalToDraw,
                  jianpu: pitchToJianpu(pitch, meta.ks, config.jianpuMode),
                });
              }
            }

            // Stem geometry (for staff mode)
            const avgStep =
              noteheads.length > 0
                ? noteheads.reduce((s, n) => s + n.staffStep, 0) / noteheads.length
                : 4;
            const stemDir: 1 | -1 = avgStep >= 4 ? -1 : 1;
            const headRx = lineSpacing * 0.56;
            const stemX = stemDir === 1 ? centerX + headRx : centerX - headRx;
            const lowestY =
              noteheads.length > 0 ? Math.max(...noteheads.map((n) => n.y)) : row.topY + lineSpacing * 2;
            const highestY =
              noteheads.length > 0 ? Math.min(...noteheads.map((n) => n.y)) : row.topY + lineSpacing * 2;
            const stemLen = lineSpacing * 3.35;
            const stemBaseY = stemDir === 1 ? lowestY : highestY;
            const stemTipY = stemDir === 1 ? highestY - stemLen : lowestY + stemLen;

            evLayouts.push({
              event: ev,
              measureIndex: mIdx,
              partId: row.partId,
              staffIndex: row.staffIndex,
              staffKey: row.staffKey,
              x: xCursor,
              width: slotW,
              centerX,
              dashXs,
              beatStart: bStart,
              beatDuration: bDur,
              timeStartSec: tStart,
              timeEndSec: tEnd,
              noteheads,
              stemDir,
              stemX,
              stemBaseY,
              stemTipY,
              beamCount: durationBeamCount(ev.duration),
              beamGroupId: null,
            });

            xCursor += slotW;
          }

          // Group consecutive beamable notes inside the same beat bucket (for BOTH Staff beams AND Jianpu underlines!)
          let run: EventLayout[] = [];
          let runBucket = -1;

          const flushRun = () => {
            if (run.length >= 2) {
              const gid = `bg_${mIdx}_${row.staffKey}_${beamGroups.length}`;
              const avgS =
                run.reduce((acc, ev) => acc + (ev.noteheads[0]?.staffStep ?? 4), 0) / run.length;
              const dir: 1 | -1 = avgS >= 4 ? -1 : 1;
              const headRx = lineSpacing * 0.56;
              for (const ev of run) {
                ev.stemDir = dir;
                ev.stemX = dir === 1 ? ev.centerX + headRx : ev.centerX - headRx;
                if (ev.noteheads.length > 0) {
                  const loY = Math.max(...ev.noteheads.map((n) => n.y));
                  const hiY = Math.min(...ev.noteheads.map((n) => n.y));
                  ev.stemBaseY = dir === 1 ? loY : hiY;
                }
                ev.beamGroupId = gid;
              }
              const first = run[0];
              const last = run[run.length - 1];
              const rawY0 =
                dir === 1
                  ? Math.min(...(first.noteheads.length ? first.noteheads.map((n) => n.y) : [row.topY])) -
                    lineSpacing * 3.3
                  : Math.max(...(first.noteheads.length ? first.noteheads.map((n) => n.y) : [row.bottomY])) +
                    lineSpacing * 3.3;
              const rawY1 =
                dir === 1
                  ? Math.min(...(last.noteheads.length ? last.noteheads.map((n) => n.y) : [row.topY])) -
                    lineSpacing * 3.3
                  : Math.max(...(last.noteheads.length ? last.noteheads.map((n) => n.y) : [row.bottomY])) +
                    lineSpacing * 3.3;
              const maxSlope = lineSpacing * 1.4;
              const dy = Math.max(-maxSlope, Math.min(maxSlope, rawY1 - rawY0));
              let y0 = rawY0;
              let y1 = rawY0 + dy;

              const xSpan = Math.max(1, last.stemX - first.stemX);
              for (const ev of run) {
                if (!ev.noteheads.length) continue;
                const frac = (ev.stemX - first.stemX) / xSpan;
                const beamY = y0 + (y1 - y0) * frac;
                if (dir === 1) {
                  const hiY = Math.min(...ev.noteheads.map((n) => n.y));
                  const minBeamY = hiY - lineSpacing * 2.3;
                  if (beamY > minBeamY) {
                    const shift = beamY - minBeamY;
                    y0 -= shift;
                    y1 -= shift;
                  }
                } else {
                  const loY = Math.max(...ev.noteheads.map((n) => n.y));
                  const maxBeamY = loY + lineSpacing * 2.3;
                  if (beamY < maxBeamY) {
                    const shift = maxBeamY - beamY;
                    y0 += shift;
                    y1 += shift;
                  }
                }
              }

              for (const ev of run) {
                const frac = (ev.stemX - first.stemX) / xSpan;
                ev.stemTipY = y0 + (y1 - y0) * frac;
              }

              beamGroups.push({
                id: gid,
                staffKey: row.staffKey,
                measureIndex: mIdx,
                events: [...run],
                stemDir: dir,
                yStart: y0,
                yEnd: y1,
              });
            }
            run = [];
            runBucket = -1;
          };

          for (const ev of evLayouts) {
            const bkt = Math.floor((ev.beatStart + 0.001) / groupSpan);
            const canBeam = isPureJianpu
              ? ev.beamCount > 0
              : ev.beamCount > 0 && ev.noteheads.length > 0;
            if (canBeam) {
              if (run.length > 0 && bkt !== runBucket) flushRun();
              run.push(ev);
              runBucket = bkt;
            } else {
              flushRun();
            }
          }
          flushRun();

          eventsByStaff[row.staffKey] = evLayouts;
        }

        const ml: MeasureLayout = {
          measureIndex: mIdx,
          measureNumber: m.number,
          systemIndex: allSystems.length,
          pageIndex,
          x: cursorX,
          width: mWidth,
          contentStartX,
          contentEndX,
          topY: staffRows[0].topY,
          bottomY: sysBottomY,
          showClef,
          showKeySignature,
          showTimeSignature,
          keySignature: meta.ks,
          timeSignature: meta.ts,
          tempo: meta.tempo,
          showTempo,
          rehearsalMark: m.rehearsalMark ?? null,
          barline: m.barline,
          repeatStart: repStart,
          repeatEnd: repEnd,
          repeatTimes: Math.max(2, m.repeatTimes ?? 2),
          introParenStart: Boolean(m.introParenStart),
          introParenEnd: Boolean(m.introParenEnd),
          segno: Boolean(m.segno),
          coda: Boolean(m.coda),
          navJump: m.navJump ?? null,
          timeStartSec: mStartSec,
          timeEndSec: mEndSec,
          totalQuarterBeats: mTotalQ,
          eventsByStaff,
          beamGroups,
        };
        measureLayouts.push(ml);
        measuresByIndex[mIdx] = ml;
        cursorX += mWidth;
      }

      const sysObj: SystemLayout = {
        systemIndex: allSystems.length,
        pageIndex,
        x: padX,
        width: sysWidth,
        topY: sysTopY,
        bottomY: sysBottomY,
        hasVoltaRow,
        staffRows,
        measures: measureLayouts,
      };
      systems.push(sysObj);
      allSystems.push(sysObj);
    }

    const firstM = systems[0]?.measures[0]?.measureIndex ?? 0;
    const lastSys = systems[systems.length - 1];
    const lastM = lastSys?.measures[lastSys.measures.length - 1]?.measureIndex ?? firstM;
    pages.push({
      pageIndex,
      systems,
      firstMeasureIndex: firstM,
      lastMeasureIndex: lastM,
    });
  }

  return {
    width: targetWidth,
    height: targetHeight,
    scale,
    lineSpacing,
    jianpuSize,
    headerHeight,
    footerHeight,
    pages,
    allSystems,
    measuresByIndex,
    voltaSpans,
    totalSheetHeight,
  };
}
