import React from "react";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Copy,
  Keyboard,
  Link2,
  MousePointer2,
  Music,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useStudioStore } from "../store/useStudioStore";
import type { DurationName } from "../types/project";

const DURATIONS: Array<{ id: DurationName; label: string; short: string; keyHint: string }> = [
  { id: "whole", label: "全音符", short: "全", keyHint: "1" },
  { id: "half", label: "二分音符", short: "2分", keyHint: "2" },
  { id: "quarter", label: "四分音符", short: "4分", keyHint: "3" },
  { id: "eighth", label: "八分音符", short: "8分", keyHint: "4" },
  { id: "16th", label: "十六分音符", short: "16分", keyHint: "5" },
  { id: "32nd", label: "三十二分音符", short: "32分", keyHint: "6" },
];

export const NotationToolbar: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const toolMode = useStudioStore((s) => s.toolMode);
  const keyboardMode = useStudioStore((s) => s.keyboardMode);
  const showQuickPad = useStudioStore((s) => s.showQuickPad);
  const showRefOverlay = useStudioStore((s) => s.showRefOverlay);
  const activeDuration = useStudioStore((s) => s.activeDuration);
  const activeDots = useStudioStore((s) => s.activeDots);
  const activeAccidental = useStudioStore((s) => s.activeAccidental);
  const selection = useStudioStore((s) => s.selection);

  const setToolMode = useStudioStore((s) => s.setToolMode);
  const setShowQuickPad = useStudioStore((s) => s.setShowQuickPad);
  const setShowRefOverlay = useStudioStore((s) => s.setShowRefOverlay);
  const setActiveDuration = useStudioStore((s) => s.setActiveDuration);
  const setActiveDots = useStudioStore((s) => s.setActiveDots);
  const setActiveAccidental = useStudioStore((s) => s.setActiveAccidental);
  const updateSelectedEvent = useStudioStore((s) => s.updateSelectedEvent);
  const shiftSelectedPitch = useStudioStore((s) => s.shiftSelectedPitch);
  const deleteSelectedEvent = useStudioStore((s) => s.deleteSelectedEvent);
  const addMeasure = useStudioStore((s) => s.addMeasure);
  const duplicateMeasure = useStudioStore((s) => s.duplicateMeasure);
  const deleteMeasure = useStudioStore((s) => s.deleteMeasure);
  const autoFillMeasureRests = useStudioStore((s) => s.autoFillMeasureRests);

  const selectedEvent = React.useMemo(() => {
    if (!project || !selection.eventId) return null;
    const m = project.score.measures[selection.measureIndex];
    return (
      m?.staves[`${selection.partId}:${selection.staffIndex}`]?.events.find(
        (e) => e.id === selection.eventId
      ) ?? null
    );
  }, [project, selection]);

  const handleSelectDuration = (dur: DurationName) => {
    setActiveDuration(dur);
    if (toolMode === "select" && selectedEvent) {
      updateSelectedEvent((ev) => ({ ...ev, duration: dur }));
    }
  };

  const handleToggleDot = () => {
    const nextDot = (activeDots === 1 ? 0 : 1) as 0 | 1 | 2;
    setActiveDots(nextDot);
    if (toolMode === "select" && selectedEvent) {
      updateSelectedEvent((ev) => ({ ...ev, dots: ev.dots === 1 ? 0 : 1 }));
    }
  };

  const handleAccidental = (acc: -1 | 0 | 1) => {
    const next = activeAccidental === acc ? 0 : acc;
    setActiveAccidental(next);
    if (toolMode === "select" && selectedEvent && selectedEvent.type === "note") {
      updateSelectedEvent((ev) => ({
        ...ev,
        pitches: ev.pitches.map((p) => ({ ...p, alter: acc })),
      }));
    }
  };

  const handleToggleTie = () => {
    if (!selectedEvent || selectedEvent.type !== "note") return;
    updateSelectedEvent((ev) => ({
      ...ev,
      pitches: ev.pitches.map((p) => ({ ...p, tiedToNext: !p.tiedToNext })),
    }));
  };

  const isTied = Boolean(selectedEvent?.pitches[0]?.tiedToNext);
  const hasRefImages = Boolean(project?.referenceImages && project.referenceImages.length > 0);

  return (
    <div className="h-10 shrink-0 bg-[#151924] border-b border-[#232938] px-3 flex items-center justify-between gap-2 overflow-x-auto select-none">
      <div className="flex items-center gap-1.5 shrink-0 whitespace-nowrap">
        {/* Tool Modes */}
        <div className="flex items-center bg-[#0d1017] p-0.5 rounded-md border border-[#232938] shrink-0">
          <button
            onClick={() => setToolMode("select")}
            className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium whitespace-nowrap transition ${
              toolMode === "select"
                ? "bg-blue-600/90 text-white"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
            title="选择与编辑模式 (V)"
          >
            <MousePointer2 className="w-3 h-3 shrink-0" />
            选择
          </button>
          <button
            onClick={() => setToolMode("insert-note")}
            className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium whitespace-nowrap transition ${
              toolMode === "insert-note"
                ? "bg-blue-600/90 text-white"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
            title="谱面点击录音符 (N)，按住 Shift 点击可叠加和弦音"
          >
            <Music className="w-3 h-3 shrink-0" />
            录音符
          </button>
          <button
            onClick={() => setToolMode("insert-rest")}
            className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium whitespace-nowrap transition ${
              toolMode === "insert-rest"
                ? "bg-blue-600/90 text-white"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
            title="谱面点击录休止符 (R)"
          >
            休止
          </button>
        </div>

        <div className="w-px h-5 bg-[#252b3b] mx-0.5 shrink-0" />

        {/* Durations */}
        <div className="flex items-center gap-0.5 shrink-0">
          {DURATIONS.map((d) => {
            const active =
              toolMode === "select" && selectedEvent
                ? selectedEvent.duration === d.id
                : activeDuration === d.id;
            return (
              <button
                key={d.id}
                onClick={() => handleSelectDuration(d.id)}
                className={`px-1.5 py-1 rounded text-[11px] font-medium whitespace-nowrap transition ${
                  active
                    ? "bg-blue-600/25 text-blue-300 border border-blue-500/50"
                    : "text-zinc-400 hover:text-zinc-100 hover:bg-[#202636] border border-transparent"
                }`}
                title={`${d.label} (${keyboardMode === "jianpu" ? "Alt+" : ""}${d.keyHint})`}
              >
                {d.short}
              </button>
            );
          })}
          <button
            onClick={handleToggleDot}
            className={`px-1.5 py-1 rounded text-[11px] font-bold whitespace-nowrap transition ${
              (toolMode === "select" && selectedEvent ? selectedEvent.dots > 0 : activeDots > 0)
                ? "bg-blue-600/25 text-blue-300 border border-blue-500/50"
                : "text-zinc-400 hover:text-zinc-100 hover:bg-[#202636] border border-transparent"
            }`}
            title="附点 (快捷键 .)"
          >
            附点·
          </button>
        </div>

        <div className="w-px h-5 bg-[#252b3b] mx-0.5 shrink-0" />

        {/* Accidentals & Pitch nudge */}
        <div className="flex items-center gap-0.5 shrink-0">
          {(
            [
              { val: -1 as const, sym: "♭", title: "降号" },
              { val: 0 as const, sym: "♮", title: "还原号" },
              { val: 1 as const, sym: "♯", title: "升号" },
            ] as const
          ).map((a) => (
            <button
              key={a.val}
              onClick={() => handleAccidental(a.val)}
              className={`w-6 h-6 rounded text-xs font-bold flex items-center justify-center shrink-0 transition ${
                activeAccidental === a.val && a.val !== 0
                  ? "bg-amber-500/25 text-amber-300 border border-amber-500/50"
                  : "text-zinc-300 hover:bg-[#202636]"
              }`}
              title={a.title}
            >
              {a.sym}
            </button>
          ))}

          <button
            onClick={() => shiftSelectedPitch(1)}
            disabled={!selectedEvent || selectedEvent.type !== "note"}
            className="p-1 rounded text-zinc-300 hover:bg-[#202636] disabled:opacity-30 shrink-0"
            title="升高半音 (↑)"
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => shiftSelectedPitch(-1)}
            disabled={!selectedEvent || selectedEvent.type !== "note"}
            className="p-1 rounded text-zinc-300 hover:bg-[#202636] disabled:opacity-30 shrink-0"
            title="降低半音 (↓)"
          >
            <ArrowDown className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={handleToggleTie}
            disabled={!selectedEvent || selectedEvent.type !== "note"}
            className={`p-1 rounded transition disabled:opacity-30 shrink-0 ${
              isTied ? "bg-blue-600/30 text-blue-300" : "text-zinc-300 hover:bg-[#202636]"
            }`}
            title="延音线 Tie (T)"
          >
            <Link2 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={deleteSelectedEvent}
            disabled={!selectedEvent}
            className="p-1 rounded text-zinc-400 hover:text-rose-400 hover:bg-rose-500/10 disabled:opacity-30 shrink-0"
            title="删除选中音符 (Delete)"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="w-px h-5 bg-[#252b3b] mx-0.5 shrink-0" />

        {/* Measure Quick Actions */}
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            onClick={() => addMeasure(selection.measureIndex)}
            className="flex items-center gap-1 px-1.5 py-1 rounded text-[11px] text-zinc-300 hover:text-white hover:bg-[#202636] whitespace-nowrap transition"
            title="在当前小节后插入新小节"
          >
            <Plus className="w-3 h-3 text-emerald-400 shrink-0" />
            加小节
          </button>
          <button
            onClick={() => duplicateMeasure(selection.measureIndex)}
            className="flex items-center gap-1 px-1.5 py-1 rounded text-[11px] text-zinc-300 hover:text-white hover:bg-[#202636] whitespace-nowrap transition"
            title="复制当前小节"
          >
            <Copy className="w-3 h-3 text-blue-400 shrink-0" />
            复制
          </button>
          <button
            onClick={() => autoFillMeasureRests(selection.measureIndex)}
            className="flex items-center gap-1 px-1.5 py-1 rounded text-[11px] text-zinc-300 hover:text-white hover:bg-[#202636] whitespace-nowrap transition"
            title="自动补齐当前小节剩余拍休止符"
          >
            <Sparkles className="w-3 h-3 text-amber-400 shrink-0" />
            补齐拍数
          </button>
          <button
            onClick={() => deleteMeasure(selection.measureIndex)}
            className="px-1.5 py-1 rounded text-[11px] text-zinc-400 hover:text-rose-400 hover:bg-rose-500/10 whitespace-nowrap transition"
            title="删除当前小节"
          >
            删小节
          </button>
        </div>
      </div>

      {/* Right: Quick Pad & Side-by-Side Original Sheet Comparison Toggle */}
      <div className="flex items-center gap-1.5 shrink-0 whitespace-nowrap">
        {hasRefImages && (
          <button
            onClick={() => setShowRefOverlay(!showRefOverlay)}
            className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium border transition ${
              showRefOverlay
                ? "bg-amber-500/20 border-amber-500/50 text-amber-200"
                : "bg-[#1b2131] border-[#2a334a] text-zinc-300 hover:text-white"
            }`}
            title="并排显示上传的原谱图片方便核对修改"
          >
            <BookOpen className="w-3 h-3" />
            对照原谱
          </button>
        )}
        <button
          onClick={() => setShowQuickPad(!showQuickPad)}
          className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium border transition ${
            showQuickPad
              ? "bg-blue-600/20 border-blue-500/50 text-blue-200"
              : "bg-[#1b2131] border-[#2a334a] text-zinc-400 hover:text-white"
          }`}
          title="显示/隐藏底部简谱快捷输音与反复标记栏"
        >
          <Keyboard className="w-3 h-3" />
          快捷盘
        </button>
      </div>
    </div>
  );
};
