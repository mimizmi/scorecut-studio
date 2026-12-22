import React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";
import type { UpdaterState } from "../types/electron";

interface UpdateModalProps {
  open: boolean;
  onClose: () => void;
  state: UpdaterState | null;
  onCheck: () => void;
  onDownload: () => void;
  onInstall: () => void;
  onOpenReleases: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export const UpdateModal: React.FC<UpdateModalProps> = ({
  open,
  onClose,
  state,
  onCheck,
  onDownload,
  onInstall,
  onOpenReleases,
}) => {
  if (!open || !state) return null;

  const isChecking = state.status === "checking";
  const isDownloading = state.status === "downloading";

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#151924] border border-[#2a3145] rounded-xl shadow-2xl overflow-hidden text-xs">
        <div className="px-4 py-3 border-b border-[#232938] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <RefreshCw className={`w-4 h-4 text-blue-400 ${isChecking ? "animate-spin" : ""}`} />
            <h2 className="text-sm font-semibold text-zinc-100">软件版本与自动更新</h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-[#22283a]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3.5">
          <div className="flex items-center justify-between p-3 rounded-lg bg-[#10141e] border border-[#232a3d]">
            <div>
              <div className="text-[11px] text-zinc-400">当前安装版本</div>
              <div className="text-base font-mono font-bold text-zinc-100 mt-0.5">
                v{state.version}
              </div>
            </div>
            {state.latestVersion && (
              <div className="text-right">
                <div className="text-[11px] text-zinc-400">GitHub 最新版本</div>
                <div
                  className={`text-base font-mono font-bold mt-0.5 ${
                    state.status === "available" ||
                    state.status === "downloading" ||
                    state.status === "downloaded"
                      ? "text-emerald-400"
                      : "text-zinc-300"
                  }`}
                >
                  v{state.latestVersion}
                </div>
              </div>
            )}
          </div>

          {state.status === "not-available" && (
            <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>当前已是最新版本，无需更新。</span>
            </div>
          )}

          {state.status === "available" && (
            <div className="space-y-2">
              <div className="p-3 rounded-lg bg-blue-500/12 border border-blue-500/35 text-blue-100">
                <div className="font-semibold mb-1">
                  发现新版本 v{state.latestVersion}
                </div>
                <div className="text-[11px] text-blue-200/90 whitespace-pre-wrap max-h-40 overflow-y-auto leading-relaxed">
                  {state.releaseNotes || "包含功能优化与问题修复。"}
                </div>
              </div>
              {!state.isPackaged && (
                <div className="text-[10px] text-amber-300/90">
                  当前为开发/未打包环境，点击下载将打开 GitHub Releases 页面。
                </div>
              )}
            </div>
          )}

          {state.status === "downloading" && (
            <div className="space-y-1.5 p-3 rounded-lg bg-[#10141e] border border-[#252c3f]">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-blue-300 font-medium">
                  正在下载更新包 {state.progress.toFixed(1)}%
                </span>
                <span className="font-mono text-zinc-400">
                  {formatBytes(state.bytesPerSecond)}/s
                </span>
              </div>
              <div className="h-2 rounded-full bg-[#22293d] overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-blue-500 to-emerald-400 transition-all duration-150"
                  style={{ width: `${Math.max(2, state.progress)}%` }}
                />
              </div>
              {state.total > 0 && (
                <div className="text-[10px] font-mono text-zinc-500 text-right">
                  {formatBytes(state.transferred)} / {formatBytes(state.total)}
                </div>
              )}
            </div>
          )}

          {state.status === "downloaded" && (
            <div className="p-3 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-100 space-y-1">
              <div className="font-semibold flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                v{state.latestVersion} 更新包已下载完成
              </div>
              <div className="text-[11px] text-emerald-200/85">
                点击「重启并安装更新」会自动关闭后台服务并升级，项目文件与导出视频将完整保留。
              </div>
            </div>
          )}

          {state.status === "error" && (
            <div className="p-3 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="break-all text-[11px]">{state.error || "检查更新失败"}</div>
            </div>
          )}

          <div className="flex items-center justify-between pt-1">
            <button
              onClick={onOpenReleases}
              className="flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              GitHub Releases
            </button>

            <div className="flex items-center gap-2">
              <button
                onClick={onCheck}
                disabled={isChecking || isDownloading}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1f2536] hover:bg-[#2a3248] border border-[#2d3752] text-zinc-200 disabled:opacity-40"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? "animate-spin" : ""}`} />
                {isChecking ? "检查中..." : "检查更新"}
              </button>

              {state.status === "available" && (
                <button
                  onClick={onDownload}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white font-semibold"
                >
                  <Download className="w-3.5 h-3.5" />
                  {state.isPackaged ? "立即下载更新" : "前往下载"}
                </button>
              )}

              {state.status === "downloaded" && (
                <button
                  onClick={onInstall}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-semibold"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  重启并安装更新
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
