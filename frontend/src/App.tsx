import React, { useEffect, useState } from "react";
import { ExportModal } from "./components/ExportModal";
import { ImportModal } from "./components/ImportModal";
import { InspectorPanel } from "./components/InspectorPanel";
import { NotationToolbar } from "./components/NotationToolbar";
import { PreviewStage } from "./components/PreviewStage";
import { ProjectModal } from "./components/ProjectModal";
import { QuickInputPad } from "./components/QuickInputPad";
import { TimelineDock } from "./components/TimelineDock";
import { TopBar } from "./components/TopBar";
import { keyAlterForStep } from "./engine/musicTheory";
import { useStudioStore } from "./store/useStudioStore";
import type { DurationName, StepName } from "./types/project";

export const App: React.FC = () => {
  const bootstrap = useStudioStore((s) => s.bootstrap);
  const loading = useStudioStore((s) => s.loading);
  const project = useStudioStore((s) => s.project);
  const showQuickPad = useStudioStore((s) => s.showQuickPad);
  const toast = useStudioStore((s) => s.toast);
  const clearToast = useStudioStore((s) => s.clearToast);

  const [projectsOpen, setProjectsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // Global Studio Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      const state = useStudioStore.getState();

      // Save shortcut works anywhere
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void state.saveCurrentProject(false);
        return;
      }

      if (e.key === "Escape") {
        if (state.tapSyncMode) {
          e.preventDefault();
          state.setTapSyncMode(false);
          return;
        }
        if (state.pendingVolta) {
          e.preventDefault();
          state.cancelPendingVolta();
          return;
        }
        if (state.selection.endMeasureIndex !== null && state.selection.endMeasureIndex !== undefined) {
          e.preventDefault();
          state.setSelection({ endMeasureIndex: null });
          return;
        }
      }

      if (inInput || projectsOpen || importOpen || exportOpen) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) state.redo();
        else state.undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        state.redo();
        return;
      }

      if (e.code === "Space") {
        e.preventDefault();
        if (e.shiftKey) {
          void state.playFromSelectedMeasure();
        } else {
          void state.togglePlay();
        }
        return;
      }

      const key = e.key.toLowerCase();
      if (key === "k" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (state.tapSyncMode) {
          e.preventDefault();
          state.tapMeasureSyncAnchor();
          return;
        }
      }
      if (key === "v") {
        state.setToolMode("select");
      } else if (key === "n") {
        state.setToolMode("insert-note");
      } else if (key === "r") {
        if (state.toolMode === "insert-note") state.insertRestEvent();
        else state.setToolMode("insert-rest");
      } else if (key === "0") {
        state.insertRestEvent();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        state.navigateEvent(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        state.navigateEvent(1);
      } else if (["+", "="].includes(e.key) && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        state.setInputOctave(Math.min(1, state.inputOctave + 1) as -1 | 0 | 1);
      } else if (e.key === "-" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        state.setInputOctave(Math.max(-1, state.inputOctave - 1) as -1 | 0 | 1);
      } else if (
        state.keyboardMode === "jianpu" &&
        ["1", "2", "3", "4", "5", "6", "7"].includes(key) &&
        !e.altKey &&
        !e.ctrlKey &&
        !e.metaKey
      ) {
        e.preventDefault();
        const deg = Number(key) as 1 | 2 | 3 | 4 | 5 | 6 | 7;
        const m = state.project?.score.measures[state.selection.measureIndex];
        const skey = `${state.selection.partId}:${state.selection.staffIndex}`;
        const curEv = m?.staves[skey]?.events.find((ev) => ev.id === state.selection.eventId);
        state.insertJianpuDegree(deg, Boolean(curEv && curEv.type === "rest"));
      } else if (
        ["1", "2", "3", "4", "5", "6"].includes(key) &&
        (state.keyboardMode === "staff" || e.altKey) &&
        !e.ctrlKey &&
        !e.metaKey
      ) {
        e.preventDefault();
        const map: Record<string, DurationName> = {
          "1": "whole",
          "2": "half",
          "3": "quarter",
          "4": "eighth",
          "5": "16th",
          "6": "32nd",
        };
        const d = map[key];
        state.setActiveDuration(d);
        if (state.toolMode === "select" && state.selection.eventId) {
          state.updateSelectedEvent((ev) => ({ ...ev, duration: d }));
        }
      } else if (key === ".") {
        const nextDot = state.activeDots === 1 ? 0 : 1;
        state.setActiveDots(nextDot);
        if (state.toolMode === "select" && state.selection.eventId) {
          state.updateSelectedEvent((ev) => ({ ...ev, dots: ev.dots === 1 ? 0 : 1 }));
        }
      } else if (key === "t") {
        state.updateSelectedEvent((ev) =>
          ev.type === "note"
            ? { ...ev, pitches: ev.pitches.map((p) => ({ ...p, tiedToNext: !p.tiedToNext })) }
            : ev
        );
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        state.shiftSelectedPitch(e.shiftKey ? 12 : 1);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        state.shiftSelectedPitch(e.shiftKey ? -12 : -1);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        state.deleteSelectedEvent();
      } else if (["a", "b", "c", "d", "e", "f", "g"].includes(key) && !e.ctrlKey && !e.metaKey) {
        const step = key.toUpperCase() as StepName;
        const proj = state.project;
        if (!proj) return;
        const octave = state.selection.staffIndex === 1 ? 3 : 4;
        const alter =
          state.activeAccidental !== 0
            ? state.activeAccidental
            : keyAlterForStep(proj.score.defaultKeySignature, step);
        state.insertNoteByPitch({ step, octave, alter }, e.shiftKey);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [projectsOpen, importOpen, exportOpen]);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0e1015] text-zinc-100 overflow-hidden">
      <TopBar
        onOpenProjects={() => setProjectsOpen(true)}
        onOpenImport={() => setImportOpen(true)}
        onOpenExport={() => setExportOpen(true)}
      />

      {loading && !project ? (
        <div className="flex-1 flex items-center justify-center text-zinc-400 text-sm">
          正在启动 ScoreCut Studio 谱影剪辑工作台...
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col">
          {/* Upper Workspace: Score Editor + Right Inspector */}
          <div className="flex-1 min-h-0 flex overflow-hidden">
            <div className="flex-1 min-w-0 min-h-0 flex flex-col">
              <NotationToolbar />
              <PreviewStage />
              {showQuickPad && <QuickInputPad />}
            </div>
            <InspectorPanel />
          </div>

          {/* Bottom Multi-Track Timeline */}
          <TimelineDock />
        </div>
      )}

      {/* Modals */}
      <ProjectModal open={projectsOpen} onClose={() => setProjectsOpen(false)} />
      <ImportModal open={importOpen} onClose={() => setImportOpen(false)} />
      <ExportModal open={exportOpen} onClose={() => setExportOpen(false)} />

      {/* Toast Notification */}
      {toast && (
        <div
          onClick={clearToast}
          className={`fixed bottom-[282px] left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-lg text-xs font-medium shadow-xl border cursor-pointer transition ${
            toast.type === "error"
              ? "bg-rose-950/95 border-rose-500/50 text-rose-100"
              : toast.type === "success"
                ? "bg-emerald-950/95 border-emerald-500/50 text-emerald-100"
                : "bg-[#1a2030]/95 border-blue-500/40 text-zinc-100"
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
};

export default App;
