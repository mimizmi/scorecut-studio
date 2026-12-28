import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Film,
  ImagePlus,
  Loader2,
  Magnet,
  ShieldCheck,
  X,
} from "lucide-react";
import { api } from "../api/client";
import {
  buildProjectTimeline,
  diagnoseAudioScoreSync,
  formatTimecode,
} from "../engine/timingEngine";
import { exportProjectVideo, type ExportProgress } from "../engine/videoExporter";
import { useStudioStore } from "../store/useStudioStore";
import type {
  ExportedVideoItem,
  VideoResolution,
  WatermarkPosition,
  WatermarkStyle,
} from "../types/project";
import {
  imageFileToWatermarkDataUrl,
  loadWatermarkPreset,
  saveWatermarkPreset,
} from "../utils/watermarkPreset";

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
  const syncTempoAndStartToTrack = useStudioStore((s) => s.syncTempoAndStartToTrack);
  const autoAlignScoreToTrack = useStudioStore((s) => s.autoAlignScoreToTrack);
  const stopPlayback = useStudioStore((s) => s.stopPlayback);
  const showToast = useStudioStore((s) => s.showToast);

  const [outputName, setOutputName] = useState("");
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [exporting, setExporting] = useState(false);
  const [history, setHistory] = useState<ExportedVideoItem[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const wmUploadRef = useRef<HTMLInputElement | null>(null);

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
  const syncDiag = diagnoseAudioScoreSync(project, timeline);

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

          {/* Pre-Export Audio-Score Rhythm Sync Health Check */}
          {syncDiag && (
            <div
              className={`p-3.5 rounded-lg border space-y-2 ${
                syncDiag.needsSync
                  ? "bg-amber-500/10 border-amber-500/40"
                  : "bg-emerald-500/10 border-emerald-500/30"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold">
                  {syncDiag.needsSync ? (
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  )}
                  <span className={syncDiag.needsSync ? "text-amber-200" : "text-emerald-200"}>
                    {syncDiag.needsSync ? "导出前音画节奏同步提醒" : "音画节奏已同步检查通过"}
                  </span>
                </div>
                <span className="text-[11px] font-mono text-zinc-400">
                  曲谱 ♩={syncDiag.scoreTempo} · 音轨 ♩={syncDiag.resolvedBpm}
                </span>
              </div>
              <div className="text-[11px] text-zinc-300">
                {syncDiag.reason}
                {syncDiag.needsSync && " —— 建议先执行下方一键同步或回到底部「实听打拍 (K)」校准后再导出 MP4。"}
              </div>
              {syncDiag.needsSync && !exporting && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <button
                    onClick={() => syncTempoAndStartToTrack(syncDiag.track.id)}
                    className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-medium transition"
                  >
                    一键匹配音轨速度与起音点 (♩={syncDiag.resolvedBpm})
                  </button>
                  <button
                    onClick={() => autoAlignScoreToTrack(syncDiag.track.id)}
                    className="px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 text-black text-[11px] font-semibold flex items-center gap-1 transition"
                  >
                    <Magnet className="w-3 h-3" />
                    按实播曲式逐小节对齐拍点
                  </button>
                </div>
              )}
            </div>
          )}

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

          {/* Authorship & Copyright Watermark Quick Setup for Video Distribution */}
          <div className="p-3.5 rounded-lg bg-[#10141e] border border-[#252c3f] space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-200">
                <ShieldCheck className="w-3.5 h-3.5 text-amber-400" />
                <span>著作水印与防盗分发设置</span>
              </div>
              <label className="flex items-center gap-1.5 cursor-pointer text-amber-300 font-medium">
                <input
                  type="checkbox"
                  disabled={exporting}
                  checked={Boolean(vc.watermarkEnabled)}
                  onChange={(e) => {
                    const nextOn = e.target.checked;
                    if (nextOn && !(vc.watermarkText ?? "").trim() && !vc.watermarkImage) {
                      const saved = loadWatermarkPreset();
                      if (saved && (saved.watermarkText || saved.watermarkImage)) {
                        updateVideoConfig({ watermarkEnabled: true, ...saved });
                        return;
                      }
                      const autoText = project.score.composer?.trim()
                        ? `© ${project.score.composer.trim()} · 原创制谱`
                        : `© ${project.score.title || project.name} · 原创跟奏谱`;
                      updateVideoConfig({
                        watermarkEnabled: true,
                        watermarkText: autoText,
                        watermarkStyle: vc.watermarkStyle ?? "badge",
                        watermarkPosition: vc.watermarkPosition ?? "bottom-right",
                        watermarkOpacity: vc.watermarkOpacity ?? 0.55,
                      });
                      return;
                    }
                    updateVideoConfig({ watermarkEnabled: nextOn });
                  }}
                  className="accent-amber-500"
                />
                <span>附带著作水印</span>
              </label>
            </div>

            {vc.watermarkEnabled ? (
              <div className="space-y-2.5 pt-0.5">
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[10px] text-zinc-400 mb-1">署名主文案</label>
                    <input
                      type="text"
                      disabled={exporting}
                      placeholder="如：© 创作者名称 · 原创制谱"
                      value={vc.watermarkText ?? ""}
                      onChange={(e) => updateVideoConfig({ watermarkText: e.target.value })}
                      className="w-full bg-[#0e1119] border border-[#2a3145] rounded px-2.5 py-1 text-zinc-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-zinc-400 mb-1">副文案 / 平台账号（可选）</label>
                    <input
                      type="text"
                      disabled={exporting}
                      placeholder="如：B站/抖音同名 · 禁止盗用"
                      value={vc.watermarkSubtext ?? ""}
                      onChange={(e) => updateVideoConfig({ watermarkSubtext: e.target.value })}
                      className="w-full bg-[#0e1119] border border-[#2a3145] rounded px-2.5 py-1 text-zinc-100"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[10px] text-zinc-400 mb-1">水印样式</label>
                    <select
                      disabled={exporting}
                      value={vc.watermarkStyle ?? "badge"}
                      onChange={(e) =>
                        updateVideoConfig({ watermarkStyle: e.target.value as WatermarkStyle })
                      }
                      className="w-full bg-[#0e1119] border border-[#2a3145] rounded px-2 py-1 text-zinc-100"
                    >
                      <option value="badge">胶囊角标</option>
                      <option value="subtle">极简压印</option>
                      <option value="seal">国风朱印</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] text-zinc-400 mb-1">展示位置</label>
                    <select
                      disabled={exporting}
                      value={vc.watermarkPosition ?? "bottom-right"}
                      onChange={(e) =>
                        updateVideoConfig({
                          watermarkPosition: e.target.value as WatermarkPosition,
                        })
                      }
                      className="w-full bg-[#0e1119] border border-[#2a3145] rounded px-2 py-1 text-zinc-100"
                    >
                      <option value="bottom-right">画面右下角</option>
                      <option value="bottom-left">画面左下角</option>
                      <option value="top-right">画面右上角</option>
                      <option value="top-left">画面左上角</option>
                      <option value="center">画面正中央</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] text-zinc-400 mb-1">
                      不透明度 ({Math.round((vc.watermarkOpacity ?? 0.48) * 100)}%)
                    </label>
                    <input
                      type="range"
                      disabled={exporting}
                      min={0.1}
                      max={0.95}
                      step={0.05}
                      value={vc.watermarkOpacity ?? 0.48}
                      onChange={(e) =>
                        updateVideoConfig({ watermarkOpacity: Number(e.target.value) })
                      }
                      className="w-full mt-1.5"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <label className="flex items-center gap-2 cursor-pointer text-zinc-300">
                    <input
                      type="checkbox"
                      disabled={exporting}
                      checked={Boolean(vc.watermarkTiled)}
                      onChange={(e) => updateVideoConfig({ watermarkTiled: e.target.checked })}
                      className="accent-amber-500"
                    />
                    <span>同时叠加全屏防盗斜向暗纹</span>
                  </label>

                  <div className="flex items-center gap-2">
                    <input
                      ref={wmUploadRef}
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
                          showToast("已设置水印图标", "success");
                        } catch (err) {
                          showToast(
                            `图标读取失败: ${err instanceof Error ? err.message : String(err)}`,
                            "error"
                          );
                        }
                      }}
                    />
                    {vc.watermarkImage ? (
                      <button
                        disabled={exporting}
                        onClick={() => updateVideoConfig({ watermarkImage: null })}
                        className="px-2 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-[11px]"
                      >
                        移除水印图标
                      </button>
                    ) : (
                      <button
                        disabled={exporting}
                        onClick={() => wmUploadRef.current?.click()}
                        className="px-2 py-0.5 rounded bg-[#1b2234] hover:bg-[#252f47] text-zinc-200 text-[11px] flex items-center gap-1"
                      >
                        <ImagePlus className="w-3 h-3 text-amber-400" />
                        <span>加图标/印章</span>
                      </button>
                    )}
                    <button
                      disabled={exporting}
                      onClick={() => {
                        saveWatermarkPreset(vc);
                        showToast("已保存为默认著作水印模板", "success");
                      }}
                      className="px-2 py-0.5 rounded bg-[#1b2234] hover:bg-[#252f47] text-amber-300 text-[11px]"
                    >
                      存为默认
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="text-[11px] text-zinc-500">
                未启用（勾选右侧「附带著作水印」即可在导出视频中加入作者署名、国风朱印、品牌图标或防盗谱暗纹）
              </div>
            )}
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
