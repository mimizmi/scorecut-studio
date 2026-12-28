import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Copy,
  LayoutGrid,
  Maximize2,
  Play,
  Plus,
  Rows3,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { audioEngine } from "../engine/audioEngine";
import { formatPitchLabel } from "../engine/musicTheory";
import { computeScoreLayout, getResolutionSize } from "../engine/scoreLayout";
import {
  hitTestScoreCanvas,
  onWatermarkImageReady,
  renderScoreFrame,
  type CanvasHitResult,
} from "../engine/scoreRenderer";
import {
  buildProjectTimeline,
  hasRepeatEnd,
  hasRepeatStart,
  resolveVoltaSpans,
} from "../engine/timingEngine";
import { useStudioStore } from "../store/useStudioStore";
import type { Pitch } from "../types/project";

interface ContextMenuState {
  x: number;
  y: number;
  hit: CanvasHitResult;
}

export const PreviewStage: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const isPlaying = useStudioStore((s) => s.isPlaying);
  const currentTimeSec = useStudioStore((s) => s.currentTimeSec);
  const pageOverride = useStudioStore((s) => s.pageOverride);
  const selection = useStudioStore((s) => s.selection);
  const pendingVolta = useStudioStore((s) => s.pendingVolta);
  const toolMode = useStudioStore((s) => s.toolMode);
  const showRefOverlay = useStudioStore((s) => s.showRefOverlay);

  const setCurrentTimeSec = useStudioStore((s) => s.setCurrentTimeSec);
  const setPageOverride = useStudioStore((s) => s.setPageOverride);
  const setShowRefOverlay = useStudioStore((s) => s.setShowRefOverlay);
  const setSelection = useStudioStore((s) => s.setSelection);
  const handleCanvasClick = useStudioStore((s) => s.handleCanvasClick);
  const seekToMeasure = useStudioStore((s) => s.seekToMeasure);
  const updateVideoConfig = useStudioStore((s) => s.updateVideoConfig);
  const toggleMeasureRepeatStart = useStudioStore((s) => s.toggleMeasureRepeatStart);
  const toggleMeasureRepeatEnd = useStudioStore((s) => s.toggleMeasureRepeatEnd);
  const startPendingVolta = useStudioStore((s) => s.startPendingVolta);
  const cancelPendingVolta = useStudioStore((s) => s.cancelPendingVolta);
  const applyVoltaRange = useStudioStore((s) => s.applyVoltaRange);
  const applyVoltaEnding = useStudioStore((s) => s.applyVoltaEnding);
  const extendVoltaEnding = useStudioStore((s) => s.extendVoltaEnding);
  const clearVoltaEnding = useStudioStore((s) => s.clearVoltaEnding);
  const toggleEventIntroParen = useStudioStore((s) => s.toggleEventIntroParen);
  const clearMeasureIntroParens = useStudioStore((s) => s.clearMeasureIntroParens);
  const addGraceNoteToSelected = useStudioStore((s) => s.addGraceNoteToSelected);
  const addMeasure = useStudioStore((s) => s.addMeasure);
  const duplicateMeasure = useStudioStore((s) => s.duplicateMeasure);
  const autoFillMeasureRests = useStudioStore((s) => s.autoFillMeasureRests);
  const deleteMeasure = useStudioStore((s) => s.deleteMeasure);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [fontsLoaded, setFontsLoaded] = useState(0);
  const [scrollYOverride, setScrollYOverride] = useState<number | null>(null);
  const [refPageIdx, setRefPageIdx] = useState(0);
  const [refZoom, setRefZoom] = useState(1);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [hoverMeasureIdx, setHoverMeasureIdx] = useState<number | null>(null);
  const [hoverGhost, setHoverGhost] = useState<{
    measureIndex: number;
    staffKey: string;
    x: number;
    y: number;
    pitch: Pitch;
  } | null>(null);

  const renderStateRef = useRef({ activePageIndex: 0, scrollOffsetY: 0, maxScrollY: 0 });
  const [renderedPageIndex, setRenderedPageIndex] = useState(0);

  const layoutModeRaw = project?.videoConfig.layoutMode ?? "page-flip";
  const isVerticalScroll =
    layoutModeRaw === "vertical-scroll" || (layoutModeRaw as string) === "horizontal-scroll";

  useEffect(() => {
    let active = true;
    const bump = () => {
      if (active) setFontsLoaded((n) => n + 1);
    };
    // Explicitly force-load Bravura SMuFL font so initial paint never shows fallback glyphs
    void document.fonts.load('60px "Bravura"', "\uE050\uE0A4").then(bump);
    void document.fonts.ready.then(bump);
    document.fonts.addEventListener("loadingdone", bump);
    const unsubWatermark = onWatermarkImageReady(bump);
    return () => {
      active = false;
      document.fonts.removeEventListener("loadingdone", bump);
      unsubWatermark();
    };
  }, []);

  // Reset manual scroll override when playback starts or layout changes
  useEffect(() => {
    if (isPlaying) {
      setScrollYOverride(null);
      setCtxMenu(null);
    }
  }, [isPlaying]);

  useEffect(() => {
    setScrollYOverride(null);
  }, [isVerticalScroll, project?.id]);

  // Close context menu on outside click / Escape
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [ctxMenu]);

  // Wheel scrolling inside canvas when paused in vertical-scroll mode
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !isVerticalScroll || isPlaying) return;
    const onWheel = (e: WheelEvent) => {
      const maxS = renderStateRef.current.maxScrollY;
      if (maxS <= 0) return;
      e.preventDefault();
      setScrollYOverride((prev) => {
        const cur = prev ?? renderStateRef.current.scrollOffsetY;
        return Math.max(0, Math.min(maxS, cur + e.deltaY * 0.9));
      });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [isVerticalScroll, isPlaying]);

  const resSize = useMemo(
    () => getResolutionSize(project?.videoConfig.resolution ?? "1920x1080"),
    [project?.videoConfig.resolution]
  );

  // Use crisp preview resolution scaled cleanly to target aspect ratio
  const canvasDims = useMemo(() => {
    const maxW = 1440;
    const scale = resSize.width > maxW ? maxW / resSize.width : 1;
    return {
      width: Math.round(resSize.width * scale),
      height: Math.round(resSize.height * scale),
    };
  }, [resSize]);

  const timeline = useMemo(() => {
    if (!project) return null;
    return buildProjectTimeline(project);
  }, [project]);

  const layout = useMemo(() => {
    if (!project || !timeline) return null;
    return computeScoreLayout(
      project.score,
      project.videoConfig,
      timeline,
      canvasDims.width,
      canvasDims.height
    );
  }, [project, timeline, canvasDims]);

  // 60fps playback animation + immediate redraw on any edit/state change
  useEffect(() => {
    if (!project || !timeline || !layout) return;
    let rafId = 0;
    let lastStoreSync = 0;

    const drawOnce = (tSec: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const targetW = Math.round(canvasDims.width * dpr);
      const targetH = Math.round(canvasDims.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      const res = renderScoreFrame(ctx, project.score, project.videoConfig, layout, timeline, {
        timeSec: tSec,
        isPlaying,
        pageOverride,
        scrollYOverride: !isPlaying ? scrollYOverride : null,
        editorSelection: selection,
        showEditorChrome: !isPlaying,
        pendingVoltaPreview:
          !isPlaying && pendingVolta
            ? {
                numbers: pendingVolta.numbers,
                startIdx: pendingVolta.startIdx,
                hoverEndIdx: hoverMeasureIdx,
              }
            : null,
        hoverGhost: !isPlaying && toolMode === "insert-note" ? hoverGhost : null,
      });
      ctx.restore();
      renderStateRef.current = res;
      setRenderedPageIndex((prev) => (prev === res.activePageIndex ? prev : res.activePageIndex));
    };

    if (!isPlaying) {
      drawOnce(currentTimeSec);
      return;
    }

    const loop = (nowMs: number) => {
      const t = audioEngine.getCurrentTimeSec();
      drawOnce(t);
      if (nowMs - lastStoreSync > 50) {
        lastStoreSync = nowMs;
        setCurrentTimeSec(t);
      }
      rafId = window.requestAnimationFrame(loop);
    };
    rafId = window.requestAnimationFrame(loop);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    project,
    timeline,
    layout,
    canvasDims,
    isPlaying,
    currentTimeSec,
    pageOverride,
    scrollYOverride,
    selection,
    pendingVolta,
    hoverMeasureIdx,
    toolMode,
    hoverGhost,
    fontsLoaded,
    setCurrentTimeSec,
  ]);

  const getLogicalCoords = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvasDims.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvasDims.height;
    return { x, y };
  };

  const hitTest = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!layout) return null;
    const pt = getLogicalCoords(e);
    if (!pt) return null;
    return hitTestScoreCanvas(
      layout,
      renderStateRef.current.activePageIndex,
      pt.x,
      pt.y,
      renderStateRef.current.scrollOffsetY,
      isVerticalScroll
    );
  };

  const onCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!layout || isPlaying) {
      if (hoverGhost) setHoverGhost(null);
      if (hoverMeasureIdx !== null) setHoverMeasureIdx(null);
      return;
    }
    if (pendingVolta) {
      const hit = hitTest(e);
      const nextM = hit ? hit.measureIndex : null;
      if (nextM !== hoverMeasureIdx) setHoverMeasureIdx(nextM);
      if (hoverGhost) setHoverGhost(null);
      return;
    }
    if (hoverMeasureIdx !== null) setHoverMeasureIdx(null);
    if (toolMode !== "insert-note") {
      if (hoverGhost) setHoverGhost(null);
      return;
    }
    const hit = hitTest(e);
    if (hit) {
      setHoverGhost({
        measureIndex: hit.measureIndex,
        staffKey: hit.staffKey,
        x: hit.snappedX,
        y: hit.snappedY,
        pitch: hit.clickedPitch,
      });
    } else if (hoverGhost) {
      setHoverGhost(null);
    }
  };

  const onCanvasMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    setCtxMenu(null);
    const hit = hitTest(e);
    if (hit) {
      handleCanvasClick(hit, e.shiftKey);
    }
  };

  const onCanvasDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const hit = hitTest(e);
    if (hit) {
      setScrollYOverride(null);
      seekToMeasure(hit.measureIndex);
    }
  };

  const onCanvasContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const hit = hitTest(e);
    if (!hit) return;
    const curMin = Math.min(
      selection.measureIndex,
      selection.endMeasureIndex ?? selection.measureIndex
    );
    const curMax = Math.max(
      selection.measureIndex,
      selection.endMeasureIndex ?? selection.measureIndex
    );
    const keepRange =
      curMax > curMin && hit.measureIndex >= curMin && hit.measureIndex <= curMax;
    if (!keepRange) {
      setSelection({
        measureIndex: hit.measureIndex,
        endMeasureIndex: null,
        partId: hit.partId,
        staffIndex: hit.staffIndex,
        eventId: hit.eventId,
      });
    }
    const clampedX = Math.min(window.innerWidth - 235, Math.max(8, e.clientX));
    const clampedY = Math.min(window.innerHeight - 400, Math.max(8, e.clientY));
    setCtxMenu({ x: clampedX, y: clampedY, hit });
  };

  if (!project || !layout) {
    return (
      <div className="flex-1 flex items-center justify-center bg-[#0b0d13] text-zinc-500 text-sm">
        正在初始化曲谱舞台...
      </div>
    );
  }

  const refImages = project.referenceImages ?? [];
  const totalPages = Math.max(1, layout.pages.length);
  const isPortrait = resSize.height > resSize.width;
  const ctxMeasure = ctxMenu ? project.score.measures[ctxMenu.hit.measureIndex] : null;
  const ctxEvent =
    ctxMenu && ctxMeasure && ctxMenu.hit.eventId
      ? (ctxMeasure.staves[ctxMenu.hit.staffKey]?.events.find(
          (e) => e.id === ctxMenu.hit.eventId
        ) ?? null)
      : null;
  const selMin = Math.min(
    selection.measureIndex,
    selection.endMeasureIndex ?? selection.measureIndex
  );
  const selMax = Math.max(
    selection.measureIndex,
    selection.endMeasureIndex ?? selection.measureIndex
  );
  const voltaSpans = resolveVoltaSpans(project.score.measures);
  const precedingVoltaForCtx = ctxMenu
    ? [...voltaSpans]
        .reverse()
        .find((sp) => sp.startIdx < ctxMenu.hit.measureIndex && sp.endIdx < ctxMenu.hit.measureIndex)
    : null;

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-[#0a0c12] relative">
      {/* Interactive Pending Volta Framing Banner */}
      {pendingVolta && !isPlaying && (
        <div className="absolute top-2.5 left-1/2 -translate-x-1/2 z-30 px-3.5 py-1.5 rounded-lg bg-amber-950/95 border border-amber-400/70 shadow-xl flex items-center gap-2.5 text-xs text-amber-100">
          <span className="font-semibold text-amber-300">
            正在框选 {pendingVolta.numbers}房子
          </span>
          <span>
            开头：第 <b>{pendingVolta.startIdx + 1}</b> 小节 → 请直接左键点击谱面上的<b>结尾小节</b>整段框住
            {hoverMeasureIdx !== null && (
              <span className="ml-1.5 text-amber-300 font-mono">
                (预览 M{Math.min(pendingVolta.startIdx, hoverMeasureIdx) + 1}–M
                {Math.max(pendingVolta.startIdx, hoverMeasureIdx) + 1})
              </span>
            )}
          </span>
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
            className="px-2 py-0.5 rounded bg-amber-500 hover:bg-amber-400 text-black font-semibold text-[11px] whitespace-nowrap"
          >
            设 M{selection.measureIndex + 1} 为结尾 ]
          </button>
          <button
            onClick={cancelPendingVolta}
            className="px-2 py-0.5 rounded bg-black/40 hover:bg-black/60 border border-amber-400/40 text-amber-200 text-[11px] whitespace-nowrap"
          >
            取消 (Esc)
          </button>
        </div>
      )}
      {/* Main Viewport: Optional Reference Image Side-by-Side Drawer + Score Canvas */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {showRefOverlay && refImages.length > 0 && (
          <aside className="w-[38%] min-w-[260px] max-w-[540px] shrink-0 bg-[#10131b] border-r border-[#242b3d] flex flex-col min-h-0">
            <div className="h-8 shrink-0 px-2.5 border-b border-[#22283a] flex items-center justify-between text-[11px] text-zinc-300">
              <div className="flex items-center gap-1.5">
                <BookOpen className="w-3.5 h-3.5 text-amber-400" />
                <span className="font-medium">对照原谱</span>
                {refImages.length > 1 && (
                  <div className="flex items-center gap-1 ml-1">
                    <button
                      onClick={() => setRefPageIdx((i) => Math.max(0, i - 1))}
                      disabled={refPageIdx <= 0}
                      className="p-0.5 rounded hover:bg-[#22283a] disabled:opacity-30"
                    >
                      <ChevronLeft className="w-3 h-3" />
                    </button>
                    <span className="font-mono text-[10px] text-zinc-400">
                      {refPageIdx + 1}/{refImages.length}
                    </span>
                    <button
                      onClick={() => setRefPageIdx((i) => Math.min(refImages.length - 1, i + 1))}
                      disabled={refPageIdx >= refImages.length - 1}
                      className="p-0.5 rounded hover:bg-[#22283a] disabled:opacity-30"
                    >
                      <ChevronRight className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setRefZoom((z) => Math.max(0.6, Number((z - 0.2).toFixed(2))))}
                  className="p-0.5 rounded hover:bg-[#22283a] text-zinc-400"
                  title="缩小原谱"
                >
                  <ZoomOut className="w-3 h-3" />
                </button>
                <span className="font-mono text-[10px] w-8 text-center text-zinc-400">
                  {Math.round(refZoom * 100)}%
                </span>
                <button
                  onClick={() => setRefZoom((z) => Math.min(2.6, Number((z + 0.2).toFixed(2))))}
                  className="p-0.5 rounded hover:bg-[#22283a] text-zinc-400"
                  title="放大原谱"
                >
                  <ZoomIn className="w-3 h-3" />
                </button>
                <button
                  onClick={() => setShowRefOverlay(false)}
                  className="p-0.5 rounded hover:bg-[#22283a] text-zinc-400 hover:text-white ml-1"
                  title="关闭原谱对照"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto p-2 bg-[#0c0f16]">
              <img
                src={refImages[Math.min(refPageIdx, refImages.length - 1)]}
                alt={`原谱第 ${refPageIdx + 1} 页`}
                style={{ width: `${Math.round(refZoom * 100)}%` }}
                className="max-w-none rounded shadow-lg bg-white"
              />
            </div>
          </aside>
        )}

        {/* Centered Score Canvas */}
        <div
          ref={containerRef}
          className="flex-1 min-w-0 min-h-0 overflow-auto flex items-center justify-center p-4 relative"
        >
          <div
            className="relative rounded-lg overflow-hidden shadow-2xl shadow-black/70 ring-1 ring-white/10 transition-transform duration-150"
            style={{
              aspectRatio: `${resSize.width} / ${resSize.height}`,
              height: isPortrait ? `${Math.round(88 * zoom)}%` : undefined,
              width: isPortrait ? undefined : `${Math.round(92 * zoom)}%`,
              maxHeight: zoom <= 1 ? "100%" : undefined,
              maxWidth: zoom <= 1 ? "100%" : undefined,
            }}
          >
            <canvas
              ref={canvasRef}
              onMouseMove={onCanvasMouseMove}
              onMouseLeave={() => {
                setHoverGhost(null);
                setHoverMeasureIdx(null);
              }}
              onMouseDown={onCanvasMouseDown}
              onDoubleClick={onCanvasDoubleClick}
              onContextMenu={onCanvasContextMenu}
              className={`w-full h-full block ${
                pendingVolta
                  ? "cursor-crosshair"
                  : toolMode === "insert-note"
                    ? "cursor-crosshair"
                    : toolMode === "insert-rest"
                      ? "cursor-cell"
                      : "cursor-pointer"
              }`}
            />

            {/* Subtle Hover Pitch Badge in Insert Mode */}
            {hoverGhost && !isPlaying && toolMode === "insert-note" && (
              <div className="pointer-events-none absolute top-2.5 right-2.5 px-2.5 py-1 rounded-md bg-blue-600/90 text-white text-xs font-mono font-semibold shadow-md">
                M{hoverGhost.measureIndex + 1} · {formatPitchLabel(hoverGhost.pitch)}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Stage Monitor Status Footer */}
      <div className="h-8 shrink-0 bg-[#12151e] border-t border-[#202636] px-3 flex items-center justify-between gap-2 overflow-x-auto whitespace-nowrap text-[11px] text-zinc-400 select-none">
        <div className="flex items-center gap-2.5 shrink-0">
          <span className="px-1.5 py-0.5 rounded bg-[#1b2030] text-zinc-300 font-mono whitespace-nowrap">
            {project.videoConfig.resolution} · {project.videoConfig.fps}fps
          </span>

          {/* Layout Mode Quick Switch */}
          <div className="flex items-center gap-1 bg-[#0d1017] p-0.5 rounded border border-[#232938] shrink-0">
            <button
              onClick={() => updateVideoConfig({ layoutMode: "page-flip" })}
              className={`flex items-center gap-1 px-2 py-0.5 rounded text-[11px] whitespace-nowrap transition ${
                !isVerticalScroll
                  ? "bg-[#242c40] text-blue-300 font-medium"
                  : "text-zinc-500 hover:text-zinc-300"
              }`}
              title="翻页高亮模式（整页静态呈现，适合演奏者看谱）"
            >
              <LayoutGrid className="w-3 h-3 shrink-0" />
              翻页高亮
            </button>
            <button
              onClick={() => updateVideoConfig({ layoutMode: "vertical-scroll" })}
              className={`flex items-center gap-1 px-2 py-0.5 rounded text-[11px] whitespace-nowrap transition ${
                isVerticalScroll
                  ? "bg-[#242c40] text-blue-300 font-medium"
                  : "text-zinc-500 hover:text-zinc-300"
              }`}
              title="纵向平滑滚动模式（随演奏行向下滚动，反复时自动平滑回跳）"
            >
              <Rows3 className="w-3 h-3 shrink-0" />
              纵向滚动
            </button>
          </div>

          {timeline && timeline.hasRepeats && (
            <span className="hidden xl:inline px-1.5 py-0.5 rounded bg-purple-500/15 border border-purple-500/30 text-purple-300 text-[10px]">
              含反复跳转 · 实播 {timeline.measureTimings.length} 小节
            </span>
          )}
        </div>

        {/* Page Navigator (in Page-Flip Mode) */}
        {!isVerticalScroll ? (
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => setPageOverride(Math.max(0, renderedPageIndex - 1))}
              disabled={renderedPageIndex <= 0 || isPlaying}
              className="p-0.5 rounded hover:bg-[#232938] disabled:opacity-30"
              title="上一页"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <span className="font-mono text-zinc-300 min-w-[74px] text-center">
              第 {renderedPageIndex + 1} / {totalPages} 页
            </span>
            <button
              onClick={() => setPageOverride(Math.min(totalPages - 1, renderedPageIndex + 1))}
              disabled={renderedPageIndex >= totalPages - 1 || isPlaying}
              className="p-0.5 rounded hover:bg-[#232938] disabled:opacity-30"
              title="下一页"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <div className="text-[10px] text-zinc-500">
            纵向滚动 · 共 {layout.allSystems.length} 行 · 滚轮浏览 / 右键加标记
          </div>
        )}

        {/* Zoom Controls */}
        <div className="flex items-center gap-1">
          <button
            onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.15).toFixed(2))))}
            className="p-1 rounded hover:bg-[#232938]"
            title="缩小画布"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono w-10 text-center text-zinc-300">{Math.round(zoom * 100)}%</span>
          <button
            onClick={() => setZoom((z) => Math.min(1.8, Number((z + 0.15).toFixed(2))))}
            className="p-1 rounded hover:bg-[#232938]"
            title="放大画布"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => setZoom(1)}
            className="p-1 rounded hover:bg-[#232938]"
            title="适应窗口"
          >
            <Maximize2 className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Right-Click Context Menu */}
      {ctxMenu && ctxMeasure && (
        <div
          onMouseDown={(e) => e.stopPropagation()}
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          className="fixed z-50 w-52 rounded-lg bg-[#171c28] border border-[#2d364d] shadow-2xl py-1.5 text-xs text-zinc-200 select-none"
        >
          <div className="px-3 py-1 text-[10px] font-mono text-zinc-400 border-b border-[#252c3f] mb-1">
            第 {ctxMeasure.number} 小节快捷标记
          </div>
          <button
            onClick={() => {
              setScrollYOverride(null);
              seekToMeasure(ctxMenu.hit.measureIndex);
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-blue-600/30 text-left"
          >
            <Play className="w-3 h-3 text-blue-400" />
            从这里播放
          </button>

          <div className="my-1 border-t border-[#232938]" />
          <button
            onClick={() => {
              toggleMeasureRepeatStart(ctxMenu.hit.measureIndex);
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 flex items-center justify-between hover:bg-[#242c42] text-left"
          >
            <span>反复起点 ||:</span>
            {hasRepeatStart(ctxMeasure) && <span className="text-purple-400 text-[10px]">已开</span>}
          </button>
          <button
            onClick={() => {
              toggleMeasureRepeatEnd(ctxMenu.hit.measureIndex);
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 flex items-center justify-between hover:bg-[#242c42] text-left"
          >
            <span>反复终点 :||</span>
            {hasRepeatEnd(ctxMeasure) && <span className="text-purple-400 text-[10px]">已开</span>}
          </button>
          {/* Volta Start-to-End Framing Actions */}
          {pendingVolta && (
            <div className="px-2 py-1 space-y-1 bg-amber-950/40 border-y border-amber-500/30">
              <button
                onClick={() => {
                  applyVoltaRange(
                    pendingVolta.startIdx,
                    ctxMenu.hit.measureIndex,
                    pendingVolta.numbers,
                    pendingVolta.openRight,
                    pendingVolta.autoRepeatEnd
                  );
                  setCtxMenu(null);
                }}
                className="w-full px-2 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-black font-semibold text-[11px] text-center"
              >
                设为 {pendingVolta.numbers}房子结尾 ]（框住 M
                {Math.min(pendingVolta.startIdx, ctxMenu.hit.measureIndex) + 1}–M
                {Math.max(pendingVolta.startIdx, ctxMenu.hit.measureIndex) + 1}）
              </button>
              <button
                onClick={() => {
                  cancelPendingVolta();
                  setCtxMenu(null);
                }}
                className="w-full px-2 py-0.5 rounded bg-[#21283b] hover:bg-[#2b344d] text-[10px] text-zinc-300"
              >
                取消房子框选
              </button>
            </div>
          )}

          {selMax > selMin &&
            ctxMenu.hit.measureIndex >= selMin &&
            ctxMenu.hit.measureIndex <= selMax && (
              <div className="px-2 py-1 grid grid-cols-2 gap-1 bg-blue-950/35 border-y border-blue-500/25">
                <button
                  onClick={() => {
                    applyVoltaRange(selMin, selMax, "1", false, true);
                    setCtxMenu(null);
                  }}
                  className="px-2 py-1 rounded bg-amber-500/25 hover:bg-amber-500/40 border border-amber-400/50 text-amber-200 text-[10px] font-medium"
                >
                  框选 M{selMin + 1}–{selMax + 1} 设1房
                </button>
                <button
                  onClick={() => {
                    applyVoltaRange(selMin, selMax, "2", true, false);
                    setCtxMenu(null);
                  }}
                  className="px-2 py-1 rounded bg-amber-500/25 hover:bg-amber-500/40 border border-amber-400/50 text-amber-200 text-[10px] font-medium"
                >
                  框选 M{selMin + 1}–{selMax + 1} 设2房
                </button>
              </div>
            )}

          <div className="px-2 pt-1 pb-0.5 grid grid-cols-2 gap-1">
            <button
              onClick={() => {
                startPendingVolta(ctxMenu.hit.measureIndex, "1", false, true);
                setCtxMenu(null);
              }}
              className="px-2 py-1 rounded bg-amber-500/20 hover:bg-amber-500/35 border border-amber-500/40 text-amber-200 text-[11px] font-medium"
              title="以此小节作为 1 房子开头，接着点击结尾小节一键整段框住"
            >
              1房子：设开头 [
            </button>
            <button
              onClick={() => {
                startPendingVolta(ctxMenu.hit.measureIndex, "2", true, false);
                setCtxMenu(null);
              }}
              className="px-2 py-1 rounded bg-amber-500/20 hover:bg-amber-500/35 border border-amber-500/40 text-amber-200 text-[11px] font-medium"
              title="以此小节作为 2 房子开头，接着点击结尾小节一键整段框住"
            >
              2房子：设开头 [
            </button>
          </div>

          {precedingVoltaForCtx && !pendingVolta && (
            <div className="px-2 py-0.5">
              <button
                onClick={() => {
                  const isFirst =
                    precedingVoltaForCtx.numbers === "1" ||
                    precedingVoltaForCtx.numbers === "1,2";
                  applyVoltaRange(
                    precedingVoltaForCtx.startIdx,
                    ctxMenu.hit.measureIndex,
                    precedingVoltaForCtx.numbers,
                    precedingVoltaForCtx.openRight,
                    isFirst
                  );
                  setCtxMenu(null);
                }}
                className="w-full px-2 py-1 rounded bg-[#21283b] hover:bg-amber-600/35 border border-amber-500/30 text-amber-200 text-[10px]"
              >
                {precedingVoltaForCtx.numbers}房子结尾至此 ]（框住 M
                {precedingVoltaForCtx.startIdx + 1}–M{ctxMenu.hit.measureIndex + 1}）
              </button>
            </div>
          )}

          <div className="px-2 py-0.5 grid grid-cols-2 gap-1">
            <button
              onClick={() => {
                applyVoltaEnding(ctxMenu.hit.measureIndex, "1", 1, false);
                setCtxMenu(null);
              }}
              className="px-2 py-1 rounded bg-[#21283b] hover:bg-amber-600/40 text-[10px] text-zinc-300"
            >
              单小节 1房子
            </button>
            <button
              onClick={() => {
                applyVoltaEnding(ctxMenu.hit.measureIndex, "2", 1, true);
                setCtxMenu(null);
              }}
              className="px-2 py-1 rounded bg-[#21283b] hover:bg-amber-600/40 text-[10px] text-zinc-300"
            >
              单小节 2房子
            </button>
          </div>
          {ctxMeasure.ending && (
            <div className="px-2 pb-1 grid grid-cols-2 gap-1">
              <button
                onClick={() => {
                  extendVoltaEnding(ctxMenu.hit.measureIndex, 1);
                  setCtxMenu(null);
                }}
                className="px-2 py-1 rounded bg-[#21283b] hover:bg-blue-600/40 text-[11px]"
              >
                延长房子 →
              </button>
              <button
                onClick={() => {
                  clearVoltaEnding(ctxMenu.hit.measureIndex);
                  setCtxMenu(null);
                }}
                className="px-2 py-1 rounded bg-[#21283b] hover:bg-rose-600/40 text-[11px]"
              >
                清除房子
              </button>
            </div>
          )}
          <div className="px-2 py-1 grid grid-cols-2 gap-1">
            <button
              onClick={() => {
                toggleEventIntroParen("start", {
                  measureIndex: ctxMenu.hit.measureIndex,
                  partId: ctxMenu.hit.partId,
                  staffIndex: ctxMenu.hit.staffIndex,
                  eventId: ctxMenu.hit.eventId,
                  subBeatIndex: ctxMenu.hit.subBeatIndex,
                });
                setCtxMenu(null);
              }}
              className={`px-2 py-1 rounded text-[11px] ${
                (ctxEvent ? ctxEvent.introParenStart : ctxMeasure.introParenStart)
                  ? "bg-blue-600/40 text-blue-200"
                  : "bg-[#21283b] hover:bg-[#2a334b]"
              }`}
              title="在当前点击的音符/休止符前添加前奏左括号 (（支持小节内任意位置）"
            >
              {ctxEvent ? "此音符前加 (" : "前奏左括号 ("}
            </button>
            <button
              onClick={() => {
                toggleEventIntroParen("end", {
                  measureIndex: ctxMenu.hit.measureIndex,
                  partId: ctxMenu.hit.partId,
                  staffIndex: ctxMenu.hit.staffIndex,
                  eventId: ctxMenu.hit.eventId,
                  subBeatIndex: ctxMenu.hit.subBeatIndex,
                });
                setCtxMenu(null);
              }}
              className={`px-2 py-1 rounded text-[11px] ${
                (ctxEvent ? ctxEvent.introParenEnd : ctxMeasure.introParenEnd)
                  ? "bg-blue-600/40 text-blue-200"
                  : "bg-[#21283b] hover:bg-[#2a334b]"
              }`}
              title="在当前点击的音符/休止符后添加前奏右括号 )（支持小节内任意位置，不再强制贴到小节末尾）"
            >
              {ctxEvent ? "此音符后加 )" : "前奏右括号 )"}
            </button>
          </div>
          {(ctxMeasure.introParenStart ||
            ctxMeasure.introParenEnd ||
            Object.values(ctxMeasure.staves).some((st) =>
              st.events.some((ev) => ev.introParenStart || ev.introParenEnd)
            )) && (
            <div className="px-2 pb-1">
              <button
                onClick={() => {
                  clearMeasureIntroParens(ctxMenu.hit.measureIndex);
                  setCtxMenu(null);
                }}
                className="w-full px-2 py-0.5 rounded bg-[#21283b] hover:bg-rose-600/30 text-[10px] text-zinc-300"
              >
                清除本小节前奏括号 ()
              </button>
            </div>
          )}

          {ctxMenu.hit.eventId && (
            <>
              <div className="my-1 border-t border-[#232938]" />
              <button
                onClick={() => {
                  addGraceNoteToSelected();
                  setCtxMenu(null);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#242c42] text-left"
              >
                <Sparkles className="w-3 h-3 text-amber-400" />
                添加前倚音
              </button>
            </>
          )}

          <div className="my-1 border-t border-[#232938]" />
          <button
            onClick={() => {
              addMeasure(ctxMenu.hit.measureIndex);
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#242c42] text-left"
          >
            <Plus className="w-3 h-3 text-emerald-400" />
            后插小节
          </button>
          <button
            onClick={() => {
              duplicateMeasure(ctxMenu.hit.measureIndex);
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#242c42] text-left"
          >
            <Copy className="w-3 h-3 text-blue-400" />
            复制小节
          </button>
          <button
            onClick={() => {
              autoFillMeasureRests(ctxMenu.hit.measureIndex);
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#242c42] text-left"
          >
            <Sparkles className="w-3 h-3 text-sky-400" />
            补齐休止符
          </button>
          <button
            onClick={() => {
              deleteMeasure(ctxMenu.hit.measureIndex);
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-rose-600/30 text-rose-300 text-left"
          >
            <Trash2 className="w-3 h-3" />
            删除小节
          </button>
        </div>
      )}
    </div>
  );
};
