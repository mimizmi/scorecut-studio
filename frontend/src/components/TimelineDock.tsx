import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AudioWaveform,
  Magnet,
  Music2,
  Pause,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  Wand2,
} from "lucide-react";
import { api } from "../api/client";
import { buildProjectTimeline, formatTimecode, locatePlayhead } from "../engine/timingEngine";
import { useStudioStore } from "../store/useStudioStore";
import type { AudioTrack } from "../types/project";

interface WaveformCanvasProps {
  track: AudioTrack;
  widthPx: number;
  heightPx: number;
}

const WaveformCanvas: React.FC<WaveformCanvasProps> = ({ track, widthPx, heightPx }) => {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(20, Math.round(widthPx));
    const h = Math.max(20, Math.round(heightPx));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const peaks = track.analysis?.peaks ?? [];
    const totalDur = Math.max(0.1, track.duration || track.analysis?.duration || 1);
    const trimStart = Math.max(0, track.trimStartSec);
    const trimEnd = track.trimEndSec > trimStart ? Math.min(totalDur, track.trimEndSec) : totalDur;
    const clipDur = Math.max(0.05, trimEnd - trimStart);

    // Draw waveform bars
    const midY = h / 2;
    ctx.fillStyle = track.muted ? "rgba(148, 163, 184, 0.3)" : `${track.color}aa`;
    if (peaks.length > 0) {
      const startFrac = trimStart / totalDur;
      const endFrac = trimEnd / totalDur;
      const pStart = Math.floor(startFrac * peaks.length);
      const pEnd = Math.max(pStart + 1, Math.ceil(endFrac * peaks.length));
      const sliceLen = pEnd - pStart;
      const stepPx = 2;
      for (let x = 0; x < w; x += stepPx) {
        const idx = pStart + Math.floor((x / w) * sliceLen);
        const amp = peaks[Math.min(peaks.length - 1, idx)] ?? 0;
        const barH = Math.max(2, amp * (h * 0.78));
        ctx.fillRect(x, midY - barH / 2, 1.4, barH);
      }
    }

    // Overlay auto-detected beats & downbeats!
    const beats = track.analysis?.beats ?? [];
    const downbeatSet = new Set((track.analysis?.downbeats ?? []).map((d) => Math.round(d * 100)));
    for (const b of beats) {
      if (b < trimStart || b > trimEnd) continue;
      const bx = ((b - trimStart) / clipDur) * w;
      const isDown = downbeatSet.has(Math.round(b * 100));
      ctx.strokeStyle = isDown ? "rgba(251, 191, 36, 0.72)" : "rgba(255, 255, 255, 0.16)";
      ctx.lineWidth = isDown ? 1.3 : 1;
      ctx.beginPath();
      ctx.moveTo(bx, 0);
      ctx.lineTo(bx, h);
      ctx.stroke();
    }
  }, [track, widthPx, heightPx]);

  return <canvas ref={ref} className="w-full h-full block pointer-events-none" />;
};

