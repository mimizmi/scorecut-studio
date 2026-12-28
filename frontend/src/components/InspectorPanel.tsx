import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BookmarkCheck,
  FileMusic,
  ImagePlus,
  LayoutGrid,
  Music,
  Palette,
  Play,
  Plus,
  Repeat,
  Rows3,
  ShieldCheck,
  Trash2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { audioEngine } from "../engine/audioEngine";
import { KEY_LABELS, STEPS } from "../engine/musicTheory";
import {
  buildProjectTimeline,
  hasRepeatEnd,
  hasRepeatStart,
  resolveVoltaSpans,
} from "../engine/timingEngine";
import { useStudioStore } from "../store/useStudioStore";
import type {
  ArticulationType,
  BarlineType,
  ClefType,
  DurationName,
  HighlightStyle,
  NavJumpType,
  StepName,
  VideoTheme,
  WatermarkPosition,
  WatermarkStyle,
} from "../types/project";
import {
  clearWatermarkPreset,
  hasSavedWatermarkPreset,
  imageFileToWatermarkDataUrl,
  loadWatermarkPreset,
  saveWatermarkPreset,
} from "../utils/watermarkPreset";

type TabId = "note" | "structure" | "score" | "video";

const THEME_CARDS: Array<{ id: VideoTheme; label: string; bg: string; ink: string }> = [
  { id: "concert-ivory", label: "温暖纸白", bg: "#f8f4ea", ink: "#1c1917" },
  { id: "pure-white", label: "纯净白底", bg: "#ffffff", ink: "#0f172a" },
  { id: "stage-dark", label: "暗黑舞台", bg: "#101218", ink: "#f1f5f9" },
  { id: "midnight-blue", label: "午夜深蓝", bg: "#0b132b", ink: "#eef4ff" },
];

const ACCENT_COLORS = ["#2563eb", "#e11d48", "#059669", "#d97706", "#7c3aed", "#0891b2"];

const DURATION_PILLS: Array<{ id: DurationName; label: string }> = [
  { id: "whole", label: "全" },
  { id: "half", label: "2分" },
  { id: "quarter", label: "4分" },
  { id: "eighth", label: "8分" },
  { id: "16th", label: "16分" },
  { id: "32nd", label: "32分" },
];

const ARTICULATION_PILLS: Array<{ id: ArticulationType | ""; label: string }> = [
  { id: "", label: "无" },
  { id: "mordent", label: "波音 ~" },
  { id: "trill", label: "颤音" },
  { id: "breath", label: "换气 v" },
  { id: "staccato", label: "跳音 ·" },
  { id: "accent", label: "重音 >" },
  { id: "tenuto", label: "保持 —" },
  { id: "fermata", label: "延长 𝄐" },
];

const NAV_JUMP_OPTIONS: Array<{ id: NavJumpType; label: string }> = [
  { id: "D.S. al Coda", label: "D.S. al Coda" },
  { id: "D.S. al Fine", label: "D.S. al Fine" },
  { id: "D.C. al Coda", label: "D.C. al Coda" },
  { id: "D.C. al Fine", label: "D.C. al Fine" },
  { id: "To Coda", label: "To Coda 𝄌" },
  { id: "Fine", label: "Fine 结束" },
];

