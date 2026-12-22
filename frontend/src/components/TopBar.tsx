import React, { useEffect, useState } from "react";
import {
  ArrowUpCircle,
  Download,
  FileAudio,
  FolderOpen,
  Film,
  Music2,
  Redo2,
  Save,
  Sparkles,
  Undo2,
  Upload,
} from "lucide-react";
import { useStudioStore } from "../store/useStudioStore";
import type { UpdaterState } from "../types/electron";
import type { ViewMode } from "../types/project";
import { UpdateModal } from "./UpdateModal";

interface TopBarProps {
  onOpenProjects: () => void;
  onOpenImport: () => void;
  onOpenExport: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  onOpenProjects,
  onOpenImport,
  onOpenExport,
}) => {
  const project = useStudioStore((s) => s.project);
  const isDirty = useStudioStore((s) => s.isDirty);
  const isSaving = useStudioStore((s) => s.isSaving);
  const pastLen = useStudioStore((s) => s.past.length);
  const futureLen = useStudioStore((s) => s.future.length);
  const saveCurrentProject = useStudioStore((s) => s.saveCurrentProject);
  const undo = useStudioStore((s) => s.undo);
  const redo = useStudioStore((s) => s.redo);
  const updateVideoConfig = useStudioStore((s) => s.updateVideoConfig);
  const setKeyboardMode = useStudioStore((s) => s.setKeyboardMode);
  const [showScoreExportMenu, setShowScoreExportMenu] = useState(false);
  const [updateOpen, setUpdateOpen] = useState(false);
  const [updaterState, setUpdaterState] = useState<UpdaterState | null>(null);

  useEffect(() => {
    const bridge = window.scorecutUpdater;
    if (!bridge?.isDesktop) return;
    void bridge.getState().then(setUpdaterState);
    return bridge.onState(setUpdaterState);
  }, []);

  const viewMode = project?.videoConfig.viewMode ?? "staff-jianpu";
  const viewOptions: Array<{ id: ViewMode; label: string }> = [
    { id: "staff", label: "五线谱" },
    { id: "staff-jianpu", label: "五线谱 + 简谱" },
    { id: "jianpu", label: "纯简谱" },
  ];

  return (
    <header className="h-13 shrink-0 bg-[#13161f] border-b border-[#232938] px-3 flex items-center justify-between gap-3 select-none z-20">
      {/* Left: Brand & Project */}
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="flex items-center gap-2 pr-2 border-r border-[#252b3b]">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center shadow-sm shadow-blue-500/30">
            <Music2 className="w-4 h-4 text-white" />
          </div>
          <div className="leading-tight hidden sm:block">
            <div className="text-[13px] font-bold tracking-tight text-zinc-100">ScoreCut</div>
            <div className="text-[10px] text-zinc-400">谱影剪辑台</div>
          </div>
        </div>

        <button
          onClick={onOpenProjects}
          className="flex items-center gap-2 px-2.5 py-1.5 rounded-md bg-[#1a1f2d] hover:bg-[#22283a] border border-[#2a3145] text-xs text-zinc-200 transition min-w-0 max-w-[220px]"
          title="切换或管理项目"
        >
          <FolderOpen className="w-3.5 h-3.5 text-blue-400 shrink-0" />
          <span className="truncate font-medium">{project?.name ?? "加载中..."}</span>
          {isDirty && (
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" title="有未保存修改" />
          )}
        </button>

        <button
          onClick={() => void saveCurrentProject(false)}
          disabled={!project || isSaving}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs text-zinc-300 hover:text-white hover:bg-[#22283a] disabled:opacity-40 transition"
          title="保存项目 (Ctrl+S)"
        >
          <Save className="w-3.5 h-3.5" />
          <span className="hidden md:inline">{isSaving ? "保存中..." : "保存"}</span>
        </button>

        <div className="flex items-center gap-0.5 pl-1 border-l border-[#252b3b]">
          <button
            onClick={undo}
            disabled={pastLen === 0}
            className="p-1.5 rounded-md text-zinc-300 hover:text-white hover:bg-[#22283a] disabled:opacity-30 transition"
            title="撤销 (Ctrl+Z)"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={redo}
            disabled={futureLen === 0}
            className="p-1.5 rounded-md text-zinc-300 hover:text-white hover:bg-[#22283a] disabled:opacity-30 transition"
            title="重做 (Ctrl+Y)"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Center: Notation View Mode Switcher */}
      <div className="flex items-center bg-[#0d1017] p-0.5 rounded-lg border border-[#232938] shrink-0">
        {viewOptions.map((opt) => (
          <button
            key={opt.id}
            onClick={() => {
              const isMultiRow = Boolean(
                project && (project.score.parts.length > 1 || project.score.parts.some((p) => p.clef === "grand"))
              );
              const idealRows =
                opt.id === "jianpu"
                  ? isMultiRow
                    ? 2
                    : 4
                  : isMultiRow
                    ? 2
                    : 3;
              updateVideoConfig({ viewMode: opt.id, systemsPerPage: idealRows });
              if (opt.id === "jianpu") setKeyboardMode("jianpu");
            }}
            className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition ${
              viewMode === opt.id
                ? "bg-blue-600 text-white shadow-sm"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {/* Right: Update Badge (Desktop) / Import / Score Export / Video Export CTA */}
      <div className="flex items-center gap-2 shrink-0">
        {updaterState && (
          <button
            onClick={() => setUpdateOpen(true)}
            className={`flex items-center gap-1 px-2 py-1.5 rounded-md border text-[11px] font-mono whitespace-nowrap transition ${
              updaterState.status === "downloaded"
                ? "bg-emerald-600/25 border-emerald-400/70 text-emerald-200 animate-pulse"
                : updaterState.status === "available" || updaterState.status === "downloading"
                  ? "bg-amber-500/20 border-amber-400/60 text-amber-200"
                  : "bg-[#1a1f2d] border-[#2a3145] text-zinc-400 hover:text-zinc-200"
            }`}
            title="查看版本信息或检查 GitHub 自动更新"
          >
            {(updaterState.status === "available" ||
              updaterState.status === "downloaded" ||
              updaterState.status === "downloading") && (
              <ArrowUpCircle className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>
              {updaterState.status === "downloaded"
                ? `可安装 v${updaterState.latestVersion}`
                : updaterState.status === "downloading"
                  ? `${updaterState.progress.toFixed(0)}%`
                  : updaterState.status === "available"
                    ? `新版本 v${updaterState.latestVersion}`
                    : `v${updaterState.version}`}
            </span>
          </button>
        )}

        <button
          onClick={onOpenImport}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1c2334] hover:bg-[#252e45] border border-blue-500/30 text-xs font-medium text-blue-200 whitespace-nowrap transition"
        >
          <Sparkles className="w-3.5 h-3.5 text-blue-400 shrink-0" />
          <span>上传 / 识别曲谱</span>
        </button>

        <div className="relative">
          <button
            onClick={() => setShowScoreExportMenu((v) => !v)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#1a1f2d] hover:bg-[#232a3d] border border-[#2a3145] text-xs text-zinc-300 whitespace-nowrap transition"
            title="导出乐谱文件"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden lg:inline">乐谱导出</span>
          </button>
          {showScoreExportMenu && project && (
            <>
              <div
                className="fixed inset-0 z-30"
                onClick={() => setShowScoreExportMenu(false)}
              />
              <div className="absolute right-0 mt-1.5 w-44 rounded-lg bg-[#181c27] border border-[#2c3448] shadow-xl py-1 z-40">
                <a
                  href={`/api/projects/${project.id}/export/musicxml`}
                  download={`${project.score.title || project.id}.musicxml`}
                  onClick={() => setShowScoreExportMenu(false)}
                  className="flex items-center gap-2 px-3 py-2 text-xs text-zinc-200 hover:bg-[#232a3d]"
                >
                  <Upload className="w-3.5 h-3.5 rotate-180 text-blue-400" />
                  导出 MusicXML (.musicxml)
                </a>
                <a
                  href={`/api/projects/${project.id}/export/midi`}
                  download={`${project.score.title || project.id}.mid`}
                  onClick={() => setShowScoreExportMenu(false)}
                  className="flex items-center gap-2 px-3 py-2 text-xs text-zinc-200 hover:bg-[#232a3d]"
                >
                  <FileAudio className="w-3.5 h-3.5 text-emerald-400" />
                  导出 MIDI (.mid)
                </a>
              </div>
            </>
          )}
        </div>

        <button
          onClick={onOpenExport}
          className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-xs font-semibold text-white shadow-md shadow-blue-600/25 whitespace-nowrap transition"
        >
          <Film className="w-3.5 h-3.5 shrink-0" />
          <span>导出跟奏视频</span>
        </button>
      </div>

      <UpdateModal
        open={updateOpen}
        onClose={() => setUpdateOpen(false)}
        state={updaterState}
        onCheck={() => void window.scorecutUpdater?.check()}
        onDownload={() => void window.scorecutUpdater?.download()}
        onInstall={() => void window.scorecutUpdater?.install()}
        onOpenReleases={() => void window.scorecutUpdater?.openReleases()}
      />
    </header>
  );
};
