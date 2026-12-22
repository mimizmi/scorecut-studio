import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  AudioWaveform,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Hand,
  Loader2,
  Magnet,
  Maximize2,
  Music2,
  Pause,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  SkipForward,
  Square,
  Timer,
  Trash2,
  Volume2,
  VolumeX,
  Wand2,
} from "lucide-react";
import { api } from "../api/client";
import { audioEngine } from "../engine/audioEngine";
import {
  buildProjectTimeline,
  diagnoseAudioScoreSync,
  formatTimecode,
  locatePlayhead,
} from "../engine/timingEngine";
import { useStudioStore } from "../store/useStudioStore";
import type { AudioTrack } from "../types/project";

interface WaveformCanvasProps {
  track: AudioTrack;
  widthPx: number;
  heightPx: number;
  measureMarkersInClipSec?: number[];
}

const WaveformCanvas: React.FC<WaveformCanvasProps> = ({
  track,
  widthPx,
  heightPx,
  measureMarkersInClipSec,
}) => {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const rawDpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(20, Math.round(widthPx));
    const h = Math.max(20, Math.round(heightPx));
    // Guard against Chromium 32,767px canvas backing store limit on very long zoomed-in audio tracks
    const maxCanvasBackingPx = 16384;
    const dpr = Math.max(0.25, Math.min(rawDpr, maxCanvasBackingPx / w));
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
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
    // Overlay score measure start guides (cyan dashed) so user can visually inspect audio-beat vs score-measure sync!
    if (measureMarkersInClipSec && measureMarkersInClipSec.length > 0) {
      ctx.save();
      ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
      ctx.lineWidth = 1.2;
      ctx.setLineDash([3, 3]);
      for (const mSec of measureMarkersInClipSec) {
        if (mSec < 0 || mSec > clipDur) continue;
        const mx = (mSec / clipDur) * w;
        ctx.beginPath();
        ctx.moveTo(mx, 0);
        ctx.lineTo(mx, h);
        ctx.stroke();
      }
      ctx.restore();
    }
  }, [track, widthPx, heightPx, measureMarkersInClipSec]);

  return <canvas ref={ref} className="w-full h-full block pointer-events-none" />;
};

