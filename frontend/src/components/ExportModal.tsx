import React, { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Download, Film, Loader2, X } from "lucide-react";
import { api } from "../api/client";
import { buildProjectTimeline, formatTimecode } from "../engine/timingEngine";
import { exportProjectVideo, type ExportProgress } from "../engine/videoExporter";
import { useStudioStore } from "../store/useStudioStore";
import type { ExportedVideoItem, VideoResolution } from "../types/project";

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export const ExportModal: React.FC<ExportModalProps> = ({ open, onClose }) => {
  const project = useStudioStore((s) => s.project);
  const updateVideoConfig = useStudioStore((s) => s.updateVideoConfig);
  const stopPlayback = useStudioStore((s) => s.stopPlayback);
  const showToast = useStudioStore((s) => s.showToast);

  const [outputName, setOutputName] = useState("");
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [exporting, setExporting] = useState(false);
  const [history, setHistory] = useState<ExportedVideoItem[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open && project) {
      setOutputName(project.score.title || project.name);
      setProgress(null);
      void api.listExports(project.id).then(setHistory).catch(() => {});
    }
  }, [open, project?.id]);

  const timeline = useMemo(() => {
    if (!project) return null;
    return buildProjectTimeline(project);
  }, [project]);

  if (!open || !project || !timeline) return null;

  const vc = project.videoConfig;
  const estDur = Math.max(1, timeline.totalDurationSec + 0.5);
  const estFrames = Math.ceil(estDur * vc.fps);

  const handleStartExport = async () => {
    stopPlayback();
    setExporting(true);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const result = await exportProjectVideo(
        project,
        outputName.trim() || project.score.title || project.name,
        (p) => setProgress(p),
        ac.signal
      );
      if (result.phase === "done") {
        showToast(`动态曲谱视频导出成功：${result.filename}`, "success");
        const list = await api.listExports(project.id);
        setHistory(list);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setProgress({
        phase: "error",
        frame: 0,
        totalFrames: estFrames,
        percent: 0,
        message: msg,
      });
      showToast(`视频导出失败: ${msg}`, "error");
    } finally {
      setExporting(false);
      abortRef.current = null;
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-[#151924] border border-[#2a3145] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="px-5 py-3.5 border-b border-[#232938] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Film className="w-4 h-4 text-blue-400" />
            <h2 className="text-sm font-semibold text-zinc-100">导出动态跟奏视频 (MP4)</h2>
          </div>
          <button
            onClick={() => {
              if (!exporting) onClose();
            }}
            disabled={exporting}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-[#22283a] disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {/* Export Parameters */}
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <label className="block text-[11px] text-zinc-400 mb-1">导出文件名</label>
              <input
                type="text"
                value={outputName}
                disabled={exporting}
                onChange={(e) => setOutputName(e.target.value)}
                className="w-full bg-[#0e1119] border border-[#2a3145] rounded-md px-3 py-1.5 text-zinc-100"
              />
            </div>

            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">分辨率与画幅</label>
              <select
                value={vc.resolution}
                disabled={exporting}
                onChange={(e) => updateVideoConfig({ resolution: e.target.value as VideoResolution })}
                className="w-full bg-[#0e1119] border border-[#2a3145] rounded-md px-2.5 py-1.5 text-zinc-100"
              >
                <option value="1920x1080">1920 × 1080 (16:9 Full HD)</option>
                <option value="1280x720">1280 × 720 (16:9 HD 快速)</option>
                <option value="1080x1920">1080 × 1920 (9:16 竖屏)</option>
                <option value="2560x1440">2560 × 1440 (2K 超清)</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">帧率 (FPS)</label>
              <select
                value={vc.fps}
                disabled={exporting}
                onChange={(e) => updateVideoConfig({ fps: Number(e.target.value) as 24 | 30 | 60 })}
                className="w-full bg-[#0e1119] border border-[#2a3145] rounded-md px-2.5 py-1.5 text-zinc-100"
              >
                <option value={24}>24 fps (极速)</option>
                <option value={30}>30 fps (推荐平衡)</option>
                <option value={60}>60 fps (丝滑游标)</option>
              </select>
            </div>
          </div>

          {/* Audio Mix Options */}
          <div className="p-3.5 rounded-lg bg-[#10141e] border border-[#252c3f] space-y-2">
            <div className="text-[11px] font-semibold text-zinc-300">音频混音设置</div>
            <div className="text-[11px] text-zinc-400">
              已启用外部音轨：{project.audioTracks.filter((t) => !t.muted).length} /{" "}
              {project.audioTracks.length} 条（自动按时间轴偏移、裁剪、音量与声像混合）
            </div>
            <div className="flex flex-wrap gap-4 pt-1">
              <label className="flex items-center gap-2 cursor-pointer text-zinc-200">
                <input
                  type="checkbox"
                  disabled={exporting}
                  checked={vc.includeScoreSynthInExport}
                  onChange={(e) =>
                    updateVideoConfig({ includeScoreSynthInExport: e.target.checked })
                  }
                  className="accent-blue-500"
                />
                <span>混入曲谱内置钢琴示范音</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer text-zinc-200">
                <input
                  type="checkbox"
                  disabled={exporting}
                  checked={vc.includeMetronomeInExport}
                  onChange={(e) =>
                    updateVideoConfig({ includeMetronomeInExport: e.target.checked })
                  }
                  className="accent-blue-500"
                />
                <span>全程混入节拍器提示音</span>
              </label>
            </div>
            <div className="text-[11px] text-zinc-500">
              预备拍：{vc.countInMeasures > 0 ? `${vc.countInMeasures} 小节（含视觉倒计时与预备拍声）` : "关闭"} · 预计总时长{" "}
              <span className="font-mono text-zinc-300">{formatTimecode(estDur)}</span>（共{" "}
              <span className="font-mono text-zinc-300">{estFrames}</span> 帧 · H.264 / AAC）
            </div>
          </div>

          {/* Live Progress Bar */}
          {progress && (
            <div
              className={`p-3.5 rounded-lg border space-y-2 ${
                progress.phase === "error"
                  ? "bg-rose-500/10 border-rose-500/40"
                  : progress.phase === "done"
                    ? "bg-emerald-500/10 border-emerald-500/40"
                    : "bg-blue-500/10 border-blue-500/40"
              }`}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-medium text-zinc-100">
                  {progress.phase === "done" ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  ) : progress.phase === "error" ? null : (
                    <Loader2 className="w-4 h-4 text-blue-400 animate-spin" />
                  )}
                  <span>{progress.message}</span>
                </div>
                <span className="font-mono text-zinc-300">{progress.percent}%</span>
              </div>
              <div className="h-2 rounded-full bg-[#0c0f16] overflow-hidden">
                <div
                  className={`h-full transition-all duration-150 ${
                    progress.phase === "error"
                      ? "bg-rose-500"
                      : progress.phase === "done"
                        ? "bg-emerald-500"
                        : "bg-blue-500"
                  }`}
                  style={{ width: `${progress.percent}%` }}
                />
              </div>

              {progress.phase === "done" && progress.url && (
                <div className="pt-2 space-y-2.5">
                  <video
                    src={progress.url}
                    controls
                    className="w-full max-h-64 rounded-lg bg-black border border-[#2a3145]"
                  />
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-zinc-400">
                      {progress.filename} ({formatBytes(progress.sizeBytes || 0)})
                    </span>
                    <a
                      href={progress.url}
                      download={progress.filename}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-semibold"
                    >
                      <Download className="w-3.5 h-3.5" /> 下载 MP4 视频
                    </a>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex items-center justify-end gap-2">
            {exporting ? (
              <button
                onClick={handleCancel}
                className="px-4 py-2 rounded-lg bg-rose-600/90 hover:bg-rose-500 text-white font-semibold"
              >
                取消导出
              </button>
            ) : (
              <>
                <button
                  onClick={onClose}
                  className="px-4 py-2 rounded-lg bg-[#202636] hover:bg-[#2a3247] text-zinc-300"
                >
                  关闭
                </button>
                <button
                  onClick={() => void handleStartExport()}
                  className="px-5 py-2 rounded-lg bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white font-semibold shadow-md shadow-blue-600/25 flex items-center gap-1.5"
                >
                  <Film className="w-4 h-4" /> 开始导出 MP4
                </button>
              </>
            )}
          </div>

          {/* Export History */}
          {history.length > 0 && (
            <div className="pt-3 border-t border-[#232938] space-y-2">
              <div className="text-[11px] font-semibold text-zinc-400">
                本项目已导出视频 ({history.length})
              </div>
              <div className="space-y-1.5 max-h-32 overflow-y-auto">
                {history.map((item) => (
                  <div
                    key={item.filename}
                    className="flex items-center justify-between px-3 py-1.5 rounded bg-[#10141e] border border-[#232938]"
                  >
                    <span className="text-zinc-300 truncate">{item.filename}</span>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="text-zinc-500 font-mono text-[10px]">
                        {formatBytes(item.sizeBytes)}
                      </span>
                      <a
                        href={item.url}
                        download={item.filename}
                        className="text-blue-400 hover:text-blue-300 font-medium"
                      >
                        下载
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
