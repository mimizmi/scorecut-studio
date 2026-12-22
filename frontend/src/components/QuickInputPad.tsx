import React from "react";
import { ChevronLeft, ChevronRight, Link2, Waves } from "lucide-react";
import { FIFTHS_TO_TONIC_PC, getEffectiveMeasureMeta, midiToPitch } from "../engine/musicTheory";
import { useStudioStore } from "../store/useStudioStore";
import type { DurationName } from "../types/project";

const DEGREE_OFFSETS = [0, 2, 4, 5, 7, 9, 11];
const DUR_CHIPS: Array<{ id: DurationName; label: string }> = [
  { id: "whole", label: "全" },
  { id: "half", label: "2分" },
  { id: "quarter", label: "4分" },
  { id: "eighth", label: "8分" },
  { id: "16th", label: "16分" },
];

export const QuickInputPad: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const selection = useStudioStore((s) => s.selection);
  const pendingVolta = useStudioStore((s) => s.pendingVolta);
  const inputOctave = useStudioStore((s) => s.inputOctave);
  const keyboardMode = useStudioStore((s) => s.keyboardMode);
  const activeDuration = useStudioStore((s) => s.activeDuration);
  const activeDots = useStudioStore((s) => s.activeDots);
  const activeAccidental = useStudioStore((s) => s.activeAccidental);

  const setInputOctave = useStudioStore((s) => s.setInputOctave);
  const setKeyboardMode = useStudioStore((s) => s.setKeyboardMode);
  const setActiveDuration = useStudioStore((s) => s.setActiveDuration);
  const setActiveDots = useStudioStore((s) => s.setActiveDots);
  const setActiveAccidental = useStudioStore((s) => s.setActiveAccidental);
  const insertJianpuDegree = useStudioStore((s) => s.insertJianpuDegree);
  const insertRestEvent = useStudioStore((s) => s.insertRestEvent);
  const navigateEvent = useStudioStore((s) => s.navigateEvent);
  const updateSelectedEvent = useStudioStore((s) => s.updateSelectedEvent);
  const addGraceNoteToSelected = useStudioStore((s) => s.addGraceNoteToSelected);
  const toggleMeasureRepeatStart = useStudioStore((s) => s.toggleMeasureRepeatStart);
  const toggleMeasureRepeatEnd = useStudioStore((s) => s.toggleMeasureRepeatEnd);
  const startPendingVolta = useStudioStore((s) => s.startPendingVolta);
  const cancelPendingVolta = useStudioStore((s) => s.cancelPendingVolta);
  const applyVoltaRange = useStudioStore((s) => s.applyVoltaRange);
  const toggleEventIntroParen = useStudioStore((s) => s.toggleEventIntroParen);

  if (!project) return null;

  const selMin = Math.min(
    selection.measureIndex,
    selection.endMeasureIndex ?? selection.measureIndex
  );
  const selMax = Math.max(
    selection.measureIndex,
    selection.endMeasureIndex ?? selection.measureIndex
  );

  const meta = getEffectiveMeasureMeta(project.score, selection.measureIndex);
  const tonicPc =
    project.videoConfig.jianpuMode === "fixed" ? 0 : (FIFTHS_TO_TONIC_PC[meta.keySignature] ?? 0);
  const baseMidi = 60 + (tonicPc > 7 ? tonicPc - 12 : tonicPc);
  const curMeasure = project.score.measures[selection.measureIndex];
  const selectedEv =
    curMeasure?.staves[`${selection.partId}:${selection.staffIndex}`]?.events.find(
      (e) => e.id === selection.eventId
    ) ?? null;

  return (
    <div className="h-11 shrink-0 bg-[#141926] border-t border-[#232b40] px-3 flex items-center justify-between gap-2 overflow-x-auto select-none">
      {/* Left: Navigation + Mode switch + Big Jianpu Degree Buttons */}
      <div className="flex items-center gap-1.5 shrink-0">
        <div className="flex items-center gap-0.5 bg-[#0d1017] rounded-md border border-[#232b40] p-0.5">
          <button
            onClick={() => navigateEvent(-1)}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-[#1e2536]"
            title="上一个音符 (←)"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => navigateEvent(1)}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-[#1e2536]"
            title="下一个音符 (→)"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Keyboard mode badge */}
        <button
          onClick={() => setKeyboardMode(keyboardMode === "jianpu" ? "staff" : "jianpu")}
          className={`px-2 py-1 rounded-md text-[11px] font-medium border whitespace-nowrap transition ${
            keyboardMode === "jianpu"
              ? "bg-blue-600/20 border-blue-500/50 text-blue-300"
              : "bg-emerald-600/20 border-emerald-500/50 text-emerald-300"
          }`}
          title="点击切换键盘输音方式：简谱模式按 1-7 直输音高；五线谱模式按 A-G 输音、1-6 改时值"
        >
          {keyboardMode === "jianpu" ? "键盘: 简谱 1-7" : "键盘: 音名 A-G"}
        </button>

        {/* Octave Pills */}
        <div className="flex items-center bg-[#0d1017] rounded-md border border-[#232b40] p-0.5">
          {(
            [
              { val: -1 as const, label: "低" },
              { val: 0 as const, label: "中" },
              { val: 1 as const, label: "高" },
            ] as const
          ).map((o) => (
            <button
              key={o.val}
              onClick={() => setInputOctave(o.val)}
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition ${
                inputOctave === o.val
                  ? "bg-[#27314a] text-amber-300"
                  : "text-zinc-500 hover:text-zinc-200"
              }`}
              title={`输入八度：${o.label}音区 (+/-)`}
            >
              {o.label}
            </button>
          ))}
        </div>

        {/* Big tactile Jianpu scale buttons 1..7 + 0 */}
        <div className="flex items-center gap-1">
          {([1, 2, 3, 4, 5, 6, 7] as const).map((deg) => {
            const p = midiToPitch(baseMidi + inputOctave * 12 + DEGREE_OFFSETS[deg - 1] + activeAccidental, meta.keySignature < 0);
            return (
              <button
                key={deg}
                onClick={() => insertJianpuDegree(deg, Boolean(selectedEv && selectedEv.type === "rest"))}
                className="w-8 h-8 rounded-md bg-[#1e2538] hover:bg-blue-600/80 border border-[#303a54] hover:border-blue-400 text-zinc-100 flex flex-col items-center justify-center leading-none transition active:scale-95"
                title={`输入 ${deg} (${p.step}${p.alter === 1 ? "#" : p.alter === -1 ? "b" : ""}${p.octave})`}
              >
                <span className="text-[13px] font-bold">{deg}</span>
                <span className="text-[8px] text-zinc-400 mt-0.5">{p.step}{p.alter === 1 ? "#" : p.alter === -1 ? "b" : ""}</span>
              </button>
            );
          })}
          <button
            onClick={insertRestEvent}
            className="w-8 h-8 rounded-md bg-[#1b2030] hover:bg-zinc-600/60 border border-[#2c344a] text-zinc-300 flex flex-col items-center justify-center leading-none transition active:scale-95"
            title="插入休止符 0 (快捷键 0)"
          >
            <span className="text-[13px] font-bold">0</span>
            <span className="text-[8px] text-zinc-500 mt-0.5">休止</span>
          </button>
        </div>

        {/* Sharp / Flat quick toggle */}
        <div className="flex items-center gap-0.5">
          <button
            onClick={() => setActiveAccidental(activeAccidental === -1 ? 0 : -1)}
            className={`w-6 h-7 rounded text-xs font-bold border transition ${
              activeAccidental === -1
                ? "bg-amber-500/25 border-amber-500/50 text-amber-300"
                : "bg-[#1a2030] border-[#293247] text-zinc-300"
            }`}
            title="临时降号 ♭"
          >
            ♭
          </button>
          <button
            onClick={() => setActiveAccidental(activeAccidental === 1 ? 0 : 1)}
            className={`w-6 h-7 rounded text-xs font-bold border transition ${
              activeAccidental === 1
                ? "bg-amber-500/25 border-amber-500/50 text-amber-300"
                : "bg-[#1a2030] border-[#293247] text-zinc-300"
            }`}
            title="临时升号 ♯"
          >
            ♯
          </button>
        </div>
      </div>

      {/* Middle: Duration quick chips */}
      <div className="flex items-center gap-0.5 shrink-0">
        {DUR_CHIPS.map((d) => {
          const active = selectedEv ? selectedEv.duration === d.id : activeDuration === d.id;
          return (
            <button
              key={d.id}
              onClick={() => {
                setActiveDuration(d.id);
                if (selectedEv) updateSelectedEvent((ev) => ({ ...ev, duration: d.id }));
              }}
              className={`px-2 py-1 rounded text-[11px] font-medium transition ${
                active
                  ? "bg-blue-600/30 text-blue-200 border border-blue-500/50"
                  : "text-zinc-400 hover:text-white hover:bg-[#22293e] border border-transparent"
              }`}
            >
              {d.label}
            </button>
          );
        })}
        <button
          onClick={() => {
            const next = (activeDots === 1 ? 0 : 1) as 0 | 1 | 2;
            setActiveDots(next);
            if (selectedEv) updateSelectedEvent((ev) => ({ ...ev, dots: ev.dots === 1 ? 0 : 1 }));
          }}
          className={`px-1.5 py-1 rounded text-[11px] font-bold transition ${
            (selectedEv ? selectedEv.dots > 0 : activeDots > 0)
              ? "bg-blue-600/30 text-blue-200 border border-blue-500/50"
              : "text-zinc-400 hover:text-white hover:bg-[#22293e]"
          }`}
          title="附点 (快捷键 .)"
        >
          ·
        </button>
      </div>

      {/* Right: One-Click Ornaments & Repeat/Volta Quick Markings */}
      <div className="flex items-center gap-1 shrink-0">
        <button
          onClick={() => addGraceNoteToSelected()}
          disabled={!selectedEv || selectedEv.type !== "note"}
          className="px-2 py-1 rounded bg-[#1b2235] hover:bg-[#26304b] border border-[#2c3650] text-[11px] text-zinc-200 disabled:opacity-30 whitespace-nowrap"
          title="为选中音符添加前倚音"
        >
          倚音
        </button>
        <button
          onClick={() =>
            selectedEv &&
            updateSelectedEvent((ev) => ({
              ...ev,
              pitches: ev.pitches.map((p) => ({ ...p, tiedToNext: !p.tiedToNext })),
            }))
          }
          disabled={!selectedEv || selectedEv.type !== "note"}
          className={`p-1.5 rounded border disabled:opacity-30 transition ${
            selectedEv?.pitches[0]?.tiedToNext
              ? "bg-blue-600/30 border-blue-500/50 text-blue-200"
              : "bg-[#1b2235] border-[#2c3650] text-zinc-300 hover:bg-[#26304b]"
          }`}
          title="延音线 Tie (T)"
        >
          <Link2 className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() =>
            selectedEv &&
            updateSelectedEvent((ev) => ({
              ...ev,
              articulation: ev.articulation === "mordent" ? null : "mordent",
            }))
          }
          disabled={!selectedEv || selectedEv.type !== "note"}
          className={`p-1.5 rounded border disabled:opacity-30 transition ${
            selectedEv?.articulation === "mordent"
              ? "bg-amber-500/25 border-amber-500/50 text-amber-300"
              : "bg-[#1b2235] border-[#2c3650] text-zinc-300 hover:bg-[#26304b]"
          }`}
          title="波音 ~"
        >
          <Waves className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() => toggleEventIntroParen("start")}
          className={`px-1.5 py-1 rounded border text-[11px] font-mono font-bold transition ${
            selectedEv?.introParenStart
              ? "bg-blue-600/30 border-blue-500/60 text-blue-200"
              : "bg-[#1b2235] border-[#2c3650] text-zinc-300 hover:bg-[#26304b]"
          }`}
          title="在当前选中音符前加前奏左括号 (（支持同一小节内任意音符位置）"
        >
          (
        </button>
        <button
          onClick={() => toggleEventIntroParen("end")}
          className={`px-1.5 py-1 rounded border text-[11px] font-mono font-bold transition ${
            selectedEv?.introParenEnd
              ? "bg-blue-600/30 border-blue-500/60 text-blue-200"
              : "bg-[#1b2235] border-[#2c3650] text-zinc-300 hover:bg-[#26304b]"
          }`}
          title="在当前选中音符后加前奏右括号 )（支持同一小节内任意音符位置闭合）"
        >
          )
        </button>
        <button
          onClick={() => toggleMeasureRepeatStart(selection.measureIndex)}
          className={`px-1.5 py-1 rounded border text-[11px] font-mono font-bold transition ${
            curMeasure?.repeatStart || curMeasure?.barline === "repeat-start"
              ? "bg-purple-600/30 border-purple-500/60 text-purple-200"
              : "bg-[#1b2235] border-[#2c3650] text-zinc-300 hover:bg-[#26304b]"
          }`}
          title={`第 ${selection.measureIndex + 1} 小节设为反复起点 ||:`}
        >
          ||:
        </button>
        <button
          onClick={() => toggleMeasureRepeatEnd(selection.measureIndex)}
          className={`px-1.5 py-1 rounded border text-[11px] font-mono font-bold transition ${
            curMeasure?.repeatEnd || curMeasure?.barline === "repeat-end"
              ? "bg-purple-600/30 border-purple-500/60 text-purple-200"
              : "bg-[#1b2235] border-[#2c3650] text-zinc-300 hover:bg-[#26304b]"
          }`}
          title={`第 ${selection.measureIndex + 1} 小节设为反复终点 :||`}
        >
          :||
        </button>
        {pendingVolta ? (
          <>
            <button
              onClick={() =>
                applyVoltaRange(
                  pendingVolta.startIdx,
                  selection.measureIndex,
                  pendingVolta.numbers,
                  pendingVolta.openRight,
                  pendingVolta.autoRepeatEnd
                )
              }
              className="px-2 py-1 rounded bg-amber-500 hover:bg-amber-400 text-black text-[11px] font-semibold transition whitespace-nowrap"
              title={`将第 ${Math.min(pendingVolta.startIdx, selection.measureIndex) + 1}–${Math.max(pendingVolta.startIdx, selection.measureIndex) + 1} 小节整段框为 ${pendingVolta.numbers} 房子`}
            >
              设M{selection.measureIndex + 1}为{pendingVolta.numbers}房尾]
            </button>
            <button
              onClick={cancelPendingVolta}
              className="px-1.5 py-1 rounded bg-[#1b2235] hover:bg-rose-600/30 border border-amber-500/40 text-amber-200 text-[11px]"
              title="取消房子起止框选 (Esc)"
            >
              ×
            </button>
          </>
        ) : selMax > selMin ? (
          <>
            <button
              onClick={() => applyVoltaRange(selMin, selMax, "1", false, true)}
              className="px-1.5 py-1 rounded border bg-amber-500/25 border-amber-400/60 text-amber-200 hover:bg-amber-500/40 text-[11px] font-medium transition whitespace-nowrap"
              title={`框住已选 M${selMin + 1}–M${selMax + 1} 设为 1 房子（附末尾 :||）`}
            >
              1房[M{selMin + 1}–{selMax + 1}]
            </button>
            <button
              onClick={() => applyVoltaRange(selMin, selMax, "2", true, false)}
              className="px-1.5 py-1 rounded border bg-amber-500/25 border-amber-400/60 text-amber-200 hover:bg-amber-500/40 text-[11px] font-medium transition whitespace-nowrap"
              title={`框住已选 M${selMin + 1}–M${selMax + 1} 设为 2 房子`}
            >
              2房[M{selMin + 1}–{selMax + 1}]
            </button>
          </>
        ) : (
          <>
            <button
              onClick={() => startPendingVolta(selection.measureIndex, "1", false, true)}
              className={`px-1.5 py-1 rounded border text-[11px] font-medium transition whitespace-nowrap ${
                curMeasure?.ending?.numbers === "1"
                  ? "bg-amber-500/25 border-amber-500/50 text-amber-200"
                  : "bg-[#1b2235] border-[#2c3650] text-zinc-300 hover:bg-[#26304b]"
              }`}
              title="设当前小节为 1 房子开头 [，随后直接点击谱面上的结尾小节即可整段框住"
            >
              1房[
            </button>
            <button
              onClick={() => startPendingVolta(selection.measureIndex, "2", true, false)}
              className={`px-1.5 py-1 rounded border text-[11px] font-medium transition whitespace-nowrap ${
                curMeasure?.ending?.numbers === "2"
                  ? "bg-amber-500/25 border-amber-500/50 text-amber-200"
                  : "bg-[#1b2235] border-[#2c3650] text-zinc-300 hover:bg-[#26304b]"
              }`}
              title="设当前小节为 2 房子开头 [，随后直接点击谱面上的结尾小节即可整段框住"
            >
              2房[
            </button>
          </>
        )}
      </div>
    </div>
  );
};