export const InspectorPanel: React.FC = () => {
  const [tab, setTab] = useState<TabId>("note");
  const [transposeTarget, setTransposeTarget] = useState<"event" | "measure" | "score">("score");
  const [newPartClef, setNewPartClef] = useState<ClefType>("treble");
  const [voltaNum, setVoltaNum] = useState<string>("1");
  const [voltaStart, setVoltaStart] = useState<number>(1);
  const [voltaEnd, setVoltaEnd] = useState<number>(1);
  const [voltaOpenRight, setVoltaOpenRight] = useState<boolean>(false);
  const [voltaAutoRepeat, setVoltaAutoRepeat] = useState<boolean>(true);

  const project = useStudioStore((s) => s.project);
  const selection = useStudioStore((s) => s.selection);
  const pendingVolta = useStudioStore((s) => s.pendingVolta);
  const updateScoreMeta = useStudioStore((s) => s.updateScoreMeta);
  const updateVideoConfig = useStudioStore((s) => s.updateVideoConfig);
  const updateSelectedEvent = useStudioStore((s) => s.updateSelectedEvent);
  const addGraceNoteToSelected = useStudioStore((s) => s.addGraceNoteToSelected);
  const removeGraceNoteFromSelected = useStudioStore((s) => s.removeGraceNoteFromSelected);
  const updateMeasure = useStudioStore((s) => s.updateMeasure);
  const toggleMeasureRepeatStart = useStudioStore((s) => s.toggleMeasureRepeatStart);
  const toggleMeasureRepeatEnd = useStudioStore((s) => s.toggleMeasureRepeatEnd);
  const startPendingVolta = useStudioStore((s) => s.startPendingVolta);
  const cancelPendingVolta = useStudioStore((s) => s.cancelPendingVolta);
  const applyVoltaRange = useStudioStore((s) => s.applyVoltaRange);
  const extendVoltaEnding = useStudioStore((s) => s.extendVoltaEnding);
  const clearVoltaEnding = useStudioStore((s) => s.clearVoltaEnding);
  const toggleMeasureSegno = useStudioStore((s) => s.toggleMeasureSegno);
  const toggleMeasureCoda = useStudioStore((s) => s.toggleMeasureCoda);
  const setMeasureNavJump = useStudioStore((s) => s.setMeasureNavJump);
  const toggleIntroParen = useStudioStore((s) => s.toggleIntroParen);
  const toggleEventIntroParen = useStudioStore((s) => s.toggleEventIntroParen);
  const clearMeasureIntroParens = useStudioStore((s) => s.clearMeasureIntroParens);
  const transposeScope = useStudioStore((s) => s.transposeScope);
  const addPart = useStudioStore((s) => s.addPart);
  const removePart = useStudioStore((s) => s.removePart);
  const updatePart = useStudioStore((s) => s.updatePart);
  const seekTo = useStudioStore((s) => s.seekTo);
  const setSelection = useStudioStore((s) => s.setSelection);
  const showToast = useStudioStore((s) => s.showToast);
  const wmFileInputRef = useRef<HTMLInputElement | null>(null);
  const [hasWmPreset, setHasWmPreset] = useState<boolean>(() => hasSavedWatermarkPreset());

  const timeline = useMemo(() => (project ? buildProjectTimeline(project) : null), [project]);
  const voltaSpans = useMemo(
    () => (project ? resolveVoltaSpans(project.score.measures) : []),
    [project]
  );

  const curSpanForSync = useMemo(
    () =>
      voltaSpans.find(
        (sp) => selection.measureIndex >= sp.startIdx && selection.measureIndex <= sp.endIdx
      ) ?? null,
    [voltaSpans, selection.measureIndex]
  );

  useEffect(() => {
    const selA = selection.measureIndex;
    const selB = selection.endMeasureIndex ?? selA;
    const rMin = Math.min(selA, selB) + 1;
    const rMax = Math.max(selA, selB) + 1;
    if (selB !== selA) {
      setVoltaStart(rMin);
      setVoltaEnd(rMax);
    } else if (curSpanForSync) {
      setVoltaNum(curSpanForSync.numbers);
      setVoltaStart(curSpanForSync.startIdx + 1);
      setVoltaEnd(curSpanForSync.endIdx + 1);
      setVoltaOpenRight(curSpanForSync.openRight);
      const isSecond = curSpanForSync.numbers === "2" || curSpanForSync.numbers === "3";
      setVoltaAutoRepeat(!isSecond);
    } else {
      setVoltaStart(selA + 1);
      setVoltaEnd(selA + 1);
    }
  }, [
    selection.measureIndex,
    selection.endMeasureIndex,
    curSpanForSync?.startIdx,
    curSpanForSync?.endIdx,
    curSpanForSync?.numbers,
    curSpanForSync?.openRight,
  ]);

  if (!project || !timeline) return null;

  const { score, videoConfig } = project;
  const mIdx = selection.measureIndex;
  const measure = score.measures[mIdx];
  const staffKey = `${selection.partId}:${selection.staffIndex}`;
  const selectedEvent =
    measure?.staves[staffKey]?.events.find((e) => e.id === selection.eventId) ?? null;

  const activeVoltaSpan = voltaSpans.find((sp) => mIdx >= sp.startIdx && mIdx <= sp.endIdx) ?? null;
  const isVerticalScroll =
    videoConfig.layoutMode === "vertical-scroll" ||
    (videoConfig.layoutMode as string) === "horizontal-scroll";

  return (
    <aside className="w-[324px] shrink-0 bg-[#13161f] border-l border-[#232938] flex flex-col min-h-0 select-none">
      {/* 4 Clean Tabs */}
      <div className="h-10 shrink-0 grid grid-cols-4 border-b border-[#232938] bg-[#10131b]">
        {(
          [
            { id: "note", label: "音符", Icon: Music },
            { id: "structure", label: "反复/小节", Icon: Repeat },
            { id: "score", label: "曲谱", Icon: FileMusic },
            { id: "video", label: "样式", Icon: Palette },
          ] as const
        ).map(({ id, label, Icon }) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`flex items-center justify-center gap-1 text-[11px] font-medium border-b-2 transition whitespace-nowrap ${
              tab === id
                ? "border-blue-500 text-blue-300 bg-[#151a26]"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Icon className="w-3.5 h-3.5 shrink-0" />
            {label}
          </button>
        ))}
      </div>

      {/* Scrollable Inspector Body */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-4 text-xs">
        {/* === TAB 1: NOTE === */}
        {tab === "note" && (
          <>
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-[11px] font-semibold tracking-wide text-zinc-300">
                  选中音符 / 休止符
                </h3>
                <span className="text-[11px] font-mono text-blue-400">
                  M{mIdx + 1} · {selection.staffIndex === 0 ? "主谱" : "下谱"}
                </span>
              </div>

              {selectedEvent ? (
                <div className="space-y-3.5 bg-[#181c28] rounded-lg p-3 border border-[#252c3f]">
                  {/* Type Toggle Pills */}
                  <div className="grid grid-cols-2 gap-1.5 bg-[#0f121a] p-1 rounded-md border border-[#242b3e]">
                    {(
                      [
                        { id: "note", label: "音符 (Note)" },
                        { id: "rest", label: "休止符 (0)" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        onClick={() =>
                          updateSelectedEvent((ev) => ({
                            ...ev,
                            type: opt.id,
                            pitches:
                              opt.id === "note" && ev.pitches.length === 0
                                ? [{ step: "C", octave: 4, alter: 0 }]
                                : opt.id === "rest"
                                  ? []
                                  : ev.pitches,
                          }))
                        }
                        className={`py-1 rounded text-[11px] font-medium transition ${
                          selectedEvent.type === opt.id
                            ? "bg-blue-600 text-white"
                            : "text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {/* Duration Pills + Dot + Tie */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-[10px] text-zinc-400">时值</label>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() =>
                            updateSelectedEvent((ev) => ({
                              ...ev,
                              dots: ev.dots === 1 ? 0 : 1,
                            }))
                          }
                          className={`px-2 py-0.5 rounded text-[10px] font-semibold border transition ${
                            selectedEvent.dots > 0
                              ? "bg-blue-600/30 border-blue-500/60 text-blue-200"
                              : "bg-[#0f121a] border-[#293247] text-zinc-400 hover:text-zinc-200"
                          }`}
                        >
                          附点·
                        </button>
                        {selectedEvent.type === "note" && (
                          <button
                            onClick={() =>
                              updateSelectedEvent((ev) => ({
                                ...ev,
                                pitches: ev.pitches.map((p) => ({
                                  ...p,
                                  tiedToNext: !p.tiedToNext,
                                })),
                              }))
                            }
                            className={`px-2 py-0.5 rounded text-[10px] font-semibold border transition ${
                              selectedEvent.pitches[0]?.tiedToNext
                                ? "bg-blue-600/30 border-blue-500/60 text-blue-200"
                                : "bg-[#0f121a] border-[#293247] text-zinc-400 hover:text-zinc-200"
                            }`}
                          >
                            延音线
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="grid grid-cols-6 gap-1">
                      {DURATION_PILLS.map((d) => (
                        <button
                          key={d.id}
                          onClick={() =>
                            updateSelectedEvent((ev) => ({ ...ev, duration: d.id }))
                          }
                          className={`py-1.5 rounded text-[11px] font-medium border transition ${
                            selectedEvent.duration === d.id
                              ? "bg-blue-600/25 border-blue-500/60 text-blue-200"
                              : "bg-[#0f121a] border-[#262e42] text-zinc-400 hover:text-zinc-100"
                          }`}
                        >
                          {d.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Pitches (supports Chords) */}
                  {selectedEvent.type === "note" && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="text-[10px] text-zinc-400">音高与和弦音</label>
                        <button
                          onClick={() =>
                            updateSelectedEvent((ev) => {
                              const top = ev.pitches[ev.pitches.length - 1] ?? {
                                step: "C" as StepName,
                                octave: 4,
                                alter: 0,
                              };
                              const nextIdx = (STEPS.indexOf(top.step) + 2) % 7;
                              const nextOct =
                                STEPS.indexOf(top.step) + 2 >= 7
                                  ? Math.min(7, top.octave + 1)
                                  : top.octave;
                              const added = { step: STEPS[nextIdx], octave: nextOct, alter: 0 };
                              audioEngine.auditionPitch(added, 0.3);
                              return { ...ev, pitches: [...ev.pitches, added] };
                            })
                          }
                          className="flex items-center gap-0.5 text-[10px] text-blue-400 hover:text-blue-300"
                        >
                          <Plus className="w-3 h-3" /> 叠和弦音
                        </button>
                      </div>
                      {selectedEvent.pitches.map((p, idx) => (
                        <div key={idx} className="flex items-center gap-1">
                          <select
                            value={p.step}
                            onChange={(e) => {
                              const step = e.target.value as StepName;
                              updateSelectedEvent((ev) => {
                                const ps = [...ev.pitches];
                                ps[idx] = { ...ps[idx], step };
                                audioEngine.auditionPitch(ps[idx], 0.3);
                                return { ...ev, pitches: ps };
                              });
                            }}
                            className="bg-[#0f121a] border border-[#2a3145] rounded px-1.5 py-1 text-zinc-200 flex-1"
                          >
                            {STEPS.map((st) => (
                              <option key={st} value={st}>
                                {st}
                              </option>
                            ))}
                          </select>
                          <select
                            value={p.alter}
                            onChange={(e) => {
                              const alter = Number(e.target.value);
                              updateSelectedEvent((ev) => {
                                const ps = [...ev.pitches];
                                ps[idx] = { ...ps[idx], alter };
                                audioEngine.auditionPitch(ps[idx], 0.3);
                                return { ...ev, pitches: ps };
                              });
                            }}
                            className="bg-[#0f121a] border border-[#2a3145] rounded px-1.5 py-1 text-zinc-200 w-14"
                          >
                            <option value={-1}>♭</option>
                            <option value={0}>♮</option>
                            <option value={1}>♯</option>
                          </select>
                          <select
                            value={p.octave}
                            onChange={(e) => {
                              const octave = Number(e.target.value);
                              updateSelectedEvent((ev) => {
                                const ps = [...ev.pitches];
                                ps[idx] = { ...ps[idx], octave };
                                audioEngine.auditionPitch(ps[idx], 0.3);
                                return { ...ev, pitches: ps };
                              });
                            }}
                            className="bg-[#0f121a] border border-[#2a3145] rounded px-1.5 py-1 text-zinc-200 w-14"
                          >
                            {[2, 3, 4, 5, 6, 7].map((oct) => (
                              <option key={oct} value={oct}>
                                {oct}
                              </option>
                            ))}
                          </select>
                          {selectedEvent.pitches.length > 1 && (
                            <button
                              onClick={() =>
                                updateSelectedEvent((ev) => ({
                                  ...ev,
                                  pitches: ev.pitches.filter((_, i) => i !== idx),
                                }))
                              }
                              className="p-1 text-zinc-500 hover:text-rose-400"
                              title="移除此和弦音"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Grace Notes (前倚音) */}
                  {selectedEvent.type === "note" && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="text-[10px] text-zinc-400">前倚音 (Grace Notes)</label>
                        <button
                          onClick={() => addGraceNoteToSelected()}
                          className="flex items-center gap-0.5 text-[10px] text-amber-400 hover:text-amber-300"
                        >
                          <Plus className="w-3 h-3" /> 加前倚音
                        </button>
                      </div>
                      {(selectedEvent.graceNotes ?? []).length > 0 ? (
                        <div className="space-y-1">
                          {(selectedEvent.graceNotes ?? []).map((gp, gi) => (
                            <div key={gi} className="flex items-center gap-1">
                              <select
                                value={gp.step}
                                onChange={(e) => {
                                  const step = e.target.value as StepName;
                                  updateSelectedEvent((ev) => {
                                    const gs = [...(ev.graceNotes ?? [])];
                                    gs[gi] = { ...gs[gi], step };
                                    audioEngine.auditionPitch(gs[gi], 0.22);
                                    return { ...ev, graceNotes: gs };
                                  });
                                }}
                                className="bg-[#0f121a] border border-[#2a3145] rounded px-1.5 py-0.5 text-zinc-200 flex-1 text-[11px]"
                              >
                                {STEPS.map((st) => (
                                  <option key={st} value={st}>
                                    {st}
                                  </option>
                                ))}
                              </select>
                              <select
                                value={gp.alter}
                                onChange={(e) => {
                                  const alter = Number(e.target.value);
                                  updateSelectedEvent((ev) => {
                                    const gs = [...(ev.graceNotes ?? [])];
                                    gs[gi] = { ...gs[gi], alter };
                                    return { ...ev, graceNotes: gs };
                                  });
                                }}
                                className="bg-[#0f121a] border border-[#2a3145] rounded px-1 py-0.5 text-zinc-200 w-12 text-[11px]"
                              >
                                <option value={-1}>♭</option>
                                <option value={0}>♮</option>
                                <option value={1}>♯</option>
                              </select>
                              <select
                                value={gp.octave}
                                onChange={(e) => {
                                  const octave = Number(e.target.value);
                                  updateSelectedEvent((ev) => {
                                    const gs = [...(ev.graceNotes ?? [])];
                                    gs[gi] = { ...gs[gi], octave };
                                    return { ...ev, graceNotes: gs };
                                  });
                                }}
                                className="bg-[#0f121a] border border-[#2a3145] rounded px-1 py-0.5 text-zinc-200 w-12 text-[11px]"
                              >
                                {[3, 4, 5, 6, 7].map((oct) => (
                                  <option key={oct} value={oct}>
                                    {oct}
                                  </option>
                                ))}
                              </select>
                              <button
                                onClick={() => removeGraceNoteFromSelected(gi)}
                                className="p-1 text-zinc-500 hover:text-rose-400"
                                title="删除倚音"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-[10px] text-zinc-500 bg-[#10131c] rounded px-2 py-1 border border-[#22283a]">
                          无倚音（点击右上「+ 加前倚音」或底部快捷盘添加）
                        </div>
                      )}
                    </div>
                  )}

                  {/* Articulation / Ornaments Pill Grid */}
                  <div className="space-y-1.5">
                    <label className="text-[10px] text-zinc-400">奏法与装饰音</label>
                    <div className="grid grid-cols-4 gap-1">
                      {ARTICULATION_PILLS.map((art) => {
                        const active = (selectedEvent.articulation ?? "") === art.id;
                        return (
                          <button
                            key={art.id || "none"}
                            onClick={() =>
                              updateSelectedEvent((ev) => ({
                                ...ev,
                                articulation: (art.id || null) as ArticulationType | null,
                              }))
                            }
                            className={`py-1 rounded text-[10px] border transition ${
                              active
                                ? "bg-amber-500/20 border-amber-500/60 text-amber-200 font-medium"
                                : "bg-[#0f121a] border-[#262e42] text-zinc-400 hover:text-zinc-100"
                            }`}
                          >
                            {art.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Event-Level Intro Parentheses (Intra-Measure Accurate Placement!) */}
                  <div className="space-y-1">
                    <label className="text-[10px] text-zinc-400">
                      前奏括号 ()（精准加在当前音符前/后，支持同小节内闭合）
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        onClick={() => toggleEventIntroParen("start")}
                        className={`py-1 rounded text-[10px] border transition ${
                          selectedEvent.introParenStart
                            ? "bg-blue-600/30 border-blue-400 text-blue-100 font-medium"
                            : "bg-[#0f121a] border-[#262e42] text-zinc-400 hover:text-zinc-100"
                        }`}
                      >
                        在此音符前加 (
                      </button>
                      <button
                        onClick={() => toggleEventIntroParen("end")}
                        className={`py-1 rounded text-[10px] border transition ${
                          selectedEvent.introParenEnd
                            ? "bg-blue-600/30 border-blue-400 text-blue-100 font-medium"
                            : "bg-[#0f121a] border-[#262e42] text-zinc-400 hover:text-zinc-100"
                        }`}
                      >
                        在此音符后加 )
                      </button>
                    </div>
                  </div>

                  {/* Slur Pills */}
                  <div className="space-y-1">
                    <label className="text-[10px] text-zinc-400">连音线 ⌒ (Slur)</label>
                    <div className="grid grid-cols-3 gap-1">
                      {(
                        [
                          { id: "", label: "无" },
                          { id: "start", label: "起点 (" },
                          { id: "end", label: "终点 )" },
                        ] as const
                      ).map((sl) => (
                        <button
                          key={sl.id || "none"}
                          onClick={() =>
                            updateSelectedEvent((ev) => ({
                              ...ev,
                              slur: (sl.id || null) as "start" | "end" | null,
                            }))
                          }
                          className={`py-1 rounded text-[10px] border transition ${
                            (selectedEvent.slur ?? "") === sl.id
                              ? "bg-blue-600/25 border-blue-500/60 text-blue-200"
                              : "bg-[#0f121a] border-[#262e42] text-zinc-400 hover:text-zinc-100"
                          }`}
                        >
                          {sl.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Chord Symbol, Lyric & Dynamic */}
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[10px] text-zinc-400 mb-1">和弦标记</label>
                      <input
                        type="text"
                        placeholder="如 C / Am"
                        value={selectedEvent.chordSymbol ?? ""}
                        onChange={(e) =>
                          updateSelectedEvent((ev) => ({
                            ...ev,
                            chordSymbol: e.target.value || null,
                          }))
                        }
                        className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-100 placeholder-zinc-600"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-zinc-400 mb-1">歌词</label>
                      <input
                        type="text"
                        placeholder="单字/音节"
                        value={selectedEvent.lyric ?? ""}
                        onChange={(e) =>
                          updateSelectedEvent((ev) => ({
                            ...ev,
                            lyric: e.target.value || null,
                          }))
                        }
                        className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-100 placeholder-zinc-600"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] text-zinc-400 mb-1">力度记号</label>
                    <div className="grid grid-cols-4 gap-1">
                      {["", "pp", "p", "mp", "mf", "f", "ff", "sfz"].map((d) => (
                        <button
                          key={d || "none"}
                          onClick={() =>
                            updateSelectedEvent((ev) => ({ ...ev, dynamic: d || null }))
                          }
                          className={`py-0.5 rounded text-[10px] font-serif italic border transition ${
                            (selectedEvent.dynamic ?? "") === d
                              ? "bg-emerald-500/20 border-emerald-500/50 text-emerald-200"
                              : "bg-[#0f121a] border-[#262e42] text-zinc-400 hover:text-zinc-100"
                          }`}
                        >
                          {d || "无"}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="bg-[#181c28]/60 rounded-lg p-4 border border-[#232938] text-zinc-500 text-center space-y-1">
                  <div>点击谱面上任意音符或休止符即可精修</div>
                  <div className="text-[10px] text-zinc-600">
                    简谱模式可直接按键盘 1–7 输音、0 输休止、+/- 换八度
                  </div>
                </div>
              )}
            </section>

            {/* Quick Transpose */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-[11px] font-semibold tracking-wide text-zinc-300">
                  快速移调
                </h3>
                <select
                  value={transposeTarget}
                  onChange={(e) =>
                    setTransposeTarget(e.target.value as "event" | "measure" | "score")
                  }
                  className="bg-[#181c28] border border-[#2a3145] rounded px-1.5 py-0.5 text-[10px] text-zinc-300"
                >
                  <option value="score">整首曲谱</option>
                  <option value="measure">当前小节</option>
                  <option value="event">选中音符</option>
                </select>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {[-12, -1, 1, 12].map((st) => (
                  <button
                    key={st}
                    onClick={() => transposeScope(st, transposeTarget)}
                    className="py-1.5 rounded bg-[#181c28] hover:bg-[#232a3e] border border-[#283044] text-zinc-200 font-mono text-[11px] transition"
                  >
                    {st > 0 ? `+${st}` : st}
                    <span className="text-[9px] text-zinc-400 ml-0.5">
                      {Math.abs(st) === 12 ? "八度" : "半音"}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          </>
        )}

        {/* === TAB 2: REPEATS / VOLTA / STRUCTURE / MEASURE === */}
        {tab === "structure" && measure && (
          <>
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-semibold tracking-wide text-zinc-200">
                第 {measure.number} 小节 · 反复与曲式
              </h3>
              <span className="text-[10px] text-zinc-500">点击即生效并实时跳转</span>
            </div>

            {/* Repeat Barlines */}
            <section className="space-y-2.5 bg-[#181c28] rounded-lg p-3 border border-[#252c3f]">
              <h4 className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                反复小节线
              </h4>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => toggleMeasureRepeatStart(mIdx)}
                  className={`py-2 rounded-md border font-mono text-xs font-bold transition ${
                    hasRepeatStart(measure)
                      ? "bg-purple-600/30 border-purple-400 text-purple-100"
                      : "bg-[#0f121a] border-[#283044] text-zinc-300 hover:bg-[#20273a]"
                  }`}
                >
                  ||: 反复起点
                </button>
                <button
                  onClick={() => toggleMeasureRepeatEnd(mIdx)}
                  className={`py-2 rounded-md border font-mono text-xs font-bold transition ${
                    hasRepeatEnd(measure)
                      ? "bg-purple-600/30 border-purple-400 text-purple-100"
                      : "bg-[#0f121a] border-[#283044] text-zinc-300 hover:bg-[#20273a]"
                  }`}
                >
                  :|| 反复终点
                </button>
              </div>
              {hasRepeatEnd(measure) && (
                <div className="flex items-center justify-between pt-0.5">
                  <span className="text-[10px] text-zinc-400">该反复总共演奏次数</span>
                  <div className="flex items-center gap-1">
                    {[2, 3, 4].map((cnt) => (
                      <button
                        key={cnt}
                        onClick={() => updateMeasure(mIdx, { repeatTimes: cnt })}
                        className={`w-8 py-0.5 rounded text-[11px] font-mono border ${
                          (measure.repeatTimes ?? 2) === cnt
                            ? "bg-purple-600/35 border-purple-400 text-white"
                            : "bg-[#0f121a] border-[#283044] text-zinc-400"
                        }`}
                      >
                        {cnt}遍
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="grid grid-cols-3 gap-1 pt-0.5">
                {(
                  [
                    { id: "normal", label: "普通线" },
                    { id: "double", label: "双纵线" },
                    { id: "final", label: "终止线" },
                  ] as const
                ).map((bl) => (
                  <button
                    key={bl.id}
                    onClick={() => updateMeasure(mIdx, { barline: bl.id as BarlineType })}
                    className={`py-1 rounded text-[10px] border transition ${
                      measure.barline === bl.id && !hasRepeatEnd(measure)
                        ? "bg-blue-600/25 border-blue-500/50 text-blue-200"
                        : "bg-[#0f121a] border-[#262e42] text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {bl.label}
                  </button>
                ))}
              </div>
            </section>

            {/* Volta Ending Bracket Builder (Start-to-End Multi-Measure Framing) */}
            <section className="space-y-2.5 bg-[#181c28] rounded-lg p-3 border border-[#252c3f]">
              <div className="flex items-center justify-between">
                <h4 className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  一房子 / 二房子起止框选（支持跨行跨页）
                </h4>
                {activeVoltaSpan && (
                  <span className="text-[10px] font-mono text-amber-300">
                    当前 {activeVoltaSpan.numbers}. (M{activeVoltaSpan.startIdx + 1}–M
                    {activeVoltaSpan.endIdx + 1})
                  </span>
                )}
              </div>

              {/* 1. House Type Selector */}
              <div className="grid grid-cols-4 gap-1">
                {(
                  [
                    { id: "1", label: "1房子", open: false, rep: true },
                    { id: "2", label: "2房子", open: true, rep: false },
                    { id: "1,2", label: "1,2房", open: false, rep: true },
                    { id: "3", label: "3房子", open: true, rep: false },
                  ] as const
                ).map((vh) => (
                  <button
                    key={vh.id}
                    onClick={() => {
                      setVoltaNum(vh.id);
                      setVoltaOpenRight(vh.open);
                      setVoltaAutoRepeat(vh.rep);
                    }}
                    className={`py-1.5 rounded border text-[11px] font-medium transition ${
                      voltaNum === vh.id
                        ? "bg-amber-500/25 border-amber-400 text-amber-200"
                        : "bg-[#0f121a] border-[#283044] text-zinc-300 hover:bg-[#20273a]"
                    }`}
                  >
                    {vh.label}
                  </button>
                ))}
              </div>

              {/* 2. Explicit Start ~ End Measure Range Selectors */}
              <div className="grid grid-cols-2 gap-2 pt-0.5">
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="text-zinc-400">开头小节 [</span>
                    <button
                      onClick={() => setVoltaStart(mIdx + 1)}
                      className="text-amber-400 hover:text-amber-300"
                      title="将当前选中的小节设为房子开头"
                    >
                      取当前 M{mIdx + 1}
                    </button>
                  </div>
                  <select
                    value={Math.min(score.measures.length, Math.max(1, voltaStart))}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setVoltaStart(v);
                      if (voltaEnd < v) setVoltaEnd(v);
                    }}
                    className="w-full px-2 py-1.5 rounded bg-[#0f121a] border border-[#283044] text-[11px] text-zinc-100 focus:outline-none focus:border-amber-500"
                  >
                    {score.measures.map((mItem, idx) => (
                      <option key={mItem.id} value={idx + 1}>
                        第 {idx + 1} 小节
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="text-zinc-400">结尾小节 ]</span>
                    <button
                      onClick={() => setVoltaEnd(mIdx + 1)}
                      className="text-amber-400 hover:text-amber-300"
                      title="将当前选中的小节设为房子结尾"
                    >
                      取当前 M{mIdx + 1}
                    </button>
                  </div>
                  <select
                    value={Math.min(score.measures.length, Math.max(1, voltaEnd))}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setVoltaEnd(v);
                      if (voltaStart > v) setVoltaStart(v);
                    }}
                    className="w-full px-2 py-1.5 rounded bg-[#0f121a] border border-[#283044] text-[11px] text-zinc-100 focus:outline-none focus:border-amber-500"
                  >
                    {score.measures.map((mItem, idx) => (
                      <option key={mItem.id} value={idx + 1}>
                        第 {idx + 1} 小节
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* 3. Framing Options */}
              <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-300 pt-0.5">
                <label className="flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={voltaAutoRepeat}
                    onChange={(e) => setVoltaAutoRepeat(e.target.checked)}
                    className="rounded accent-amber-500"
                  />
                  <span>结尾自动加 :||</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={voltaOpenRight}
                    onChange={(e) => setVoltaOpenRight(e.target.checked)}
                    className="rounded accent-amber-500"
                  />
                  <span>右端开口</span>
                </label>
              </div>

              {/* 4. Primary Apply Range & Interactive Canvas Pick Buttons */}
              <div className="space-y-1.5 pt-0.5">
                <button
                  onClick={() =>
                    applyVoltaRange(
                      voltaStart - 1,
                      voltaEnd - 1,
                      voltaNum,
                      voltaOpenRight,
                      voltaAutoRepeat
                    )
                  }
                  className="w-full py-1.5 px-2.5 rounded-md bg-amber-500 hover:bg-amber-400 text-black font-semibold text-[11px] transition shadow-sm"
                >
                  {voltaStart === voltaEnd
                    ? `应用 ${voltaNum}房子（第 ${voltaStart} 小节）`
                    : `一键框住 M${Math.min(voltaStart, voltaEnd)}–M${Math.max(voltaStart, voltaEnd)} 设为 ${voltaNum}房子`}
                </button>

                {pendingVolta ? (
                  <button
                    onClick={cancelPendingVolta}
                    className="w-full py-1.5 px-2 rounded-md bg-amber-950/70 hover:bg-amber-900/70 border border-amber-400/60 text-amber-200 text-[10px] font-medium transition"
                  >
                    正在谱面点选 {pendingVolta.numbers}房子结尾（开头 M
                    {pendingVolta.startIdx + 1}）· 点击取消
                  </button>
                ) : (
                  <button
                    onClick={() =>
                      startPendingVolta(mIdx, voltaNum, voltaOpenRight, voltaAutoRepeat)
                    }
                    className="w-full py-1.5 px-2 rounded-md bg-[#0f121a] hover:bg-[#1f2638] border border-amber-500/35 text-amber-300 text-[10px] font-medium transition"
                    title="以当前小节为开头，随后直接在曲谱画布上点击结尾小节即可整段框住"
                  >
                    以当前 M{mIdx + 1} 为开头，在谱面点选结尾 [ → ]
                  </button>
                )}
              </div>

              {activeVoltaSpan && (
                <div className="grid grid-cols-4 gap-1 pt-1 border-t border-[#232a3c]">
                  <button
                    onClick={() => extendVoltaEnding(mIdx, -1)}
                    disabled={activeVoltaSpan.startIdx === activeVoltaSpan.endIdx}
                    className="py-1 rounded bg-[#0f121a] border border-[#2a3248] text-[10px] text-zinc-300 disabled:opacity-30 hover:bg-[#20273a]"
                    title="缩短房子跨度"
                  >
                    ← 缩短
                  </button>
                  <button
                    onClick={() => extendVoltaEnding(mIdx, 1)}
                    disabled={activeVoltaSpan.endIdx >= score.measures.length - 1}
                    className="py-1 rounded bg-[#0f121a] border border-[#2a3248] text-[10px] text-zinc-300 disabled:opacity-30 hover:bg-[#20273a]"
                    title="向右延长房子跨度（自动跨行/跨页连线）"
                  >
                    延长 →
                  </button>
                  <button
                    onClick={() =>
                      updateMeasure(activeVoltaSpan.endIdx, {
                        ending: {
                          ...score.measures[activeVoltaSpan.endIdx].ending!,
                          openRight: !activeVoltaSpan.openRight,
                        },
                      })
                    }
                    className={`py-1 rounded border text-[10px] ${
                      activeVoltaSpan.openRight
                        ? "bg-blue-600/25 border-blue-500/50 text-blue-200"
                        : "bg-[#0f121a] border-[#2a3248] text-zinc-300"
                    }`}
                    title="切换右端是否开口（常用于二房子）"
                  >
                    {activeVoltaSpan.openRight ? "右开口" : "右闭口"}
                  </button>
                  <button
                    onClick={() => clearVoltaEnding(mIdx)}
                    className="py-1 rounded bg-[#0f121a] border border-rose-500/40 text-[10px] text-rose-300 hover:bg-rose-500/15"
                  >
                    清除整段
                  </button>
                </div>
              )}
            </section>

            {/* Intro Parentheses & Segno/Coda/Jump Navigation */}
            <section className="space-y-2.5 bg-[#181c28] rounded-lg p-3 border border-[#252c3f]">
              <div className="flex items-center justify-between">
                <h4 className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  前奏括号与曲式跳转
                </h4>
                {(measure.introParenStart ||
                  measure.introParenEnd ||
                  Object.values(measure.staves).some((st) =>
                    st.events.some((ev) => ev.introParenStart || ev.introParenEnd)
                  )) && (
                  <button
                    onClick={() => clearMeasureIntroParens(mIdx)}
                    className="text-[10px] text-rose-300 hover:text-rose-200"
                  >
                    清除本小节 ()
                  </button>
                )}
              </div>

              <div className="space-y-1">
                <div className="text-[10px] text-zinc-400">
                  音符级前奏括号（精准挂在当前选中音符前/后，可在一小节内任意位置闭合）
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    onClick={() => toggleEventIntroParen("start")}
                    className={`py-1 rounded border text-[11px] transition ${
                      selectedEvent?.introParenStart
                        ? "bg-blue-600/30 border-blue-400 text-blue-100 font-medium"
                        : "bg-[#0f121a] border-[#283044] text-zinc-200 hover:bg-[#1e2538]"
                    }`}
                  >
                    当前音符前加 (
                  </button>
                  <button
                    onClick={() => toggleEventIntroParen("end")}
                    className={`py-1 rounded border text-[11px] transition ${
                      selectedEvent?.introParenEnd
                        ? "bg-blue-600/30 border-blue-400 text-blue-100 font-medium"
                        : "bg-[#0f121a] border-[#283044] text-zinc-200 hover:bg-[#1e2538]"
                    }`}
                  >
                    当前音符后加 )
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  onClick={() => toggleIntroParen(mIdx, "start")}
                  className={`py-1 rounded border text-[10px] ${
                    measure.introParenStart
                      ? "bg-blue-600/25 border-blue-400 text-blue-100"
                      : "bg-[#0f121a] border-[#283044] text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  整小节最左端 (
                </button>
                <button
                  onClick={() => toggleIntroParen(mIdx, "end")}
                  className={`py-1 rounded border text-[10px] ${
                    measure.introParenEnd
                      ? "bg-blue-600/25 border-blue-400 text-blue-100"
                      : "bg-[#0f121a] border-[#283044] text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  整小节最右端 )
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  onClick={() => toggleMeasureSegno(mIdx)}
                  className={`py-1 rounded border text-[11px] ${
                    measure.segno
                      ? "bg-amber-500/25 border-amber-400 text-amber-200"
                      : "bg-[#0f121a] border-[#283044] text-zinc-300"
                  }`}
                >
                  𝄋 Segno 记号
                </button>
                <button
                  onClick={() => toggleMeasureCoda(mIdx)}
                  className={`py-1 rounded border text-[11px] ${
                    measure.coda
                      ? "bg-rose-500/25 border-rose-400 text-rose-200"
                      : "bg-[#0f121a] border-[#283044] text-zinc-300"
                  }`}
                >
                  𝄌 Coda 尾声
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1">
                {NAV_JUMP_OPTIONS.map((opt) => {
                  const active = measure.navJump === opt.id;
                  return (
                    <button
                      key={opt.id}
                      onClick={() => setMeasureNavJump(mIdx, active ? null : opt.id)}
                      className={`py-1 px-1.5 rounded border text-[10px] font-medium transition ${
                        active
                          ? "bg-violet-600/30 border-violet-400 text-violet-100"
                          : "bg-[#0f121a] border-[#262e42] text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Mid-piece Overrides (Tempo / Meter / Key / Sync) */}
            <section className="space-y-2.5 bg-[#181c28] rounded-lg p-3 border border-[#252c3f]">
              <h4 className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                本小节局部变更与对齐
              </h4>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] text-zinc-400 mb-1">排练记号</label>
                  <input
                    type="text"
                    placeholder="如 A / 副歌"
                    value={measure.rehearsalMark ?? ""}
                    onChange={(e) =>
                      updateMeasure(mIdx, { rehearsalMark: e.target.value || null })
                    }
                    className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-100"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-zinc-400 mb-1">变速 (BPM)</label>
                  <input
                    type="number"
                    min={20}
                    max={300}
                    placeholder={`继承 ${score.defaultTempo}`}
                    value={measure.tempo ?? ""}
                    onChange={(e) =>
                      updateMeasure(mIdx, { tempo: e.target.value ? Number(e.target.value) : null })
                    }
                    className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-100"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] text-zinc-400 mb-1">中途变拍</label>
                  <select
                    value={
                      measure.timeSignature
                        ? `${measure.timeSignature.beats}/${measure.timeSignature.beatType}`
                        : ""
                    }
                    onChange={(e) => {
                      if (!e.target.value) {
                        updateMeasure(mIdx, { timeSignature: null });
                        return;
                      }
                      const [b, bt] = e.target.value.split("/").map(Number);
                      updateMeasure(mIdx, { timeSignature: { beats: b, beatType: bt } });
                    }}
                    className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-200"
                  >
                    <option value="">继承前拍号</option>
                    {["4/4", "3/4", "2/4", "6/8", "3/8", "2/2", "5/4"].map((ts) => (
                      <option key={ts} value={ts}>
                        {ts}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] text-zinc-400 mb-1">中途变调</label>
                  <select
                    value={
                      measure.keySignature !== null && measure.keySignature !== undefined
                        ? String(measure.keySignature)
                        : ""
                    }
                    onChange={(e) =>
                      updateMeasure(mIdx, {
                        keySignature: e.target.value === "" ? null : Number(e.target.value),
                      })
                    }
                    className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-200"
                  >
                    <option value="">继承前调号</option>
                    {Object.entries(KEY_LABELS)
                      .sort((a, b) => Number(a[0]) - Number(b[0]))
                      .map(([k, info]) => (
                        <option key={k} value={k}>
                          {info.jianpu}
                        </option>
                      ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-[10px] text-zinc-400 mb-1">音频同步锚点 (秒)</label>
                <div className="flex gap-1">
                  <input
                    type="number"
                    step="0.05"
                    min={0}
                    placeholder="自动"
                    value={measure.syncStartSec ?? ""}
                    onChange={(e) =>
                      updateMeasure(mIdx, {
                        syncStartSec: e.target.value !== "" ? Number(e.target.value) : null,
                      })
                    }
                    className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-amber-300 font-mono"
                  />
                  {measure.syncStartSec !== null && measure.syncStartSec !== undefined && (
                    <button
                      onClick={() => updateMeasure(mIdx, { syncStartSec: null })}
                      className="px-2 rounded bg-[#232a3d] text-zinc-400 hover:text-white text-[10px]"
                      title="清除此锚点"
                    >
                      ×
                    </button>
                  )}
                </div>
              </div>
            </section>

            {/* Live Clickable Playback Order Preview */}
            <section className="space-y-2 bg-[#141825] rounded-lg p-3 border border-[#252c3f]">
              <div className="flex items-center justify-between">
                <h4 className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center gap-1">
                  <Play className="w-2.5 h-2.5 text-emerald-400" />
                  实际播放顺序预览
                </h4>
                <span className="text-[10px] font-mono text-zinc-400">
                  共 {timeline.measureTimings.length} 步
                </span>
              </div>
              <div className="flex flex-wrap gap-1 max-h-32 overflow-y-auto">
                {timeline.measureTimings.map((mt) => (
                  <button
                    key={mt.stepIndex}
                    onClick={() => {
                      setSelection({ measureIndex: mt.measureIndex });
                      seekTo(mt.startSec);
                    }}
                    className={`px-1.5 py-0.5 rounded font-mono text-[10px] border transition ${
                      mt.passNumber > 1
                        ? "bg-purple-500/20 border-purple-500/40 text-purple-200 hover:bg-purple-500/35"
                        : mt.measureIndex === mIdx
                          ? "bg-blue-600/30 border-blue-400 text-white"
                          : "bg-[#0f121a] border-[#262e42] text-zinc-400 hover:text-zinc-100"
                    }`}
                    title={mt.jumpLabel || mt.jumpFromEnd || `跳转到第 ${mt.measureNumber} 小节`}
                  >
                    {mt.measureNumber}
                    {mt.passNumber > 1 ? `(${mt.passNumber})` : ""}
                    {mt.jumpFromEnd ? (mt.jumpFromEnd.startsWith("→") ? " →" : " ↻") : ""}
                  </button>
                ))}
              </div>
            </section>
          </>
        )}

        {/* === TAB 3: SCORE / PARTS === */}
        {tab === "score" && (
          <>
            <section className="space-y-2.5 bg-[#181c28] rounded-lg p-3 border border-[#252c3f]">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                曲谱基础信息
              </h3>
              <div>
                <label className="block text-[10px] text-zinc-400 mb-1">曲名</label>
                <input
                  type="text"
                  value={score.title}
                  onChange={(e) => updateScoreMeta({ title: e.target.value })}
                  className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-100"
                />
              </div>
              <div>
                <label className="block text-[10px] text-zinc-400 mb-1">副标题</label>
                <input
                  type="text"
                  value={score.subtitle}
                  onChange={(e) => updateScoreMeta({ subtitle: e.target.value })}
                  className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-100"
                />
              </div>
              <div>
                <label className="block text-[10px] text-zinc-400 mb-1">作词 / 作曲 / 编配</label>
                <input
                  type="text"
                  value={score.composer}
                  onChange={(e) => updateScoreMeta({ composer: e.target.value })}
                  className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-100"
                />
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <div>
                  <label className="block text-[10px] text-zinc-400 mb-1">默认速度 (BPM)</label>
                  <input
                    type="number"
                    min={20}
                    max={300}
                    value={score.defaultTempo}
                    onChange={(e) =>
                      updateScoreMeta({
                        defaultTempo: Math.max(20, Math.min(300, Number(e.target.value) || 100)),
                      })
                    }
                    className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 font-mono text-zinc-100"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-zinc-400 mb-1">默认拍号</label>
                  <select
                    value={`${score.defaultTimeSignature.beats}/${score.defaultTimeSignature.beatType}`}
                    onChange={(e) => {
                      const [b, bt] = e.target.value.split("/").map(Number);
                      updateScoreMeta({ defaultTimeSignature: { beats: b, beatType: bt } });
                    }}
                    className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-100"
                  >
                    {["4/4", "3/4", "2/4", "6/8", "3/8", "2/2", "5/4"].map((ts) => (
                      <option key={ts} value={ts}>
                        {ts}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[10px] text-zinc-400 mb-1">
                  默认调号 (决定简谱首调 1=?)
                </label>
                <select
                  value={score.defaultKeySignature}
                  onChange={(e) => updateScoreMeta({ defaultKeySignature: Number(e.target.value) })}
                  className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-100"
                >
                  {Object.entries(KEY_LABELS)
                    .sort((a, b) => Number(a[0]) - Number(b[0]))
                    .map(([k, info]) => (
                      <option key={k} value={k}>
                        {info.major} ({info.jianpu} · {info.sharpFlats})
                      </option>
                    ))}
                </select>
              </div>
            </section>

            {/* Parts / Staves */}
            <section className="space-y-2.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                声部与谱表 ({score.parts.length})
              </h3>
              <div className="space-y-2">
                {score.parts.map((part) => (
                  <div
                    key={part.id}
                    className="bg-[#181c28] rounded-lg p-2.5 border border-[#252c3f] space-y-2"
                  >
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={part.name}
                        onChange={(e) => updatePart(part.id, { name: e.target.value })}
                        className="flex-1 bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-100 text-xs"
                      />
                      <span className="px-1.5 py-0.5 rounded bg-[#232a3e] text-[10px] text-zinc-300">
                        {part.clef === "grand"
                          ? "大谱表"
                          : part.clef === "treble"
                            ? "高音谱"
                            : part.clef === "bass"
                              ? "低音谱"
                              : "中音谱"}
                      </span>
                      <button
                        onClick={() => updatePart(part.id, { muted: !part.muted })}
                        className={`p-1 rounded ${
                          part.muted
                            ? "text-rose-400 bg-rose-500/15"
                            : "text-zinc-400 hover:text-white"
                        }`}
                        title="静音该声部合成音"
                      >
                        {part.muted ? (
                          <VolumeX className="w-3.5 h-3.5" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                      {score.parts.length > 1 && (
                        <button
                          onClick={() => removePart(part.id)}
                          className="p-1 rounded text-zinc-500 hover:text-rose-400"
                          title="删除声部"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center gap-1.5 pt-1">
                <select
                  value={newPartClef}
                  onChange={(e) => setNewPartClef(e.target.value as ClefType)}
                  className="flex-1 bg-[#181c28] border border-[#2a3145] rounded px-2 py-1.5 text-zinc-200"
                >
                  <option value="treble">单行高音谱表</option>
                  <option value="bass">单行低音谱表</option>
                  <option value="grand">钢琴大谱表 (高低音)</option>
                  <option value="alto">中音谱表</option>
                </select>
                <button
                  onClick={() =>
                    addPart(
                      newPartClef,
                      newPartClef === "grand"
                        ? "钢琴"
                        : newPartClef === "bass"
                          ? "低音声部"
                          : "旋律声部",
                      "piano"
                    )
                  }
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded bg-blue-600/90 hover:bg-blue-500 text-white font-medium"
                >
                  <Plus className="w-3.5 h-3.5" /> 添加声部
                </button>
              </div>
            </section>
          </>
        )}

        {/* === TAB 4: VIDEO STYLE === */}
        {tab === "video" && (
          <>
            {/* Layout Mode */}
            <section className="space-y-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                动态呈现形式
              </h3>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => updateVideoConfig({ layoutMode: "page-flip" })}
                  className={`flex items-center justify-center gap-1.5 py-2 rounded-lg border text-xs transition ${
                    !isVerticalScroll
                      ? "border-blue-500 bg-blue-500/15 text-blue-200 font-medium"
                      : "border-[#252c3f] bg-[#181c28] text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  翻页高亮
                </button>
                <button
                  onClick={() => updateVideoConfig({ layoutMode: "vertical-scroll" })}
                  className={`flex items-center justify-center gap-1.5 py-2 rounded-lg border text-xs transition ${
                    isVerticalScroll
                      ? "border-blue-500 bg-blue-500/15 text-blue-200 font-medium"
                      : "border-[#252c3f] bg-[#181c28] text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <Rows3 className="w-3.5 h-3.5" />
                  纵向滚动
                </button>
              </div>
            </section>

            {/* Theme Swatches */}
            <section className="space-y-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                谱面主题配色
              </h3>
              <div className="grid grid-cols-2 gap-2">
                {THEME_CARDS.map((tc) => (
                  <button
                    key={tc.id}
                    onClick={() => updateVideoConfig({ theme: tc.id })}
                    className={`flex items-center gap-2 p-2 rounded-lg border text-left transition ${
                      videoConfig.theme === tc.id
                        ? "border-blue-500 bg-blue-500/10"
                        : "border-[#252c3f] bg-[#181c28] hover:border-[#37415e]"
                    }`}
                  >
                    <span
                      className="w-5 h-5 rounded border border-white/20 shrink-0 flex items-center justify-center text-[10px] font-bold"
                      style={{ backgroundColor: tc.bg, color: tc.ink }}
                    >
                      ♪
                    </span>
                    <span className="text-[11px] text-zinc-200">{tc.label}</span>
                  </button>
                ))}
              </div>
            </section>

            {/* Highlight Style & Color */}
            <section className="space-y-2.5 bg-[#181c28] rounded-lg p-3 border border-[#252c3f]">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                跟奏高亮与游标
              </h3>
              <div>
                <label className="block text-[10px] text-zinc-400 mb-1">高亮方式</label>
                <select
                  value={videoConfig.highlightStyle}
                  onChange={(e) =>
                    updateVideoConfig({ highlightStyle: e.target.value as HighlightStyle })
                  }
                  className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-100"
                >
                  <option value="cursor-and-note">游标 + 音符高亮 + 小节底色 (推荐)</option>
                  <option value="note-glow">仅音符发光 + 小节高亮</option>
                  <option value="cursor-bar">经典垂直播放游标</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] text-zinc-400 mb-1.5">高亮主题色</label>
                <div className="flex items-center gap-2">
                  {ACCENT_COLORS.map((hex) => (
                    <button
                      key={hex}
                      onClick={() => updateVideoConfig({ highlightColor: hex })}
                      className={`w-6 h-6 rounded-full transition ${
                        videoConfig.highlightColor === hex
                          ? "ring-2 ring-white ring-offset-2 ring-offset-[#181c28]"
                          : ""
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                  <input
                    type="color"
                    value={videoConfig.highlightColor}
                    onChange={(e) => updateVideoConfig({ highlightColor: e.target.value })}
                    className="w-6 h-6 rounded bg-transparent cursor-pointer border-0"
                    title="自定义颜色"
                  />
                </div>
              </div>
            </section>

            {/* Layout & Count-in */}
            <section className="space-y-2.5 bg-[#181c28] rounded-lg p-3 border border-[#252c3f]">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                排版、字号与预备拍
              </h3>
              <div>
                <div className="flex items-center justify-between text-[10px] text-zinc-400 mb-1">
                  <span>谱面字号比例</span>
                  <span className="font-mono text-blue-300">
                    {Math.round((videoConfig.notationScale ?? 1.0) * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.8}
                  max={1.4}
                  step={0.05}
                  value={videoConfig.notationScale ?? 1.0}
                  onChange={(e) => updateVideoConfig({ notationScale: Number(e.target.value) })}
                  className="w-full"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] text-zinc-400 mb-1">
                    每行小节数 ({videoConfig.measuresPerSystem})
                  </label>
                  <input
                    type="range"
                    min={2}
                    max={6}
                    value={videoConfig.measuresPerSystem}
                    onChange={(e) =>
                      updateVideoConfig({ measuresPerSystem: Number(e.target.value) })
                    }
                    className="w-full"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-zinc-400 mb-1">
                    每页乐行数 ({videoConfig.systemsPerPage})
                  </label>
                  <input
                    type="range"
                    min={1}
                    max={5}
                    value={videoConfig.systemsPerPage}
                    onChange={(e) => updateVideoConfig({ systemsPerPage: Number(e.target.value) })}
                    className="w-full"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] text-zinc-400 mb-1">预备拍 (倒计时)</label>
                  <select
                    value={videoConfig.countInMeasures}
                    onChange={(e) => updateVideoConfig({ countInMeasures: Number(e.target.value) })}
                    className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-100"
                  >
                    <option value={0}>无预备拍</option>
                    <option value={1}>1 小节预备拍</option>
                    <option value={2}>2 小节预备拍</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] text-zinc-400 mb-1">简谱唱名模式</label>
                  <select
                    value={videoConfig.jianpuMode}
                    onChange={(e) =>
                      updateVideoConfig({ jianpuMode: e.target.value as "movable" | "fixed" })
                    }
                    className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-100"
                  >
                    <option value="movable">首调 (1=当前调)</option>
                    <option value="fixed">固定调 (1=C)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[10px] text-zinc-400 mb-1">画幅与分辨率</label>
                <select
                  value={videoConfig.resolution}
                  onChange={(e) =>
                    updateVideoConfig({
                      resolution: e.target.value as typeof videoConfig.resolution,
                    })
                  }
                  className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-100"
                >
                  <option value="1920x1080">1920 × 1080 (16:9 高清横屏)</option>
                  <option value="1280x720">1280 × 720 (16:9 快速导出)</option>
                  <option value="1080x1920">1080 × 1920 (9:16 竖屏短视频)</option>
                  <option value="2560x1440">2560 × 1440 (2K 超清)</option>
                </select>
              </div>
            </section>

            {/* Element Toggles */}
            <section className="space-y-2 bg-[#181c28] rounded-lg p-3 border border-[#252c3f]">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                谱面显示元素
              </h3>
              {(
                [
                  ["showChordSymbols", "显示和弦标记"],
                  ["showLyrics", "显示同步歌词"],
                  ["showMeasureNumbers", "显示小节编号"],
                  ["showTitleHeader", "显示顶部曲名与调速栏"],
                  ["showProgressBar", "显示底部演奏进度条"],
                ] as const
              ).map(([key, label]) => (
                <label
                  key={key}
                  className="flex items-center justify-between py-0.5 cursor-pointer text-zinc-300"
                >
                  <span>{label}</span>
                  <input
                    type="checkbox"
                    checked={Boolean(videoConfig[key])}
                    onChange={(e) => updateVideoConfig({ [key]: e.target.checked })}
                    className="rounded accent-blue-500 w-3.5 h-3.5"
                  />
                </label>
              ))}
            </section>

            {/* Authorship & Anti-Piracy Distribution Watermark */}
            <section className="space-y-2.5 bg-[#181c28] rounded-lg p-3 border border-[#252c3f]">
              <div className="flex items-center justify-between gap-1">
                <div className="flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-200">
                    著作与分发防盗水印
                  </h3>
                </div>
                <label className="flex items-center gap-1.5 cursor-pointer text-[11px] text-amber-300 font-medium">
                  <input
                    type="checkbox"
                    checked={Boolean(videoConfig.watermarkEnabled)}
                    onChange={(e) => {
                      const nextOn = e.target.checked;
                      if (
                        nextOn &&
                        !(videoConfig.watermarkText ?? "").trim() &&
                        !videoConfig.watermarkImage
                      ) {
                        const saved = loadWatermarkPreset();
                        if (saved && (saved.watermarkText || saved.watermarkImage)) {
                          updateVideoConfig({ watermarkEnabled: true, ...saved });
                          return;
                        }
                        const autoText = score.composer?.trim()
                          ? `© ${score.composer.trim()} · 原创制谱`
                          : `© ${score.title || project.name} · 原创跟奏谱`;
                        updateVideoConfig({
                          watermarkEnabled: true,
                          watermarkText: autoText,
                          watermarkStyle: videoConfig.watermarkStyle ?? "badge",
                          watermarkPosition: videoConfig.watermarkPosition ?? "bottom-right",
                          watermarkOpacity: videoConfig.watermarkOpacity ?? 0.55,
                        });
                        return;
                      }
                      updateVideoConfig({ watermarkEnabled: nextOn });
                    }}
                    className="rounded accent-amber-500 w-3.5 h-3.5"
                  />
                  <span>启用水印</span>
                </label>
              </div>

              {videoConfig.watermarkEnabled ? (
                <div className="space-y-2.5 pt-0.5">
                  {/* Style Pills */}
                  <div>
                    <label className="block text-[10px] text-zinc-400 mb-1">水印视觉样式</label>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: "badge", label: "胶囊角标" },
                          { id: "subtle", label: "极简压印" },
                          { id: "seal", label: "国风朱印" },
                        ] as Array<{ id: WatermarkStyle; label: string }>
                      ).map((st) => (
                        <button
                          key={st.id}
                          onClick={() => updateVideoConfig({ watermarkStyle: st.id })}
                          className={`py-1.5 rounded border text-[11px] font-medium transition ${
                            (videoConfig.watermarkStyle ?? "badge") === st.id
                              ? st.id === "seal"
                                ? "bg-rose-600/25 border-rose-400 text-rose-200"
                                : "bg-amber-500/25 border-amber-400 text-amber-200"
                              : "bg-[#0f121a] border-[#283044] text-zinc-400 hover:text-zinc-200"
                          }`}
                        >
                          {st.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Primary Authorship Text */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="text-zinc-400">著作署名主文案</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() =>
                            updateVideoConfig({
                              watermarkText: score.composer?.trim()
                                ? `© ${score.composer.trim()}`
                                : `© ${score.title || project.name}`,
                            })
                          }
                          className="text-amber-400 hover:text-amber-300"
                          title="一键读取曲谱作者信息填入"
                        >
                          取作者名
                        </button>
                        <span className="text-zinc-600">·</span>
                        <button
                          onClick={() =>
                            updateVideoConfig({
                              watermarkSubtext: "原创制谱 · 未经授权禁止搬运商用",
                            })
                          }
                          className="text-blue-400 hover:text-blue-300"
                        >
                          填版权声明
                        </button>
                      </div>
                    </div>
                    <input
                      type="text"
                      placeholder="如：© 竹笛研习社 / @频道名称"
                      value={videoConfig.watermarkText ?? ""}
                      onChange={(e) => updateVideoConfig({ watermarkText: e.target.value })}
                      className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-100 text-xs"
                    />
                  </div>

                  {/* Secondary Subtext / Platform Handle */}
                  <div>
                    <label className="block text-[10px] text-zinc-400 mb-1">
                      副文案 / 分发平台号（可选）
                    </label>
                    <input
                      type="text"
                      placeholder="如：B站·抖音同名 / 仅供学习跟奏"
                      value={videoConfig.watermarkSubtext ?? ""}
                      onChange={(e) => updateVideoConfig({ watermarkSubtext: e.target.value })}
                      className="w-full bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1 text-zinc-100 text-xs"
                    />
                  </div>

                  {/* Custom Logo / Seal / QR Upload */}
                  <div className="space-y-1">
                    <label className="block text-[10px] text-zinc-400">
                      品牌图标 / 印章 / 小二维码（可选，支持透明 PNG）
                    </label>
                    <input
                      ref={wmFileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/svg+xml"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (!file) return;
                        try {
                          const dataUrl = await imageFileToWatermarkDataUrl(file, 256);
                          updateVideoConfig({ watermarkImage: dataUrl });
                          showToast("已添加水印图标", "success");
                        } catch (err) {
                          showToast(
                            `水印图片加载失败: ${err instanceof Error ? err.message : String(err)}`,
                            "error"
                          );
                        }
                      }}
                    />
                    {videoConfig.watermarkImage ? (
                      <div className="flex items-center justify-between bg-[#0f121a] border border-[#2a3145] rounded px-2 py-1.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <img
                            src={videoConfig.watermarkImage}
                            alt="水印图标"
                            className="w-7 h-7 rounded object-contain bg-white/10 shrink-0"
                          />
                          <span className="text-[11px] text-zinc-300 truncate">已加载自定义图标</span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            onClick={() => wmFileInputRef.current?.click()}
                            className="px-1.5 py-0.5 rounded bg-[#20273a] hover:bg-[#2a334c] text-[10px] text-zinc-200"
                          >
                            更换
                          </button>
                          <button
                            onClick={() => updateVideoConfig({ watermarkImage: null })}
                            className="px-1.5 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/30 text-[10px] text-rose-300"
                          >
                            移除
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        onClick={() => wmFileInputRef.current?.click()}
                        className="w-full py-1.5 rounded border border-dashed border-[#343f59] hover:border-amber-400/60 bg-[#0f121a] text-[11px] text-zinc-300 hover:text-amber-200 flex items-center justify-center gap-1.5 transition"
                      >
                        <ImagePlus className="w-3.5 h-3.5 text-amber-400" />
                        <span>上传 Logo / 印章 / 头像</span>
                      </button>
                    )}
                  </div>

                  {/* Corner / Center Position Selector */}
                  <div>
                    <label className="block text-[10px] text-zinc-400 mb-1">角标位置</label>
                    <div className="grid grid-cols-5 gap-1">
                      {(
                        [
                          { id: "top-left", label: "左上" },
                          { id: "top-right", label: "右上" },
                          { id: "center", label: "居中" },
                          { id: "bottom-left", label: "左下" },
                          { id: "bottom-right", label: "右下" },
                        ] as Array<{ id: WatermarkPosition; label: string }>
                      ).map((pos) => (
                        <button
                          key={pos.id}
                          onClick={() => updateVideoConfig({ watermarkPosition: pos.id })}
                          className={`py-1 rounded border text-[10px] transition ${
                            (videoConfig.watermarkPosition ?? "bottom-right") === pos.id
                              ? "bg-blue-600/25 border-blue-400 text-blue-200 font-medium"
                              : "bg-[#0f121a] border-[#283044] text-zinc-400 hover:text-zinc-200"
                          }`}
                        >
                          {pos.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Full-Screen Diagonal Anti-Piracy Tiled Overlay */}
                  <label className="flex items-center justify-between py-1 px-2 rounded bg-[#0f121a] border border-[#262e42] cursor-pointer text-[11px] text-zinc-200">
                    <span>铺设全屏斜向防盗暗纹（防截屏裁切）</span>
                    <input
                      type="checkbox"
                      checked={Boolean(videoConfig.watermarkTiled)}
                      onChange={(e) => updateVideoConfig({ watermarkTiled: e.target.checked })}
                      className="rounded accent-amber-500 w-3.5 h-3.5"
                    />
                  </label>

                  {/* Opacity & Scale Sliders */}
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <div className="flex items-center justify-between text-[10px] text-zinc-400 mb-1">
                        <span>不透明度</span>
                        <span className="font-mono text-amber-300">
                          {Math.round((videoConfig.watermarkOpacity ?? 0.48) * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.1}
                        max={0.95}
                        step={0.05}
                        value={videoConfig.watermarkOpacity ?? 0.48}
                        onChange={(e) =>
                          updateVideoConfig({ watermarkOpacity: Number(e.target.value) })
                        }
                        className="w-full"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between text-[10px] text-zinc-400 mb-1">
                        <span>水印缩放</span>
                        <span className="font-mono text-blue-300">
                          {Math.round((videoConfig.watermarkScale ?? 1.0) * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.7}
                        max={1.8}
                        step={0.05}
                        value={videoConfig.watermarkScale ?? 1.0}
                        onChange={(e) =>
                          updateVideoConfig({ watermarkScale: Number(e.target.value) })
                        }
                        className="w-full"
                      />
                    </div>
                  </div>

                  {/* Color Mode + Save/Load Default Creator Template */}
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <div className="flex items-center gap-1.5 text-[10px] text-zinc-400">
                      <span>颜色：</span>
                      <input
                        type="color"
                        value={videoConfig.watermarkColor || "#b91c1c"}
                        onChange={(e) => updateVideoConfig({ watermarkColor: e.target.value })}
                        className="w-5 h-5 rounded bg-transparent cursor-pointer border-0"
                        title="自定义水印颜色"
                      />
                      {videoConfig.watermarkColor ? (
                        <button
                          onClick={() => updateVideoConfig({ watermarkColor: "" })}
                          className="text-zinc-400 hover:text-white underline"
                        >
                          恢复自动配色
                        </button>
                      ) : (
                        <span className="text-zinc-500">跟随主题</span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 pt-1 border-t border-[#232a3d]">
                    <button
                      onClick={() => {
                        saveWatermarkPreset(videoConfig);
                        setHasWmPreset(true);
                        showToast("已保存为默认著作水印模板，新建项目可一键套用！", "success");
                      }}
                      className="flex-1 py-1.5 px-2 rounded bg-[#10141f] hover:bg-[#1e263b] border border-[#2a334a] text-[10px] text-amber-300 flex items-center justify-center gap-1 transition"
                    >
                      <BookmarkCheck className="w-3 h-3" />
                      <span>存为默认</span>
                    </button>
                    <button
                      disabled={!hasWmPreset}
                      onClick={() => {
                        const preset = loadWatermarkPreset();
                        if (preset) {
                          updateVideoConfig({ watermarkEnabled: true, ...preset });
                          showToast("已套用默认著作水印模板", "success");
                        }
                      }}
                      className="flex-1 py-1.5 px-2 rounded bg-[#10141f] hover:bg-[#1e263b] border border-[#2a334a] text-[10px] text-zinc-300 disabled:opacity-35 transition"
                    >
                      套用默认
                    </button>
                    {hasWmPreset && (
                      <button
                        onClick={() => {
                          clearWatermarkPreset();
                          setHasWmPreset(false);
                          showToast("已清除保存的默认水印模板", "info");
                        }}
                        className="py-1.5 px-2 rounded bg-[#10141f] hover:bg-rose-500/20 border border-[#2a334a] text-[10px] text-rose-300 transition"
                        title="清除本地保存的默认水印模板"
                      >
                        清除
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="text-[10px] text-zinc-500 leading-relaxed">
                  开启后可在预览与导出的跟奏视频中添加创作者署名、Logo/印章或全屏防盗斜向暗纹，便于多平台分发保护原创制谱成果。
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </aside>
  );
};