export const TimelineDock: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const isPlaying = useStudioStore((s) => s.isPlaying);
  const currentTimeSec = useStudioStore((s) => s.currentTimeSec);
  const loopEnabled = useStudioStore((s) => s.loopEnabled);
  const selection = useStudioStore((s) => s.selection);

  const togglePlay = useStudioStore((s) => s.togglePlay);
  const stopPlayback = useStudioStore((s) => s.stopPlayback);
  const seekTo = useStudioStore((s) => s.seekTo);
  const setLoopEnabled = useStudioStore((s) => s.setLoopEnabled);
  const setSelection = useStudioStore((s) => s.setSelection);
  const updateMixerSettings = useStudioStore((s) => s.updateMixerSettings);
  const updateMeasure = useStudioStore((s) => s.updateMeasure);
  const addAudioTrack = useStudioStore((s) => s.addAudioTrack);
  const updateAudioTrack = useStudioStore((s) => s.updateAudioTrack);
  const removeAudioTrack = useStudioStore((s) => s.removeAudioTrack);
  const autoAlignScoreToTrack = useStudioStore((s) => s.autoAlignScoreToTrack);
  const clearAllSyncAnchors = useStudioStore((s) => s.clearAllSyncAnchors);
  const replaceScore = useStudioStore((s) => s.replaceScore);
  const showToast = useStudioStore((s) => s.showToast);

  const [pxPerSec, setPxPerSec] = useState(56);
  const [uploadingAudio, setUploadingAudio] = useState(false);
  const [busyTrackId, setBusyTrackId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);

  const timeline = useMemo(() => {
    if (!project) return null;
    return buildProjectTimeline(project);
  }, [project]);

  const loc = useMemo(() => {
    if (!timeline) return null;
    return locatePlayhead(timeline, currentTimeSec);
  }, [timeline, currentTimeSec]);

  if (!project || !timeline || !loc) return null;

  const totalSec = Math.max(12, timeline.totalDurationSec + 4);
  const timelineWidthPx = Math.max(820, Math.round(totalSec * pxPerSec));
  const anyAnchored = project.score.measures.some(
    (m) => m.syncStartSec !== null && m.syncStartSec !== undefined
  );

  const handleUploadAudio = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !project) return;
    setUploadingAudio(true);
    try {
      const track = await api.uploadAudio(project.id, file);
      addAudioTrack(track);
      showToast(
        `已导入音轨「${track.name}」· 自动识别 BPM ${track.analysis?.bpm ?? "-"} · 调性 ${track.analysis?.detectedKey ?? "-"}`,
        "success"
      );
    } catch (err) {
      showToast(`音频上传失败: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setUploadingAudio(false);
    }
  };

  const handleReanalyzeTrack = async (trackId: string) => {
    setBusyTrackId(trackId);
    try {
      const res = await api.reanalyzeAudio(
        project.id,
        trackId,
        project.score.defaultTimeSignature.beats
      );
      updateAudioTrack(trackId, { analysis: res.analysis, duration: res.analysis.duration });
      showToast(`重新识别完成：BPM ${res.analysis.bpm} · ${res.analysis.detectedKey}`, "success");
    } catch (err) {
      showToast(`分析失败: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setBusyTrackId(null);
    }
  };

  const handleTranscribeTrack = async (track: AudioTrack) => {
    setBusyTrackId(track.id);
    try {
      const res = await api.transcribeAudio(
        project.id,
        track.id,
        project.score.defaultTimeSignature.beats
      );
      replaceScore(res.score, `已从「${track.name}」自动识别单音旋律并生成同步曲谱！`);
    } catch (err) {
      showToast(`旋律识别失败: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setBusyTrackId(null);
    }
  };

  // Drag scrub on time ruler
  const startRulerScrub = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.currentTarget;
    const seekFromClientX = (clientX: number) => {
      const rect = target.getBoundingClientRect();
      const x = Math.max(0, clientX - rect.left);
      seekTo(x / pxPerSec);
    };
    seekFromClientX(e.clientX);
    const onMove = (ev: MouseEvent) => seekFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // Drag measure left-edge sync anchor!
  const startMeasureAnchorDrag = (
    e: React.MouseEvent,
    measureIndex: number,
    initialMusicalStart: number
  ) => {
    e.stopPropagation();
    const startX = e.clientX;
    const onMove = (ev: MouseEvent) => {
      const deltaSec = (ev.clientX - startX) / pxPerSec;
      const nextSec = Math.max(0, Number((initialMusicalStart + deltaSec).toFixed(3)));
      updateMeasure(measureIndex, { syncStartSec: nextSec });
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // Drag audio clip horizontal offset
  const startClipDrag = (e: React.MouseEvent, track: AudioTrack) => {
    e.stopPropagation();
    setSelection({ trackId: track.id });
    const startX = e.clientX;
    const origOffset = track.offsetSec;
    const onMove = (ev: MouseEvent) => {
      const deltaSec = (ev.clientX - startX) / pxPerSec;
      const next = Number((origOffset + deltaSec).toFixed(3));
      updateAudioTrack(track.id, { offsetSec: Math.max(-timeline.countInSec, next) });
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // Drag clip left/right trim handles
  const startClipTrim = (e: React.MouseEvent, track: AudioTrack, edge: "left" | "right") => {
    e.stopPropagation();
    const startX = e.clientX;
    const origStart = track.trimStartSec;
    const origEnd = track.trimEndSec > origStart ? track.trimEndSec : track.duration;
    const origOffset = track.offsetSec;

    const onMove = (ev: MouseEvent) => {
      const dSec = (ev.clientX - startX) / pxPerSec;
      if (edge === "left") {
        const nextTrim = Math.max(0, Math.min(origEnd - 0.25, origStart + dSec));
        const shift = nextTrim - origStart;
        updateAudioTrack(track.id, {
          trimStartSec: Number(nextTrim.toFixed(3)),
          offsetSec: Number((origOffset + shift).toFixed(3)),
        });
      } else {
        const nextEnd = Math.max(origStart + 0.25, Math.min(track.duration, origEnd + dSec));
        updateAudioTrack(track.id, { trimEndSec: Number(nextEnd.toFixed(3)) });
      }
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // Compute nice ruler tick interval
  const secStep = pxPerSec >= 90 ? 1 : pxPerSec >= 45 ? 2 : 5;
  const rulerTicks: number[] = [];
  for (let s = 0; s <= totalSec; s += secStep) rulerTicks.push(s);

  return (
    <section className="h-[246px] shrink-0 bg-[#12151e] border-t border-[#232938] flex flex-col select-none z-10">
      {/* Transport & Audio Controls Bar */}
      <div className="h-10 shrink-0 bg-[#161a25] border-b border-[#232938] px-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            onClick={() => void togglePlay()}
            className="w-8 h-7 rounded-md bg-blue-600 hover:bg-blue-500 text-white flex items-center justify-center shadow-sm transition"
            title="播放 / 暂停 (Space)"
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
          </button>
          <button
            onClick={stopPlayback}
            className="w-7 h-7 rounded-md bg-[#202636] hover:bg-[#2a3247] text-zinc-300 flex items-center justify-center transition"
            title="停止并回到开头"
          >
            <Square className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => setLoopEnabled(!loopEnabled)}
            className={`w-7 h-7 rounded-md flex items-center justify-center transition ${
              loopEnabled
                ? "bg-blue-600/25 text-blue-300 border border-blue-500/40"
                : "bg-[#202636] text-zinc-400 hover:text-zinc-200"
            }`}
            title="循环播放"
          >
            <Repeat className="w-3.5 h-3.5" />
          </button>

          {/* Timecode & Measure Readout */}
          <div className="ml-1 px-2.5 py-1 rounded bg-[#0d1017] border border-[#232938] font-mono text-xs flex items-center gap-2.5">
            <span className="text-blue-400 font-semibold">{formatTimecode(currentTimeSec)}</span>
            <span className="text-zinc-600">/</span>
            <span className="text-zinc-400">{formatTimecode(timeline.totalDurationSec)}</span>
            <span className="text-zinc-700">|</span>
            <span className="text-amber-300 text-[11px]">
              {loc.phase === "count-in"
                ? `预备拍 ${loc.countInBeatIndex + 1}`
                : `M${loc.measureIndex + 1} · 拍 ${loc.beatNumberInMeasure}`}
            </span>
          </div>
        </div>

        {/* Built-in Score Synth & Metronome quick toggles */}
        <div className="flex items-center gap-3 text-[11px]">
          <div className="flex items-center gap-1.5 bg-[#0f131b] px-2 py-1 rounded border border-[#232938]">
            <button
              onClick={() => updateMixerSettings({ scoreSynthMuted: !project.scoreSynthMuted })}
              className={`flex items-center gap-1 ${
                project.scoreSynthMuted ? "text-zinc-500 line-through" : "text-emerald-400"
              }`}
              title="开关曲谱内置合成音预览"
            >
              <Music2 className="w-3.5 h-3.5" />
              <span>曲谱合成音</span>
            </button>
            <input
              type="range"
              min={0}
              max={1.5}
              step={0.05}
              value={project.scoreSynthVolume}
              onChange={(e) => updateMixerSettings({ scoreSynthVolume: Number(e.target.value) })}
              className="w-14 h-1"
            />
          </div>

          <div className="flex items-center gap-1.5 bg-[#0f131b] px-2 py-1 rounded border border-[#232938]">
            <button
              onClick={() => updateMixerSettings({ metronomeEnabled: !project.metronomeEnabled })}
              className={`flex items-center gap-1 ${
                project.metronomeEnabled ? "text-amber-400" : "text-zinc-400 hover:text-zinc-200"
              }`}
              title="开关演奏节拍器"
            >
              <Activity className="w-3.5 h-3.5" />
              <span>节拍器</span>
            </button>
            <input
              type="range"
              min={0}
              max={1.5}
              step={0.05}
              value={project.metronomeVolume}
              onChange={(e) => updateMixerSettings({ metronomeVolume: Number(e.target.value) })}
              className="w-12 h-1"
            />
          </div>
        </div>

        {/* Right: Zoom & Add Audio Track */}
        <div className="flex items-center gap-2.5">
          <div className="hidden lg:flex items-center gap-1.5 text-[11px] text-zinc-400">
            <span>缩放</span>
            <input
              type="range"
              min={24}
              max={140}
              value={pxPerSec}
              onChange={(e) => setPxPerSec(Number(e.target.value))}
              className="w-20 h-1"
            />
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*,.mp3,.wav,.flac,.m4a,.ogg,.aac"
            onChange={handleUploadAudio}
            className="hidden"
          />
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={uploadingAudio}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-600/90 hover:bg-emerald-500 text-white text-xs font-medium transition disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            {uploadingAudio ? "分析音频中..." : "添加音频轨道"}
          </button>
        </div>
      </div>

      {/* Multi-Track Timeline Body */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Fixed Track Headers */}
        <div className="w-[228px] shrink-0 bg-[#141823] border-r border-[#232938] flex flex-col overflow-y-auto">
          {/* Ruler Spacer */}
          <div className="h-6 shrink-0 border-b border-[#232938] px-2.5 flex items-center justify-between text-[10px] text-zinc-500">
            <span>多轨时间轴</span>
            <span>♩= {Math.round(project.score.defaultTempo)}</span>
          </div>

          {/* Score Measure Track Header */}
          <div className="h-12 shrink-0 border-b border-[#232938] px-2.5 flex items-center justify-between bg-[#171c2a]">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-1 h-7 rounded-full bg-blue-500" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-zinc-100 truncate">曲谱小节同步轨</div>
                <div className="text-[10px] text-zinc-400">
                  {timeline.hasRepeats
                    ? `${project.score.measures.length} 小节 · 实播 ${timeline.measureTimings.length} 步`
                    : `${project.score.measures.length} 小节 · 拖左边微调同步`}
                </div>
              </div>
            </div>
            {anyAnchored && (
              <button
                onClick={clearAllSyncAnchors}
                className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 text-[10px]"
                title="清除所有小节同步锚点"
              >
                清锚点
              </button>
            )}
          </div>

          {/* Audio Track Headers */}
          {project.audioTracks.map((tr) => {
            const busy = busyTrackId === tr.id;
            return (
              <div
                key={tr.id}
                onClick={() => setSelection({ trackId: tr.id })}
                className={`h-[68px] shrink-0 border-b border-[#232938] px-2.5 py-1.5 flex flex-col justify-between transition ${
                  selection.trackId === tr.id ? "bg-[#1c2233]" : "bg-[#141823] hover:bg-[#181d2b]"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: tr.color }}
                    />
                    <span className="text-[11px] font-medium text-zinc-200 truncate" title={tr.name}>
                      {tr.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        autoAlignScoreToTrack(tr.id);
                      }}
                      disabled={busy}
                      className="p-1 rounded text-amber-400 hover:bg-amber-500/15"
                      title="一键自动对齐曲谱小节至该音轨节拍"
                    >
                      <Magnet className="w-3 h-3" />
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleTranscribeTrack(tr);
                      }}
                      disabled={busy}
                      className="p-1 rounded text-purple-400 hover:bg-purple-500/15"
                      title="从该音轨自动识别旋律生成曲谱"
                    >
                      <Wand2 className="w-3 h-3" />
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleReanalyzeTrack(tr.id);
                      }}
                      disabled={busy}
                      className="p-1 rounded text-sky-400 hover:bg-sky-500/15"
                      title="重新自动识别 BPM / 拍点 / 调性"
                    >
                      <RefreshCw className={`w-3 h-3 ${busy ? "animate-spin" : ""}`} />
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        removeAudioTrack(tr.id);
                      }}
                      className="p-1 rounded text-zinc-500 hover:text-rose-400"
                      title="删除音轨"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {/* M / S / Volume */}
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      updateAudioTrack(tr.id, { muted: !tr.muted });
                    }}
                    className={`w-5 h-5 rounded text-[10px] font-bold flex items-center justify-center ${
                      tr.muted
                        ? "bg-rose-600 text-white"
                        : "bg-[#22283a] text-zinc-400 hover:text-zinc-200"
                    }`}
                    title="静音 (Mute)"
                  >
                    M
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      updateAudioTrack(tr.id, { solo: !tr.solo });
                    }}
                    className={`w-5 h-5 rounded text-[10px] font-bold flex items-center justify-center ${
                      tr.solo
                        ? "bg-amber-500 text-black"
                        : "bg-[#22283a] text-zinc-400 hover:text-zinc-200"
                    }`}
                    title="独奏 (Solo)"
                  >
                    S
                  </button>
                  {tr.muted ? (
                    <VolumeX className="w-3 h-3 text-zinc-500 shrink-0" />
                  ) : (
                    <Volume2 className="w-3 h-3 text-zinc-400 shrink-0" />
                  )}
                  <input
                    type="range"
                    min={0}
                    max={1.8}
                    step={0.05}
                    value={tr.volume}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => updateAudioTrack(tr.id, { volume: Number(e.target.value) })}
                    className="flex-1 h-1"
                    title={`音量 ${Math.round(tr.volume * 100)}%`}
                  />
                  <span className="text-[10px] font-mono text-zinc-400 w-7 text-right">
                    {Math.round(tr.volume * 100)}%
                  </span>
                </div>
              </div>
            );
          })}

          {project.audioTracks.length === 0 && (
            <div className="flex-1 flex flex-col items-center justify-center p-3 text-center text-[11px] text-zinc-500 gap-1.5">
              <AudioWaveform className="w-5 h-5 text-zinc-600" />
              <span>点击右上「添加音频轨道」导入伴奏或原曲</span>
            </div>
          )}
        </div>

        {/* Right Scrollable Timeline Lanes */}
        <div ref={scrollAreaRef} className="flex-1 overflow-auto bg-[#0d1017] relative">
          <div style={{ width: `${timelineWidthPx}px` }} className="relative min-h-full">
            {/* Time Ruler */}
            <div
              onMouseDown={startRulerScrub}
              className="h-6 bg-[#131722] border-b border-[#232938] relative cursor-ew-resize sticky top-0 z-20"
            >
              {rulerTicks.map((s) => (
                <div
                  key={s}
                  style={{ left: `${s * pxPerSec}px` }}
                  className="absolute top-0 bottom-0 border-l border-[#2a3145] pl-1 flex items-center text-[10px] font-mono text-zinc-500 pointer-events-none"
                >
                  {s}s
                </div>
              ))}
            </div>

            {/* Lane 1: Score Measures & Draggable Sync Anchors */}
            <div className="h-12 border-b border-[#232938] relative bg-[#10141f]">
              {/* Count-in block */}
              {timeline.countInSec > 0.01 && (
                <div
                  style={{
                    left: 0,
                    width: `${timeline.countInSec * pxPerSec}px`,
                  }}
                  className="absolute top-1.5 bottom-1.5 rounded bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center text-[10px] text-indigo-300 font-medium overflow-hidden"
                >
                  预备拍 ({timeline.countInMeasures} 小节)
                </div>
              )}

              {/* Measures (expanded playback sequence so repeat passes & jumps are visible!) */}
              {timeline.measureTimings.map((mt) => {
                const leftPx = mt.startSec * pxPerSec;
                const widthPx = Math.max(14, mt.durationSec * pxPerSec);
                const isSelected = selection.measureIndex === mt.measureIndex;
                const isActiveNow = loc.phase === "playing" && loc.stepIndex === mt.stepIndex;
                const mData = project.score.measures[mt.measureIndex];
                const endingBadge = mData?.ending ? `${mData.ending.numbers}.` : "";
                return (
                  <div
                    key={mt.stepIndex}
                    onClick={() => {
                      setSelection({ measureIndex: mt.measureIndex });
                      seekTo(mt.startSec);
                    }}
                    style={{ left: `${leftPx}px`, width: `${widthPx - 1}px` }}
                    title={
                      mt.jumpLabel
                        ? `${mt.jumpLabel}（点击跳转）`
                        : mt.jumpFromEnd
                          ? `小节末：${mt.jumpFromEnd}`
                          : `第 ${mt.measureNumber} 小节${mt.passNumber > 1 ? `（第 ${mt.passNumber} 遍）` : ""}`
                    }
                    className={`absolute top-1.5 bottom-1.5 rounded-sm border flex items-center px-1.5 cursor-pointer overflow-hidden transition-colors ${
                      isActiveNow
                        ? "bg-blue-600/40 border-blue-300 text-white"
                        : mt.passNumber > 1
                          ? "bg-purple-500/18 border-purple-400/50 text-purple-200 hover:bg-purple-500/28"
                          : mt.hasSyncAnchor
                            ? "bg-amber-500/15 border-amber-400/60 text-amber-200 hover:bg-amber-500/25"
                            : isSelected
                              ? "bg-[#222a40] border-blue-500/60 text-blue-200"
                              : "bg-[#1a2030] border-[#2b344a] text-zinc-300 hover:bg-[#22293d]"
                    }`}
                  >
                    {/* Draggable Left Sync Anchor Handle (first pass only) */}
                    {mt.passNumber === 1 && (
                      <div
                        onMouseDown={(e) =>
                          startMeasureAnchorDrag(e, mt.measureIndex, mt.musicalStartSec)
                        }
                        className="absolute left-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-amber-400/70 z-10"
                        title={`拖动调整第 ${mt.measureNumber} 小节音频同步起始时间`}
                      />
                    )}
                    <span className="text-[10px] font-mono font-semibold truncate">
                      M{mt.measureNumber}
                      {mt.passNumber > 1 ? String.fromCharCode(0x2460 + Math.min(8, mt.passNumber - 1)) : ""}
                    </span>
                    {endingBadge && widthPx >= 46 && (
                      <span className="ml-1 text-[9px] text-amber-300/90 font-mono shrink-0">
                        [{endingBadge}]
                      </span>
                    )}
                    {mt.jumpFromEnd && widthPx >= 36 && (
                      <span className="ml-auto text-[10px] text-purple-300 shrink-0">
                        {mt.jumpFromEnd.startsWith("→") ? "→" : "↻"}
                      </span>
                    )}
                    {mt.hasSyncAnchor && mt.passNumber === 1 && (
                      <Pin className="w-2.5 h-2.5 text-amber-400 ml-1 shrink-0" />
                    )}
                  </div>
                );
              })}
            </div>

            {/* Audio Track Lanes */}
            {project.audioTracks.map((tr) => {
              const totalDur = Math.max(0.1, tr.duration || tr.analysis?.duration || 1);
              const trimStart = Math.max(0, tr.trimStartSec);
              const trimEnd = tr.trimEndSec > trimStart ? Math.min(totalDur, tr.trimEndSec) : totalDur;
              const clipDur = Math.max(0.1, trimEnd - trimStart);
              const clipLeftPx = (timeline.countInSec + tr.offsetSec) * pxPerSec;
              const clipWidthPx = Math.max(24, clipDur * pxPerSec);

              return (
                <div
                  key={tr.id}
                  className="h-[68px] border-b border-[#232938] relative bg-[#0c0f16]"
                >
                  <div
                    onMouseDown={(e) => startClipDrag(e, tr)}
                    style={{
                      left: `${Math.max(0, clipLeftPx)}px`,
                      width: `${clipWidthPx}px`,
                      borderColor: tr.muted ? "#334155" : `${tr.color}99`,
                      backgroundColor: tr.muted ? "rgba(30,41,59,0.35)" : `${tr.color}1c`,
                    }}
                    className="absolute top-1.5 bottom-1.5 rounded-md border overflow-hidden cursor-grab active:cursor-grabbing group"
                  >
                    <WaveformCanvas track={tr} widthPx={clipWidthPx} heightPx={56} />

                    {/* Top Clip Label + Auto-Analysis Badge */}
                    <div className="absolute top-1 left-2 right-2 flex items-center justify-between pointer-events-none">
                      <span className="text-[10px] font-medium text-white/90 bg-black/50 px-1.5 py-0.5 rounded truncate max-w-[60%]">
                        {tr.name}
                      </span>
                      {tr.analysis && (
                        <span className="text-[10px] font-mono text-amber-300 bg-black/55 px-1.5 py-0.5 rounded shrink-0">
                          {tr.analysis.bpm} BPM · {tr.analysis.detectedKey}
                        </span>
                      )}
                    </div>

                    {/* Left & Right Trim Handles */}
                    <div
                      onMouseDown={(e) => startClipTrim(e, tr, "left")}
                      className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize bg-white/0 group-hover:bg-white/25 transition"
                      title="拖动裁剪音频起点"
                    />
                    <div
                      onMouseDown={(e) => startClipTrim(e, tr, "right")}
                      className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize bg-white/0 group-hover:bg-white/25 transition"
                      title="拖动裁剪音频终点"
                    />
                  </div>
                </div>
              );
            })}

            {/* Global Vertical Playhead Line */}
            <div
              style={{ left: `${currentTimeSec * pxPerSec}px` }}
              className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-rose-500 z-30 shadow-[0_0_8px_rgba(244,63,94,0.8)]"
            >
              <div className="w-3 h-3 -ml-[5px] bg-rose-500 rotate-45 -mt-1.5 rounded-[2px]" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