export const TimelineDock: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const isPlaying = useStudioStore((s) => s.isPlaying);
  const isStartingAudio = useStudioStore((s) => s.isStartingAudio);
  const currentTimeSec = useStudioStore((s) => s.currentTimeSec);
  const loopEnabled = useStudioStore((s) => s.loopEnabled);
  const selection = useStudioStore((s) => s.selection);
  const tapSyncMode = useStudioStore((s) => s.tapSyncMode);
  const tapNextStepIndex = useStudioStore((s) => s.tapNextStepIndex);

  const togglePlay = useStudioStore((s) => s.togglePlay);
  const playFromSelectedMeasure = useStudioStore((s) => s.playFromSelectedMeasure);
  const stopPlayback = useStudioStore((s) => s.stopPlayback);
  const seekTo = useStudioStore((s) => s.seekTo);
  const setLoopEnabled = useStudioStore((s) => s.setLoopEnabled);
  const setSelection = useStudioStore((s) => s.setSelection);
  const updateMixerSettings = useStudioStore((s) => s.updateMixerSettings);
  const updateVideoConfig = useStudioStore((s) => s.updateVideoConfig);
  const addAudioTrack = useStudioStore((s) => s.addAudioTrack);
  const updateAudioTrack = useStudioStore((s) => s.updateAudioTrack);
  const removeAudioTrack = useStudioStore((s) => s.removeAudioTrack);
  const syncTempoAndStartToTrack = useStudioStore((s) => s.syncTempoAndStartToTrack);
  const autoAlignScoreToTrack = useStudioStore((s) => s.autoAlignScoreToTrack);
  const setStepSyncAnchor = useStudioStore((s) => s.setStepSyncAnchor);
  const nudgeAudioScoreSync = useStudioStore((s) => s.nudgeAudioScoreSync);
  const setTapSyncMode = useStudioStore((s) => s.setTapSyncMode);
  const setTapNextStepIndex = useStudioStore((s) => s.setTapNextStepIndex);
  const tapMeasureSyncAnchor = useStudioStore((s) => s.tapMeasureSyncAnchor);
  const clearAllSyncAnchors = useStudioStore((s) => s.clearAllSyncAnchors);
  const replaceScore = useStudioStore((s) => s.replaceScore);
  const showToast = useStudioStore((s) => s.showToast);

  const [pxPerSec, setPxPerSec] = useState(56);
  const [autoFollow, setAutoFollow] = useState(true);
  const [isGrabbingPan, setIsGrabbingPan] = useState(false);
  const [outputLevel, setOutputLevel] = useState(0);
  const [viewportInfo, setViewportInfo] = useState({ scrollLeft: 0, clientWidth: 900 });
  const [uploadingAudio, setUploadingAudio] = useState(false);
  const [busyTrackId, setBusyTrackId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const leftHeadersRef = useRef<HTMLDivElement | null>(null);
  const overviewBarRef = useRef<HTMLDivElement | null>(null);
  const pxPerSecRef = useRef(pxPerSec);
  pxPerSecRef.current = pxPerSec;
  const prevTimeRef = useRef(currentTimeSec);

  const timeline = useMemo(() => {
    if (!project) return null;
    return buildProjectTimeline(project);
  }, [project]);

  const loc = useMemo(() => {
    if (!timeline) return null;
    return locatePlayhead(timeline, currentTimeSec);
  }, [timeline, currentTimeSec]);

  const totalSec = timeline ? Math.max(12, timeline.totalDurationSec + 4) : 16;
  const timelineWidthPx = Math.max(820, Math.round(totalSec * pxPerSec));

  const syncViewportState = useCallback(() => {
    const el = scrollAreaRef.current;
    if (!el) return;
    setViewportInfo((prev) => {
      if (
        Math.abs(prev.scrollLeft - el.scrollLeft) < 1 &&
        Math.abs(prev.clientWidth - el.clientWidth) < 1
      ) {
        return prev;
      }
      return { scrollLeft: el.scrollLeft, clientWidth: Math.max(1, el.clientWidth) };
    });
    if (leftHeadersRef.current && leftHeadersRef.current.scrollTop !== el.scrollTop) {
      leftHeadersRef.current.scrollTop = el.scrollTop;
    }
  }, []);

  // Track container resize so mini-map viewport lens stays accurate
  useEffect(() => {
    const el = scrollAreaRef.current;
    if (!el) return;
    syncViewportState();
    const ro = new ResizeObserver(() => syncViewportState());
    ro.observe(el);
    return () => ro.disconnect();
  }, [syncViewportState, timelineWidthPx, project?.id]);

  // Native wheel handler on timeline lanes:
  // - Standard vertical mouse wheel pans horizontally smoothly!
  // - Ctrl/Cmd + Wheel zooms pxPerSec anchored under mouse cursor!
  useEffect(() => {
    const el = scrollAreaRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const cursorX = e.clientX - rect.left;
        const curPx = pxPerSecRef.current;
        const anchorSec = (el.scrollLeft + cursorX) / Math.max(1, curPx);
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
        const nextPx = Math.max(4, Math.min(160, Math.round(curPx * factor * 10) / 10));
        setPxPerSec(nextPx);
        window.requestAnimationFrame(() => {
          if (scrollAreaRef.current) {
            scrollAreaRef.current.scrollLeft = Math.max(0, anchorSec * nextPx - cursorX);
            syncViewportState();
          }
        });
        return;
      }

      // Hold Alt to force vertical track scrolling when many audio tracks exist
      if (e.altKey) return;

      const hasHorizOverflow = el.scrollWidth > el.clientWidth + 2;
      if (!hasHorizOverflow) return;

      // Convert standard vertical mouse wheel (deltaY) or horizontal swipe (deltaX) into horizontal pan
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (Math.abs(delta) > 0.1) {
        e.preventDefault();
        el.scrollLeft += delta;
        syncViewportState();
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [syncViewportState, project?.id]);

  // Auto-follow playhead during playback & center viewport when user jumps playhead outside view
  useEffect(() => {
    const el = scrollAreaRef.current;
    const prevT = prevTimeRef.current;
    prevTimeRef.current = currentTimeSec;
    if (!el || !autoFollow) return;

    const headPx = currentTimeSec * pxPerSec;
    const viewL = el.scrollLeft;
    const viewW = Math.max(120, el.clientWidth);

    if (isPlaying) {
      if (headPx > viewL + viewW * 0.86 || headPx < viewL) {
        el.scrollLeft = Math.max(0, headPx - viewW * 0.15);
        syncViewportState();
      }
    } else if (Math.abs(currentTimeSec - prevT) > 0.01) {
      if (headPx < viewL + 20 || headPx > viewL + viewW - 20) {
        el.scrollLeft = Math.max(0, headPx - viewW * 0.35);
        syncViewportState();
      }
    }
  }, [currentTimeSec, isPlaying, autoFollow, pxPerSec, syncViewportState]);

  // Poll real-time WebAudio output meter while playing so user sees live acoustic signal pulsing
  useEffect(() => {
    if (!isPlaying) {
      setOutputLevel(0);
      return;
    }
    const timer = window.setInterval(() => {
      setOutputLevel(audioEngine.getOutputLevel());
    }, 65);
    return () => window.clearInterval(timer);
  }, [isPlaying]);

  if (!project || !timeline || !loc) return null;

  const stepAnchorKeys = Object.keys(project.score.stepSyncStartSecs ?? {});
  const anyAnchored =
    stepAnchorKeys.length > 0 ||
    project.score.measures.some((m) => m.syncStartSec !== null && m.syncStartSec !== undefined);

  const syncDiag = diagnoseAudioScoreSync(project, timeline, selection.trackId);
  const tapTargetMt =
    timeline.measureTimings[
      Math.max(0, Math.min(Math.max(0, timeline.measureTimings.length - 1), tapNextStepIndex))
    ] ?? null;

  const scrollTimelineByPage = (dir: -1 | 1) => {
    const el = scrollAreaRef.current;
    if (!el) return;
    el.scrollTo({
      left: Math.max(0, el.scrollLeft + dir * Math.max(200, el.clientWidth * 0.75)),
      behavior: "smooth",
    });
  };

  const centerOnPlayhead = () => {
    const el = scrollAreaRef.current;
    if (!el) return;
    const headPx = currentTimeSec * pxPerSec;
    el.scrollTo({
      left: Math.max(0, headPx - el.clientWidth * 0.4),
      behavior: "smooth",
    });
  };

  const fitTimelineToWindow = () => {
    const el = scrollAreaRef.current;
    const viewW = Math.max(320, el?.clientWidth ?? 900);
    const fitted = Math.max(4, Math.min(140, Math.floor(((viewW - 24) / Math.max(4, totalSec)) * 10) / 10));
    setPxPerSec(fitted);
    window.requestAnimationFrame(() => {
      if (scrollAreaRef.current) {
        scrollAreaRef.current.scrollLeft = 0;
        syncViewportState();
      }
    });
  };

  // Click / drag anywhere on the Full-Track Overview Bar to instantly jump AND pan viewport there!
  const startOverviewScrub = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const bar = overviewBarRef.current;
    if (!bar) return;
    const jumpFromClientX = (clientX: number) => {
      const rect = bar.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const targetSec = Math.min(timeline.totalDurationSec, frac * totalSec);
      seekTo(targetSec);
      const el = scrollAreaRef.current;
      if (el) {
        el.scrollLeft = Math.max(0, frac * timelineWidthPx - el.clientWidth * 0.5);
        syncViewportState();
      }
    };
    jumpFromClientX(e.clientX);
    const onMove = (ev: MouseEvent) => jumpFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // Grab-pan timeline horizontally via Middle-Mouse, Alt+Left-Drag, or dragging empty lane space
  const startTimelineGrabPan = (e: React.MouseEvent<HTMLDivElement>) => {
    const isMiddle = e.button === 1;
    const isAltLeft = e.button === 0 && e.altKey;
    const isEmptyBgLeft =
      e.button === 0 &&
      ((e.target as HTMLElement).dataset.panBg === "true" || e.target === scrollAreaRef.current);
    if (!isMiddle && !isAltLeft && !isEmptyBgLeft) return;

    const el = scrollAreaRef.current;
    if (!el) return;
    e.preventDefault();
    setIsGrabbingPan(true);
    const startX = e.clientX;
    const startScrollL = el.scrollLeft;

    const onMove = (ev: MouseEvent) => {
      el.scrollLeft = Math.max(0, startScrollL - (ev.clientX - startX));
      syncViewportState();
    };
    const onUp = () => {
      setIsGrabbingPan(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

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

  // Drag measure left-edge sync anchor (supports EVERY playback step including repeat passes!)
  const startMeasureAnchorDrag = (
    e: React.MouseEvent,
    stepIndex: number,
    initialMusicalStart: number
  ) => {
    e.stopPropagation();
    const startX = e.clientX;
    const onMove = (ev: MouseEvent) => {
      const deltaSec = (ev.clientX - startX) / pxPerSec;
      const nextSec = Math.max(0, Number((initialMusicalStart + deltaSec).toFixed(3)));
      setStepSyncAnchor(stepIndex, nextSec);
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

  // Compute nice ruler tick interval (adapts cleanly from zoomed-out 5-min overview up to 160 px/s)
  const secStep =
    pxPerSec >= 90 ? 1 : pxPerSec >= 45 ? 2 : pxPerSec >= 18 ? 5 : pxPerSec >= 9 ? 10 : 30;
  const rulerTicks: number[] = [];
  for (let s = 0; s <= totalSec; s += secStep) rulerTicks.push(s);

  const lensLeftPct = Math.max(0, Math.min(100, (viewportInfo.scrollLeft / Math.max(1, timelineWidthPx)) * 100));
  const lensWidthPct = Math.max(
    1.5,
    Math.min(100 - lensLeftPct, (viewportInfo.clientWidth / Math.max(1, timelineWidthPx)) * 100)
  );
  const playheadPct = Math.max(0, Math.min(100, (currentTimeSec / Math.max(0.1, totalSec)) * 100));
  const scoreEndPct = Math.max(0, Math.min(100, (timeline.scoreEndSec / Math.max(0.1, totalSec)) * 100));

  return (
    <section
      className={`${
        project.audioTracks.length > 0 || tapSyncMode ? "h-[296px]" : "h-[268px]"
      } min-w-0 shrink-0 bg-[#12151e] border-t border-[#232938] flex flex-col select-none z-10`}
    >
      {/* Transport & Audio Controls Bar */}
      <div className="h-10 shrink-0 bg-[#161a25] border-b border-[#232938] px-3 flex items-center justify-between gap-2.5 overflow-x-auto whitespace-nowrap">
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={() => void togglePlay()}
            className="w-8 h-7 shrink-0 rounded-md bg-blue-600 hover:bg-blue-500 text-white flex items-center justify-center shadow-sm transition"
            title="播放 / 暂停 (Space)"
          >
            {isStartingAudio ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : isPlaying ? (
              <Pause className="w-4 h-4" />
            ) : (
              <Play className="w-4 h-4 ml-0.5" />
            )}
          </button>
          <button
            onClick={() => void playFromSelectedMeasure()}
            className="px-2 h-7 shrink-0 rounded-md bg-[#202636] hover:bg-blue-600/35 border border-[#2c354c] text-blue-300 text-[11px] font-medium flex items-center gap-1 transition"
            title={`跳过预备拍与前段，直接从当前编辑的第 ${selection.measureIndex + 1} 小节立即播放试听 (Shift+Space)`}
          >
            <SkipForward className="w-3 h-3 shrink-0" />
            <span>播M{selection.measureIndex + 1}</span>
          </button>
          <button
            onClick={stopPlayback}
            className="w-7 h-7 shrink-0 rounded-md bg-[#202636] hover:bg-[#2a3247] text-zinc-300 flex items-center justify-center transition"
            title="停止并回到开头"
          >
            <Square className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => setLoopEnabled(!loopEnabled)}
            className={`w-7 h-7 shrink-0 rounded-md flex items-center justify-center transition ${
              loopEnabled
                ? "bg-blue-600/25 text-blue-300 border border-blue-500/40"
                : "bg-[#202636] text-zinc-400 hover:text-zinc-200"
            }`}
            title="循环播放"
          >
            <Repeat className="w-3.5 h-3.5" />
          </button>

          {/* Timecode & Measure Readout */}
          <div className="ml-1 px-2.5 py-1 rounded bg-[#0d1017] border border-[#232938] font-mono text-xs flex items-center gap-2 whitespace-nowrap shrink-0">
            <span className="text-blue-400 font-semibold">{formatTimecode(currentTimeSec)}</span>
            <span className="text-zinc-600">/</span>
            <span className="text-zinc-400">{formatTimecode(timeline.totalDurationSec)}</span>
            <span className="text-zinc-700">|</span>
            <span className="text-amber-300 text-[11px] whitespace-nowrap">
              {loc.phase === "count-in"
                ? `预备拍 ${loc.countInBeatIndex + 1}`
                : `M${loc.measureIndex + 1} · 拍 ${loc.beatNumberInMeasure}`}
            </span>
            {/* Live Audio Output Signal Meter */}
            <div
              data-audio-level={outputLevel.toFixed(3)}
              title={
                isPlaying
                  ? `实时音频输出电平: ${Math.round(outputLevel * 100)}% (${audioEngine.getContextState()})`
                  : "音频输出电平表（播放时跳动表示声音正在正常输出）"
              }
              className="ml-0.5 w-10 h-2.5 rounded-xs bg-[#181e2c] overflow-hidden flex items-center p-[1px]"
            >
              <div
                style={{ width: `${Math.round(outputLevel * 100)}%` }}
                className={`h-full rounded-xs transition-all duration-75 ${
                  outputLevel > 0.75
                    ? "bg-amber-400"
                    : outputLevel > 0.02
                      ? "bg-emerald-400"
                      : "bg-zinc-600"
                }`}
              />
            </div>
          </div>
        </div>

        {/* Built-in Score Synth, Metronome & Count-In quick toggles */}
        <div className="flex items-center gap-2 text-[11px] shrink-0">
          <div className="flex items-center gap-1.5 bg-[#0f131b] px-2 py-1 rounded border border-[#232938] shrink-0">
            <button
              onClick={() =>
                updateMixerSettings({
                  scoreSynthMuted: !project.scoreSynthMuted,
                  ...(project.scoreSynthMuted && project.scoreSynthVolume <= 0.05
                    ? { scoreSynthVolume: 0.8 }
                    : {}),
                })
              }
              className={`flex items-center gap-1 whitespace-nowrap ${
                project.scoreSynthMuted || project.scoreSynthVolume <= 0.01
                  ? "text-zinc-500 line-through"
                  : "text-emerald-400"
              }`}
              title="开关曲谱内置合成音预览"
            >
              <Music2 className="w-3.5 h-3.5 shrink-0" />
              <span>曲谱合成音</span>
            </button>
            <input
              type="range"
              min={0}
              max={1.5}
              step={0.05}
              value={project.scoreSynthVolume}
              onChange={(e) => {
                const v = Number(e.target.value);
                updateMixerSettings({
                  scoreSynthVolume: v,
                  ...(v > 0.02 && project.scoreSynthMuted ? { scoreSynthMuted: false } : {}),
                });
              }}
              className="w-13 h-1"
            />
          </div>

          <div className="flex items-center gap-1.5 bg-[#0f131b] px-2 py-1 rounded border border-[#232938] shrink-0">
            <button
              onClick={() => updateMixerSettings({ metronomeEnabled: !project.metronomeEnabled })}
              className={`flex items-center gap-1 whitespace-nowrap ${
                project.metronomeEnabled ? "text-amber-400" : "text-zinc-400 hover:text-zinc-200"
              }`}
              title="开关演奏节拍器"
            >
              <Activity className="w-3.5 h-3.5 shrink-0" />
              <span>节拍器</span>
            </button>
            <input
              type="range"
              min={0}
              max={1.5}
              step={0.05}
              value={project.metronomeVolume}
              onChange={(e) => updateMixerSettings({ metronomeVolume: Number(e.target.value) })}
              className="w-11 h-1"
            />
          </div>

          <button
            onClick={() =>
              updateVideoConfig({
                countInMeasures: project.videoConfig.countInMeasures > 0 ? 0 : 1,
              })
            }
            className={`px-2 py-1 rounded border text-[11px] flex items-center gap-1 whitespace-nowrap shrink-0 transition ${
              project.videoConfig.countInMeasures > 0
                ? "bg-indigo-500/20 border-indigo-400/40 text-indigo-300"
                : "bg-[#0f131b] border-[#232938] text-zinc-400 hover:text-zinc-200"
            }`}
            title="开关播放前的 1 小节预备拍倒计时（编辑试听时关闭预备拍可立即出声）"
          >
            <Timer className="w-3 h-3 shrink-0" />
            <span>{project.videoConfig.countInMeasures > 0 ? `预备拍${project.videoConfig.countInMeasures}` : "无预备拍"}</span>
          </button>
        </div>

        {/* Right: Zoom, Auto-Follow & Add Audio Track */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-400 shrink-0">
            <span className="hidden xl:inline">缩放</span>
            <input
              type="range"
              min={4}
              max={160}
              step={1}
              value={pxPerSec}
              onChange={(e) => setPxPerSec(Number(e.target.value))}
              className="w-20 h-1"
              title={`时间轴横向缩放 (${pxPerSec} px/s · 支持 Ctrl+滚轮缩放)`}
            />
            <button
              onClick={fitTimelineToWindow}
              className="px-1.5 py-0.5 rounded bg-[#202636] hover:bg-[#2b3349] text-zinc-300 text-[10px] flex items-center gap-1 whitespace-nowrap shrink-0 transition"
              title="一键缩放到一屏显示整首曲目与全部音轨"
            >
              <Maximize2 className="w-2.5 h-2.5 shrink-0" />
              全曲
            </button>
            <button
              onClick={() => setAutoFollow((v) => !v)}
              className={`px-1.5 py-0.5 rounded text-[10px] border whitespace-nowrap shrink-0 transition ${
                autoFollow
                  ? "bg-blue-600/20 border-blue-500/40 text-blue-300"
                  : "bg-[#202636] border-transparent text-zinc-400 hover:text-zinc-200"
              }`}
              title="播放或跳转小节时时间线自动跟随播放头"
            >
              跟随
            </button>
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
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-600/90 hover:bg-emerald-500 text-white text-xs font-medium whitespace-nowrap shrink-0 transition disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5 shrink-0" />
            {uploadingAudio ? "分析音频中..." : "添加音频轨道"}
          </button>
        </div>
      </div>

      {/* Audio-Score Rhythm Sync Diagnosis & Live Tap-Calibration Bar */}
      {(project.audioTracks.length > 0 || tapSyncMode) && (
        <div
          className={`h-7 shrink-0 border-b px-2.5 flex items-center justify-between gap-2 overflow-x-auto whitespace-nowrap text-[11px] ${
            tapSyncMode
              ? "bg-amber-950/65 border-amber-500/40"
              : syncDiag?.needsSync
                ? "bg-amber-950/35 border-amber-500/30"
                : "bg-[#121826] border-[#232938]"
          }`}
        >
          {tapSyncMode && tapTargetMt ? (
            <>
              <div className="flex items-center gap-2 shrink-0">
                <span className="px-1.5 py-0.5 rounded bg-amber-500 text-black font-bold text-[10px]">
                  实听打拍校准中
                </span>
                <span className="text-amber-100">
                  下一拍目标：
                  <b className="text-amber-300 ml-1">
                    第 {tapTargetMt.measureNumber} 小节
                    {tapTargetMt.passNumber > 1 ? ` (第${tapTargetMt.passNumber}遍)` : ""}
                  </b>
                  <span className="text-zinc-400 font-mono ml-1.5">
                    [步 {tapNextStepIndex + 1}/{timeline.measureTimings.length}]
                  </span>
                </span>
                <div className="flex items-center gap-0.5">
                  <button
                    onClick={() => setTapNextStepIndex(tapNextStepIndex - 1)}
                    disabled={tapNextStepIndex <= 0}
                    className="px-1.5 py-0.5 rounded bg-[#1e2536] hover:bg-[#2a334a] text-zinc-300 text-[10px] disabled:opacity-30"
                    title="退回上一步小节"
                  >
                    ← 上一小节
                  </button>
                  <button
                    onClick={() => setTapNextStepIndex(tapNextStepIndex + 1)}
                    disabled={tapNextStepIndex >= timeline.measureTimings.length - 1}
                    className="px-1.5 py-0.5 rounded bg-[#1e2536] hover:bg-[#2a334a] text-zinc-300 text-[10px] disabled:opacity-30"
                    title="跳过当前小节（未打拍的小节会自动按前后锚点平滑插值！）"
                  >
                    跳过 →
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {!isPlaying && (
                  <button
                    onClick={() => void togglePlay()}
                    className="px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-[10px] font-semibold flex items-center gap-1"
                  >
                    <Play className="w-3 h-3" />
                    开始放音跟拍
                  </button>
                )}
                <button
                  onClick={tapMeasureSyncAnchor}
                  className="px-3 py-0.5 rounded bg-amber-400 hover:bg-amber-300 text-black font-bold text-[11px] flex items-center gap-1 shadow-sm active:scale-95 transition"
                >
                  <Hand className="w-3 h-3" />
                  听到第 1 拍点此锁定 (快捷键 K)
                </button>
                <button
                  onClick={() => setTapSyncMode(false)}
                  className="px-2 py-0.5 rounded bg-black/40 hover:bg-black/60 border border-amber-400/40 text-amber-200 text-[10px]"
                >
                  完成退出 (Esc)
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2 shrink-0">
                {syncDiag?.needsSync ? (
                  <span className="flex items-center gap-1 text-amber-300 font-medium">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>音画同步检测：{syncDiag.reason}</span>
                  </span>
                ) : (
                  <span className="flex items-center gap-1 text-emerald-300 font-medium">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>音画同步：{syncDiag?.reason ?? "就绪"}</span>
                  </span>
                )}
              </div>

              {syncDiag && (
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={() => syncTempoAndStartToTrack(syncDiag.track.id)}
                    className="px-2 py-0.5 rounded bg-blue-600/85 hover:bg-blue-500 text-white text-[10px] font-medium transition"
                    title="将曲谱 BPM 设为音轨实测速度，并将第 1 小节对齐到音频首个起音点"
                  >
                    匹配速度+起音 (♩={syncDiag.resolvedBpm})
                  </button>
                  <button
                    onClick={() => autoAlignScoreToTrack(syncDiag.track.id)}
                    className="px-2 py-0.5 rounded bg-amber-500/90 hover:bg-amber-400 text-black text-[10px] font-semibold flex items-center gap-1 transition"
                    title="按展开后的真实演奏曲式（含反复与房子），将每个小节对齐到音频实测节拍网格"
                  >
                    <Magnet className="w-3 h-3" />
                    全曲逐小节对齐
                  </button>
                  <div className="flex items-center gap-0.5 bg-[#0d1017] px-1 py-0.5 rounded border border-[#232938]">
                    <button
                      onClick={() => syncTempoAndStartToTrack(syncDiag.track.id, 0.5)}
                      className="px-1 rounded hover:bg-[#232b3e] text-[10px] text-zinc-300"
                      title="当前曲谱速度减半 (÷2)"
                    >
                      ÷2
                    </button>
                    <button
                      onClick={() => syncTempoAndStartToTrack(syncDiag.track.id, 2)}
                      className="px-1 rounded hover:bg-[#232b3e] text-[10px] text-zinc-300"
                      title="当前曲谱速度加倍 (×2)"
                    >
                      ×2
                    </button>
                  </div>
                  <div className="flex items-center gap-0.5 bg-[#0d1017] px-1 py-0.5 rounded border border-[#232938]">
                    <button
                      onClick={() => nudgeAudioScoreSync(-0.05)}
                      className="px-1 rounded hover:bg-[#232b3e] text-[10px] text-zinc-300"
                      title="游标整体提前 50ms"
                    >
                      游标-50ms
                    </button>
                    <button
                      onClick={() => nudgeAudioScoreSync(0.05)}
                      className="px-1 rounded hover:bg-[#232b3e] text-[10px] text-zinc-300"
                      title="游标整体推迟 50ms"
                    >
                      +50ms
                    </button>
                  </div>
                  <button
                    onClick={() => setTapSyncMode(true)}
                    className="px-2 py-0.5 rounded bg-purple-600/30 hover:bg-purple-600/50 border border-purple-400/50 text-purple-200 text-[10px] font-medium flex items-center gap-1 transition"
                    title="边播放音频边按 K 键手动打拍校准（最适合自由速度/气口延长的独奏曲！）"
                  >
                    <Hand className="w-2.5 h-2.5" />
                    实听打拍 (K)
                  </button>
                  <button
                    onClick={() =>
                      updateMixerSettings({ metronomeEnabled: !project.metronomeEnabled })
                    }
                    className={`px-1.5 py-0.5 rounded border text-[10px] transition ${
                      project.metronomeEnabled
                        ? "bg-emerald-600/25 border-emerald-400/50 text-emerald-200"
                        : "bg-[#1b2131] border-[#293247] text-zinc-300 hover:text-white"
                    }`}
                    title="开启节拍器咔哒声与原音频叠放试听，直观检验每个小节拍点与游标是否严丝合缝"
                  >
                    对拍试听
                  </button>
                  {anyAnchored && (
                    <button
                      onClick={clearAllSyncAnchors}
                      className="px-1.5 py-0.5 rounded bg-[#1b2131] hover:bg-rose-500/20 text-rose-300 text-[10px]"
                      title="清除全部同步锚点"
                    >
                      重置锚点
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Full-Song Mini-Map & Fast-Jump Navigation Bar (Solves jumping directly to any part of long tracks!) */}
      <div className="h-6 shrink-0 bg-[#10141e] border-b border-[#232938] flex items-stretch min-w-0">
        <div className="w-[228px] shrink-0 border-r border-[#232938] px-2 flex items-center justify-between text-[10px] text-zinc-400 bg-[#131723]">
          <span className="font-medium text-zinc-300">全局进度快跳</span>
          <div className="flex items-center gap-0.5">
            <button
              onClick={() => scrollTimelineByPage(-1)}
              className="p-0.5 rounded hover:bg-[#232b3f] text-zinc-300"
              title="向左翻一屏时间线"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={centerOnPlayhead}
              className="px-1 py-0.5 rounded hover:bg-[#232b3f] text-zinc-300 flex items-center gap-0.5"
              title="将视野定位至当前播放头"
            >
              <Crosshair className="w-3 h-3 text-rose-400" />
              <span>定位</span>
            </button>
            <button
              onClick={() => scrollTimelineByPage(1)}
              className="p-0.5 rounded hover:bg-[#232b3f] text-zinc-300"
              title="向右翻一屏时间线"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div
          ref={overviewBarRef}
          onMouseDown={startOverviewScrub}
          title="点击或拖动任意位置，直接快速跳转到长曲目/长音轨的对应时间段并同步移动视野"
          className="flex-1 min-w-0 relative bg-[#0a0d14] cursor-pointer overflow-hidden group"
        >
          {/* Miniature score duration band */}
          <div
            style={{
              left: `${(timeline.countInSec / Math.max(0.1, totalSec)) * 100}%`,
              width: `${Math.max(0.5, scoreEndPct - (timeline.countInSec / Math.max(0.1, totalSec)) * 100)}%`,
            }}
            className="absolute top-1 h-1.5 rounded-sm bg-blue-500/30 pointer-events-none"
          />

          {/* Miniature audio track spans */}
          {project.audioTracks.map((tr, idx) => {
            const totalDur = Math.max(0.1, tr.duration || tr.analysis?.duration || 1);
            const trimStart = Math.max(0, tr.trimStartSec);
            const trimEnd = tr.trimEndSec > trimStart ? Math.min(totalDur, tr.trimEndSec) : totalDur;
            const clipDur = Math.max(0.1, trimEnd - trimStart);
            const startS = Math.max(0, timeline.countInSec + tr.offsetSec);
            const lPct = Math.min(100, (startS / Math.max(0.1, totalSec)) * 100);
            const wPct = Math.min(100 - lPct, (clipDur / Math.max(0.1, totalSec)) * 100);
            return (
              <div
                key={tr.id}
                style={{
                  left: `${lPct}%`,
                  width: `${Math.max(0.5, wPct)}%`,
                  top: `${11 + (idx % 2) * 5}px`,
                  backgroundColor: tr.muted ? "rgba(148,163,184,0.28)" : `${tr.color}88`,
                }}
                className="absolute h-1 rounded-sm pointer-events-none"
              />
            );
          })}

          {/* Elapsed time subtle tint */}
          <div
            style={{ width: `${playheadPct}%` }}
            className="absolute inset-y-0 left-0 bg-rose-500/10 pointer-events-none"
          />

          {/* Quarter-point timestamp hints */}
          {[0.25, 0.5, 0.75].map((q) => (
            <div
              key={q}
              style={{ left: `${q * 100}%` }}
              className="absolute inset-y-0 border-l border-white/5 pl-1 flex items-center text-[9px] font-mono text-zinc-600 pointer-events-none"
            >
              {formatTimecode(totalSec * q)}
            </div>
          ))}

          {/* Current Visible Viewport Window Lens */}
          <div
            style={{ left: `${lensLeftPct}%`, width: `${lensWidthPct}%` }}
            className="absolute inset-y-0.5 rounded-[3px] border border-sky-400/75 bg-sky-400/12 group-hover:border-sky-300 pointer-events-none transition-colors"
          />

          {/* Global Playhead Indicator on Overview */}
          <div
            style={{ left: `${playheadPct}%` }}
            className="absolute inset-y-0 w-0.5 bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.9)] pointer-events-none"
          />
        </div>
      </div>

      {/* Multi-Track Timeline Body */}
      <div className="flex-1 min-h-0 min-w-0 flex overflow-hidden">
        {/* Left Fixed Track Headers */}
        <div
          ref={leftHeadersRef}
          className="w-[228px] shrink-0 bg-[#141823] border-r border-[#232938] flex flex-col overflow-y-auto"
        >
          {/* Ruler Spacer */}
          <div className="h-6 shrink-0 sticky top-0 z-20 bg-[#141823] border-b border-[#232938] px-2.5 flex items-center justify-between text-[10px] text-zinc-500">
            <span>多轨时间轴（滚轮横向移动）</span>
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
        <div
          ref={scrollAreaRef}
          onScroll={syncViewportState}
          onMouseDown={startTimelineGrabPan}
          className={`timeline-scroll flex-1 min-w-0 overflow-x-auto overflow-y-auto bg-[#0d1017] relative ${
            isGrabbingPan ? "cursor-grabbing" : ""
          }`}
        >
          <div
            data-pan-bg="true"
            style={{ width: `${timelineWidthPx}px` }}
            className="relative min-h-full"
          >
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
                  {s >= 60 ? formatTimecode(s).replace(/\.0$/, "") : `${s}s`}
                </div>
              ))}
            </div>

            {/* Lane 1: Score Measures & Draggable Sync Anchors */}
            <div data-pan-bg="true" className="h-12 border-b border-[#232938] relative bg-[#10141f]">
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
                    {/* Draggable Left Sync Anchor Handle (works on EVERY playback step including repeat passes!) */}
                    <div
                      onMouseDown={(e) =>
                        startMeasureAnchorDrag(e, mt.stepIndex, mt.musicalStartSec)
                      }
                      className="absolute left-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-amber-400/70 z-10"
                      title={`拖动微调第 ${mt.measureNumber} 小节${mt.passNumber > 1 ? `（第 ${mt.passNumber} 遍）` : ""}与音频的同步起始时间`}
                    />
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
                    {mt.hasSyncAnchor && (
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

              const clipStartTimelineSec = timeline.countInSec + tr.offsetSec;
              const measureMarkersInClip = timeline.measureTimings.map(
                (mt) => mt.startSec - clipStartTimelineSec
              );

              return (
                <div
                  key={tr.id}
                  data-pan-bg="true"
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
                    <WaveformCanvas
                      track={tr}
                      widthPx={clipWidthPx}
                      heightPx={56}
                      measureMarkersInClipSec={measureMarkersInClip}
                    />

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
