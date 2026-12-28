import type {
  Pitch,
  ScoreDocument,
  SelectionState,
  VideoConfig,
  VideoTheme,
} from "../types/project";
import { KEY_LABELS, pitchForStaffStep, pitchToJianpu, staffStepForPitch } from "./musicTheory";
import type {
  BeamGroupLayout,
  EventLayout,
  MeasureLayout,
  PageLayout,
  ScoreLayout,
  StaffRowLayout,
} from "./scoreLayout";
import { formatTimecode, locatePlayhead, type TimelineMap } from "./timingEngine";

export interface ThemePalette {
  bg: string;
  bgGradientBottom: string;
  paperCard: string;
  ink: string;
  mutedInk: string;
  staffLine: string;
  barline: string;
  chordColor: string;
  lyricColor: string;
  jianpuColor: string;
  measureNumColor: string;
  rehearsalBg: string;
  rehearsalBorder: string;
  progressTrack: string;
  countInBg: string;
  countInText: string;
  isDark: boolean;
}

export const THEME_PALETTES: Record<VideoTheme, ThemePalette> = {
  "concert-ivory": {
    bg: "#faf6ee",
    bgGradientBottom: "#f5efe2",
    paperCard: "#fcfaf3",
    ink: "#141210",
    mutedInk: "#575047",
    staffLine: "#47423c",
    barline: "#1c1917",
    chordColor: "#b45309",
    lyricColor: "#26221e",
    jianpuColor: "#141210",
    measureNumColor: "#8c8276",
    rehearsalBg: "#efe6d5",
    rehearsalBorder: "#a89882",
    progressTrack: "#e5dccb",
    countInBg: "rgba(24, 21, 19, 0.9)",
    countInText: "#faf7f0",
    isDark: false,
  },
  "pure-white": {
    bg: "#ffffff",
    bgGradientBottom: "#fcfdff",
    paperCard: "#ffffff",
    ink: "#0f1115",
    mutedInk: "#4b5563",
    staffLine: "#3f4754",
    barline: "#111827",
    chordColor: "#0369a1",
    lyricColor: "#1f2937",
    jianpuColor: "#0f1115",
    measureNumColor: "#94a3b8",
    rehearsalBg: "#f1f5f9",
    rehearsalBorder: "#94a3b8",
    progressTrack: "#e2e8f0",
    countInBg: "rgba(15, 23, 42, 0.9)",
    countInText: "#f8fafc",
    isDark: false,
  },
  "stage-dark": {
    bg: "#101218",
    bgGradientBottom: "#151923",
    paperCard: "#151821",
    ink: "#f8fafc",
    mutedInk: "#94a3b8",
    staffLine: "#64748b",
    barline: "#e2e8f0",
    chordColor: "#fbbf24",
    lyricColor: "#cbd5e1",
    jianpuColor: "#f8fafc",
    measureNumColor: "#64748b",
    rehearsalBg: "#1e293b",
    rehearsalBorder: "#475569",
    progressTrack: "#262d3d",
    countInBg: "rgba(15, 23, 42, 0.94)",
    countInText: "#f8fafc",
    isDark: true,
  },
  "midnight-blue": {
    bg: "#0b132b",
    bgGradientBottom: "#121f40",
    paperCard: "#101c3a",
    ink: "#f1f6ff",
    mutedInk: "#93a8d0",
    staffLine: "#526c9c",
    barline: "#d2e1fa",
    chordColor: "#38bdf8",
    lyricColor: "#cbd8f0",
    jianpuColor: "#f1f6ff",
    measureNumColor: "#6d84b0",
    rehearsalBg: "#1b2d57",
    rehearsalBorder: "#4e6796",
    progressTrack: "#1e325c",
    countInBg: "rgba(11, 19, 43, 0.94)",
    countInText: "#eef4ff",
    isDark: true,
  },
};

// Lightweight synchronous cache for Data-URL watermark logos / seals
const watermarkImageCache = new Map<string, HTMLImageElement>();
const watermarkImageListeners = new Set<() => void>();

export function onWatermarkImageReady(cb: () => void): () => void {
  watermarkImageListeners.add(cb);
  return () => {
    watermarkImageListeners.delete(cb);
  };
}

export async function preloadWatermarkImage(dataUrl: string | null | undefined): Promise<HTMLImageElement | null> {
  if (!dataUrl || typeof Image === "undefined") return null;
  const cached = watermarkImageCache.get(dataUrl);
  if (cached && cached.complete && cached.naturalWidth > 0) return cached;

  return await new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.onload = () => {
      watermarkImageCache.set(dataUrl, img);
      watermarkImageListeners.forEach((fn) => fn());
      resolve(img);
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

function getCachedWatermarkImage(dataUrl: string | null | undefined): HTMLImageElement | null {
  if (!dataUrl || typeof Image === "undefined") return null;
  const existing = watermarkImageCache.get(dataUrl);
  if (existing) {
    return existing.complete && existing.naturalWidth > 0 ? existing : null;
  }
  const img = new Image();
  img.onload = () => {
    watermarkImageListeners.forEach((fn) => fn());
  };
  img.src = dataUrl;
  watermarkImageCache.set(dataUrl, img);
  return img.complete && img.naturalWidth > 0 ? img : null;
}

/**
 * Render subtle diagonal tiled anti-piracy watermark across the score background
 * so screenshots cannot easily crop out authorship while keeping notes 100% legible.
 */
function drawTiledWatermarkLayer(
  ctx: CanvasRenderingContext2D,
  score: ScoreDocument,
  config: VideoConfig,
  width: number,
  height: number,
  scale: number,
  palette: ThemePalette
) {
  if (!config.watermarkEnabled || !config.watermarkTiled) return;
  const mainText = (config.watermarkText ?? "").trim() || (score.composer ? `© ${score.composer}` : `© ${score.title}`);
  const subText = (config.watermarkSubtext ?? "").trim();
  const fullTileLabel = subText ? `${mainText}  ·  ${subText}` : mainText;
  if (!fullTileLabel) return;

  const wmScale = Math.max(0.6, Math.min(2.2, config.watermarkScale ?? 1.0));
  const rawOpacity = Math.max(0.06, Math.min(0.95, config.watermarkOpacity ?? 0.48));
  // Keep tiled background layer gentle (4.5%..18%) so notation readability stays crystal clear
  const tileAlpha = Math.max(0.045, Math.min(0.18, rawOpacity * 0.24));
  const baseCol = (config.watermarkColor ?? "").trim() || palette.ink;

  ctx.save();
  ctx.globalAlpha = tileAlpha;
  ctx.fillStyle = baseCol;
  const fontSize = Math.max(13, Math.round(21 * scale * wmScale));
  ctx.font = `600 ${fontSize}px "PingFang SC", "Microsoft YaHei UI", "Inter", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const textW = ctx.measureText(fullTileLabel).width;
  const stepX = Math.max(Math.round(280 * scale), Math.round(textW + 135 * scale));
  const stepY = Math.max(Math.round(165 * scale), Math.round(fontSize * 6.8));

  ctx.translate(width / 2, height / 2);
  ctx.rotate((-21 * Math.PI) / 180);

  const diag = Math.hypot(width, height);
  let rowIdx = 0;
  for (let y = -diag * 0.6; y <= diag * 0.6; y += stepY) {
    const xShift = (rowIdx % 2) * (stepX * 0.5);
    for (let x = -diag * 0.65; x <= diag * 0.65; x += stepX) {
      ctx.fillText(fullTileLabel, x + xShift, y);
    }
    rowIdx++;
  }
  ctx.restore();
}

/**
 * Render primary authorship / copyright corner or center watermark (supports Subtle Ink,
 * Broadcast Capsule Badge, Traditional Vermilion Chinese Seal, and custom Logo/Avatar/QR image).
 */
function drawAuthorshipWatermarkOverlay(
  ctx: CanvasRenderingContext2D,
  score: ScoreDocument,
  config: VideoConfig,
  layout: ScoreLayout,
  palette: ThemePalette
) {
  if (!config.watermarkEnabled) return;

  const mainText =
    (config.watermarkText ?? "").trim() ||
    (config.watermarkImage ? "" : score.composer ? `© ${score.composer}` : `© ${score.title}`);
  const subText = (config.watermarkSubtext ?? "").trim();
  const logoImg = getCachedWatermarkImage(config.watermarkImage);

  if (!mainText && !subText && !logoImg) return;

  const { width, height, scale } = layout;
  const isPortrait = height > width;
  const pos = config.watermarkPosition ?? "bottom-right";
  const style = config.watermarkStyle ?? "badge";
  const wmScale = Math.max(0.6, Math.min(2.2, config.watermarkScale ?? 1.0));
  const opacity = Math.max(0.08, Math.min(0.98, config.watermarkOpacity ?? 0.48));
  const customCol = (config.watermarkColor ?? "").trim();

  const mainFontPx = Math.max(12, Math.round(18 * scale * wmScale));
  const subFontPx = Math.max(10, Math.round(13.5 * scale * wmScale));
  const mainFont =
    style === "seal"
      ? `700 ${mainFontPx}px "STKaiti", "KaiTi", "Songti SC", "SimSun", "PingFang SC", serif`
      : `600 ${mainFontPx}px "PingFang SC", "Microsoft YaHei UI", "Inter", sans-serif`;
  const subFont = `500 ${subFontPx}px "PingFang SC", "Microsoft YaHei UI", "Inter", sans-serif`;

  ctx.save();
  ctx.font = mainFont;
  const mainW = mainText ? ctx.measureText(mainText).width : 0;
  ctx.font = subFont;
  const subW = subText ? ctx.measureText(subText).width : 0;

  const textBlockW = Math.max(mainW, subW);
  const lineGap = mainText && subText ? Math.round(4 * scale * wmScale) : 0;
  const textBlockH =
    (mainText ? mainFontPx * 1.15 : 0) + (subText ? subFontPx * 1.15 : 0) + lineGap;

  const logoSize = logoImg
    ? Math.max(
        Math.round(26 * scale * wmScale),
        Math.round(Math.max(textBlockH, mainFontPx * 1.55))
      )
    : 0;
  const logoGap = logoImg && (mainText || subText) ? Math.round(10 * scale * wmScale) : 0;

  const padX =
    style === "subtle"
      ? Math.round(6 * scale * wmScale)
      : Math.round(14 * scale * wmScale);
  const padY =
    style === "subtle"
      ? Math.round(4 * scale * wmScale)
      : Math.round(9 * scale * wmScale);

  const boxW = Math.round(logoSize + logoGap + textBlockW + padX * 2);
  const boxH = Math.round(Math.max(logoSize, textBlockH) + padY * 2);

  const marginX = Math.round((isPortrait ? 38 : 54) * scale);
  const topSafeY = Math.round(20 * scale);
  const bottomSafeY =
    (config.showProgressBar ? layout.footerHeight : Math.round(16 * scale)) +
    Math.round(14 * scale);

  let bx = width - marginX - boxW;
  let by = height - bottomSafeY - boxH;
  if (pos === "bottom-left") {
    bx = marginX;
    by = height - bottomSafeY - boxH;
  } else if (pos === "top-right") {
    bx = width - marginX - boxW;
    by = topSafeY;
  } else if (pos === "top-left") {
    bx = marginX;
    by = topSafeY;
  } else if (pos === "center") {
    bx = Math.round((width - boxW) / 2);
    by = Math.round((height - boxH) / 2);
  }

  ctx.globalAlpha = opacity;

  // Draw Container Background / Border per Style
  if (style === "badge") {
    ctx.fillStyle = palette.isDark ? "rgba(15, 23, 42, 0.72)" : "rgba(255, 255, 255, 0.78)";
    ctx.strokeStyle = customCol
      ? hexToRgba(customCol, 0.42)
      : palette.isDark
        ? "rgba(148, 163, 184, 0.34)"
        : "rgba(30, 41, 59, 0.22)";
    ctx.lineWidth = Math.max(1.2, 1.4 * scale);
    drawRoundedRect(ctx, bx, by, boxW, boxH, Math.min(boxH / 2, Math.round(11 * scale * wmScale)));
    ctx.fill();
    ctx.stroke();
  } else if (style === "seal") {
    const sealCol = customCol || (palette.isDark ? "#f87171" : "#b91c1c");
    ctx.fillStyle = palette.isDark ? "rgba(127, 29, 29, 0.24)" : "rgba(254, 242, 242, 0.82)";
    ctx.strokeStyle = sealCol;
    ctx.lineWidth = Math.max(2, 2.2 * scale);
    drawRoundedRect(ctx, bx, by, boxW, boxH, Math.round(4 * scale));
    ctx.fill();
    ctx.stroke();
    const inset = Math.max(2.5, Math.round(3.2 * scale));
    ctx.lineWidth = Math.max(0.9, 1.0 * scale);
    drawRoundedRect(ctx, bx + inset, by + inset, boxW - inset * 2, boxH - inset * 2, Math.round(2 * scale));
    ctx.stroke();
  }

  const fgCol =
    customCol ||
    (style === "seal" ? (palette.isDark ? "#fca5a5" : "#b91c1c") : palette.ink);
  const subCol =
    customCol
      ? hexToRgba(customCol, 0.85)
      : style === "seal"
        ? palette.isDark
          ? "#fecaca"
          : "#991b1b"
        : palette.mutedInk;

  let contentX = bx + padX;
  const centerY = by + boxH / 2;

  if (logoImg && logoSize > 0) {
    const ly = Math.round(centerY - logoSize / 2);
    ctx.save();
    drawRoundedRect(ctx, contentX, ly, logoSize, logoSize, Math.round(5 * scale));
    ctx.clip();
    ctx.drawImage(logoImg, contentX, ly, logoSize, logoSize);
    ctx.restore();
    contentX += logoSize + logoGap;
  }

  if (mainText || subText) {
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    if (mainText && subText) {
      const topLineY = centerY - textBlockH / 2 + (mainFontPx * 1.15) / 2;
      const botLineY = topLineY + (mainFontPx * 1.15) / 2 + lineGap + (subFontPx * 1.15) / 2;
      ctx.font = mainFont;
      ctx.fillStyle = fgCol;
      ctx.fillText(mainText, contentX, topLineY);
      ctx.font = subFont;
      ctx.fillStyle = subCol;
      ctx.fillText(subText, contentX, botLineY);
    } else if (mainText) {
      ctx.font = mainFont;
      ctx.fillStyle = fgCol;
      ctx.fillText(mainText, contentX, centerY);
    } else if (subText) {
      ctx.font = subFont;
      ctx.fillStyle = subCol;
      ctx.fillText(subText, contentX, centerY);
    }
  }

  ctx.restore();
}

const SMUFL = {
  trebleClef: "\uE050",
  bassClef: "\uE062",
  altoClef: "\uE05C",
  noteWhole: "\uE0A2",
  noteHalf: "\uE0A3",
  noteBlack: "\uE0A4",
  quarterNoteSym: "\uE1D5",
  sharp: "\uE262",
  flat: "\uE260",
  natural: "\uE261",
  doubleSharp: "\uE263",
  doubleFlat: "\uE264",
  restWhole: "\uE4E3",
  restHalf: "\uE4E4",
  restQuarter: "\uE4E5",
  rest8th: "\uE4E6",
  rest16th: "\uE4E7",
  rest32nd: "\uE4E8",
  flag8Up: "\uE240",
  flag8Down: "\uE241",
  flag16Up: "\uE242",
  flag16Down: "\uE243",
  flag32Up: "\uE244",
  flag32Down: "\uE245",
  fermataAbove: "\uE4C0",
  segno: "\uE047",
  coda: "\uE048",
  timeDigits: [
    "\uE080", "\uE081", "\uE082", "\uE083", "\uE084",
    "\uE085", "\uE086", "\uE087", "\uE088", "\uE089",
  ],
};

const SHARP_STEPS: Record<"treble" | "bass" | "alto", number[]> = {
  treble: [8, 5, 9, 6, 3, 7, 4],
  bass: [6, 3, 7, 4, 1, 5, 2],
  alto: [7, 4, 8, 5, 2, 6, 3],
};
const FLAT_STEPS: Record<"treble" | "bass" | "alto", number[]> = {
  treble: [4, 7, 3, 6, 2, 5, 1],
  bass: [2, 5, 1, 4, 0, 3, -1],
  alto: [3, 6, 2, 5, 1, 4, 0],
};

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return `rgba(37, 99, 235, ${alpha})`;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

/**
 * Draw an authentic tapered musical slur/tie arc (thin tips, thicker graceful belly).
 */
function drawTaperedArc(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  archHeight: number,
  thickness: number,
  color: string
) {
  const midX = (x1 + x2) / 2;
  const midY = (y1 + y2) / 2;
  const dir = archHeight >= 0 ? -1 : 1; // positive archHeight -> curves upward
  const h = Math.abs(archHeight);
  const outerCtrlY = midY + dir * (h + thickness * 0.65);
  const innerCtrlY = midY + dir * Math.max(2, h - thickness * 0.55);

  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.quadraticCurveTo(midX, outerCtrlY, x2, y2);
  ctx.quadraticCurveTo(midX, innerCtrlY, x1, y1);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/**
 * Draw authentic wavy mordent / trill ornament (~) above a Jianpu digit or staff note.
 */
function drawMordentWave(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  color: string,
  longTrill = false
) {
  const peaks = longTrill ? 3 : 2;
  const stepW = size * 0.145;
  const totalW = stepW * peaks * 2;
  const startX = cx - totalW / 2;
  const amp = size * 0.088;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2.0, size * 0.062);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(startX, cy + amp * 0.35);
  for (let i = 0; i < peaks; i++) {
    const x0 = startX + i * stepW * 2;
    ctx.lineTo(x0 + stepW * 0.65, cy - amp);
    ctx.lineTo(x0 + stepW * 1.35, cy + amp * 0.75);
    ctx.lineTo(x0 + stepW * 2.0, cy - amp * 0.55);
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * Draw authentic breath mark "v" (换气记号) cleanly like published flute/vocal scores.
 */
function drawBreathMark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  color: string
) {
  const halfW = size * 0.14;
  const h = size * 0.26;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.8, size * 0.055);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(x - halfW, y - h);
  ctx.lineTo(x, y);
  ctx.lineTo(x + halfW, y - h);
  ctx.stroke();
  ctx.restore();
}

function drawCurlyBrace(
  ctx: CanvasRenderingContext2D,
  x: number,
  topY: number,
  bottomY: number,
  width: number,
  color: string
) {
  const midY = (topY + bottomY) / 2;
  const h = bottomY - topY;
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, topY);
  ctx.bezierCurveTo(
    x - width * 1.15, topY + h * 0.08,
    x + width * 0.25, midY - h * 0.14,
    x - width * 0.95, midY
  );
  ctx.bezierCurveTo(
    x + width * 0.25, midY + h * 0.14,
    x - width * 1.15, bottomY - h * 0.08,
    x, bottomY
  );
  ctx.bezierCurveTo(
    x - width * 0.72, bottomY - h * 0.08,
    x + width * 0.55, midY + h * 0.13,
    x - width * 0.58, midY
  );
  ctx.bezierCurveTo(
    x + width * 0.55, midY - h * 0.13,
    x - width * 0.72, topY + h * 0.08,
    x, topY
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawTimeSigNumber(
  ctx: CanvasRenderingContext2D,
  val: number,
  centerX: number,
  y: number,
  smuflFont: string,
  color: string
) {
  const glyphs = String(val)
    .split("")
    .map((ch) => SMUFL.timeDigits[Number(ch)] ?? ch)
    .join("");
  ctx.save();
  ctx.font = smuflFont;
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(glyphs, centerX, y);
  ctx.restore();
}

function drawStackedTimeSig(
  ctx: CanvasRenderingContext2D,
  beats: number,
  beatType: number,
  cx: number,
  midY: number,
  fontPx: number,
  color: string
) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.font = `700 ${Math.round(fontPx)}px "Inter", "Segoe UI", Arial, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(beats), cx, midY - fontPx * 0.54);
  ctx.lineWidth = Math.max(2, fontPx * 0.09);
  ctx.beginPath();
  ctx.moveTo(cx - fontPx * 0.55, midY);
  ctx.lineTo(cx + fontPx * 0.55, midY);
  ctx.stroke();
  ctx.fillText(String(beatType), cx, midY + fontPx * 0.58);
  ctx.restore();
}

function drawBarline(
  ctx: CanvasRenderingContext2D,
  x: number,
  topY: number,
  bottomY: number,
  type: MeasureLayout["barline"],
  unit: number,
  color: string
) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  const thin = Math.max(1.8, unit * 0.13);
  const thick = Math.max(4.2, unit * 0.36);
  const gap = Math.max(4.0, unit * 0.34);

  if (type === "final") {
    ctx.lineWidth = thin;
    ctx.beginPath();
    ctx.moveTo(x - gap - thick / 2, topY);
    ctx.lineTo(x - gap - thick / 2, bottomY);
    ctx.stroke();
    ctx.fillRect(x - thick / 2, topY, thick, bottomY - topY);
  } else if (type === "double") {
    ctx.lineWidth = thin;
    ctx.beginPath();
    ctx.moveTo(x - gap, topY);
    ctx.lineTo(x - gap, bottomY);
    ctx.moveTo(x, topY);
    ctx.lineTo(x, bottomY);
    ctx.stroke();
  } else if (type === "repeat-end") {
    ctx.lineWidth = thin;
    ctx.beginPath();
    ctx.moveTo(x - gap - thick / 2, topY);
    ctx.lineTo(x - gap - thick / 2, bottomY);
    ctx.stroke();
    ctx.fillRect(x - thick / 2, topY, thick, bottomY - topY);
    const dotX = x - gap - thick - unit * 0.42;
    const mid = (topY + bottomY) / 2;
    const dotR = Math.max(2.4, unit * 0.17);
    ctx.beginPath();
    ctx.arc(dotX, mid - unit * 0.52, dotR, 0, Math.PI * 2);
    ctx.arc(dotX, mid + unit * 0.52, dotR, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.lineWidth = thin;
    ctx.beginPath();
    ctx.moveTo(x, topY);
    ctx.lineTo(x, bottomY);
    ctx.stroke();
  }
  ctx.restore();
}

function drawRepeatStartBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  topY: number,
  bottomY: number,
  unit: number,
  color: string
) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  const thick = Math.max(4.5, unit * 0.38);
  const thin = Math.max(1.8, unit * 0.13);
  const gap = Math.max(4.0, unit * 0.35);

  ctx.fillRect(x, topY, thick, bottomY - topY);
  ctx.lineWidth = thin;
  ctx.beginPath();
  ctx.moveTo(x + thick + gap, topY);
  ctx.lineTo(x + thick + gap, bottomY);
  ctx.stroke();

  const dotX = x + thick + gap + unit * 0.52;
  const mid = (topY + bottomY) / 2;
  const dotR = Math.max(2.4, unit * 0.17);
  ctx.beginPath();
  ctx.arc(dotX, mid - unit * 0.52, dotR, 0, Math.PI * 2);
  ctx.arc(dotX, mid + unit * 0.52, dotR, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Draw authentic Chinese Jianpu (numbered notation) event matching published performer scores:
 * - Huge bold legible digits (1..7, 0)
 * - Evenly beat-spaced prolonging dashes "-" (or multi-beat "0 0 0 0" for whole rests)
 * - Beat-by-beat active highlight across sustained dashes/zeros!
 * - Low-octave dots strictly below ALL underlines; high-octave dots cleanly above
 * - Crisp sharp/flat at upper-left, ornaments (~ / v / fermata) cleanly above
 */
function drawIntroParen(
  ctx: CanvasRenderingContext2D,
  x: number,
  topY: number,
  bottomY: number,
  side: "left" | "right",
  color: string
) {
  const h = bottomY - topY;
  const bulge = Math.min(18, Math.max(8, h * 0.19)) * (side === "left" ? -1 : 1);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2.2, h * 0.036);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x - bulge * 0.18, topY);
  ctx.quadraticCurveTo(x + bulge, (topY + bottomY) / 2, x - bulge * 0.18, bottomY);
  ctx.stroke();
  ctx.restore();
}

/**
 * Draw continuous Volta Ending Brackets (1st / 2nd / 3rd endings) across ANY measure span
 * including multi-measure and cross-system/cross-page breaks!
 */
function drawVoltaBracketsOnSystem(
  ctx: CanvasRenderingContext2D,
  sys: ScoreLayout["allSystems"][number],
  voltaSpans: ScoreLayout["voltaSpans"],
  ls: number,
  js: number,
  isPureJianpu: boolean,
  palette: ThemePalette
) {
  if (!voltaSpans.length || !sys.measures.length) return;
  const sysFirstM = sys.measures[0].measureIndex;
  const sysLastM = sys.measures[sys.measures.length - 1].measureIndex;
  const firstRow = sys.staffRows[0];
  if (!firstRow) return;

  const bracketY = isPureJianpu
    ? (firstRow.jianpuY ?? firstRow.topY) - js * 1.18
    : firstRow.topY - ls * 3.15;
  const hookLen = isPureJianpu ? js * 0.42 : ls * 1.45;
  const strokeW = Math.max(1.8, isPureJianpu ? js * 0.048 : ls * 0.14);
  const labelFont = Math.round(isPureJianpu ? js * 0.36 : ls * 1.18);

  for (const sp of voltaSpans) {
    if (sp.endIdx < sysFirstM || sp.startIdx > sysLastM) continue;
    const visStart = Math.max(sp.startIdx, sysFirstM);
    const visEnd = Math.min(sp.endIdx, sysLastM);
    const mStart = sys.measures.find((m) => m.measureIndex === visStart);
    const mEnd = sys.measures.find((m) => m.measureIndex === visEnd);
    if (!mStart || !mEnd) continue;

    const isTrueStart = visStart === sp.startIdx;
    const isTrueEnd = visEnd === sp.endIdx;
    const x0 = mStart.x + 2;
    const x1 = mEnd.x + mEnd.width - 2;

    ctx.save();
    ctx.strokeStyle = palette.ink;
    ctx.fillStyle = palette.ink;
    ctx.lineWidth = strokeW;
    ctx.lineCap = "square";

    ctx.beginPath();
    if (isTrueStart) {
      ctx.moveTo(x0, bracketY + hookLen);
      ctx.lineTo(x0, bracketY);
    } else {
      ctx.moveTo(x0, bracketY);
    }
    ctx.lineTo(x1, bracketY);
    if (isTrueEnd && !sp.openRight) {
      ctx.lineTo(x1, bracketY + hookLen);
    }
    ctx.stroke();

    // Crisp label ("1.", "2.", or subtle continuation "(1.)" across system break!)
    const displayLabel = isTrueStart ? `${sp.numbers}.` : `(${sp.numbers}.)`;
    ctx.font = `700 ${labelFont}px "Inter", "PingFang SC", sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(displayLabel, x0 + (isPureJianpu ? js * 0.16 : ls * 0.45), bracketY + (isPureJianpu ? js * 0.08 : ls * 0.25));
    ctx.restore();
  }
}

function drawJianpuGraceNotes(
  ctx: CanvasRenderingContext2D,
  graceNotes: Pitch[],
  mainX: number,
  mainY: number,
  js: number,
  fifths: number,
  jianpuMode: "movable" | "fixed",
  color: string
) {
  if (!graceNotes.length) return;
  const gSize = js * 0.42;
  const gGap = gSize * 0.92;
  const gY = mainY - js * 0.28;
  const startX = mainX - js * 0.56 - (graceNotes.length - 1) * gGap;

  ctx.save();
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${Math.round(gSize)}px "Inter", "Microsoft YaHei UI", sans-serif`;

  graceNotes.forEach((gp, idx) => {
    const gx = startX + idx * gGap;
    const jp = pitchToJianpu(gp, fifths, jianpuMode);
    ctx.fillText(jp.digit, gx, gY);
    if (jp.accidental) {
      ctx.font = `700 ${Math.round(gSize * 0.58)}px "Inter", sans-serif`;
      ctx.fillText(jp.accidental === "#" ? "#" : "♭", gx - gSize * 0.42, gY - gSize * 0.22);
      ctx.font = `700 ${Math.round(gSize)}px "Inter", "Microsoft YaHei UI", sans-serif`;
    }
    if (jp.octaveShift > 0) {
      for (let d = 0; d < jp.octaveShift; d++) {
        ctx.beginPath();
        ctx.arc(gx, gY - gSize * (0.58 + d * 0.22), Math.max(1.2, gSize * 0.08), 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (jp.octaveShift < 0) {
      for (let d = 0; d < Math.abs(jp.octaveShift); d++) {
        ctx.beginPath();
        ctx.arc(gx, gY + gSize * (0.86 + d * 0.22), Math.max(1.2, gSize * 0.08), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  });

  // Double underline + tiny diagonal slash like classic Chinese flute Jianpu grace notes (⁵/₆)
  const ux0 = startX - gSize * 0.34;
  const ux1 = startX + (graceNotes.length - 1) * gGap + gSize * 0.34;
  ctx.lineWidth = Math.max(1.1, gSize * 0.08);
  ctx.beginPath();
  ctx.moveTo(ux0, gY + gSize * 0.52);
  ctx.lineTo(ux1, gY + gSize * 0.52);
  ctx.moveTo(ux0, gY + gSize * 0.68);
  ctx.lineTo(ux1, gY + gSize * 0.68);
  ctx.stroke();

  // Connecting micro curve toward main digit
  ctx.lineWidth = Math.max(1.1, gSize * 0.07);
  ctx.beginPath();
  ctx.moveTo(ux1, gY + gSize * 0.22);
  ctx.quadraticCurveTo((ux1 + mainX) * 0.5, gY + gSize * 0.65, mainX - js * 0.26, mainY - js * 0.08);
  ctx.stroke();
  ctx.restore();
}

function drawJianpuEvent(
  ctx: CanvasRenderingContext2D,
  evL: EventLayout,
  row: StaffRowLayout,
  keySignature: number,
  palette: ThemePalette,
  config: VideoConfig,
  isPlayingActive: boolean,
  activeSubBeatIdx: number, // -1 if not playing this event, else 0..subSlots-1
  isPureJianpu: boolean
) {
  if (row.jianpuY === null) return;
  const y = row.jianpuY;
  const cx = evL.centerX;
  const js = row.jianpuSize;
  const ev = evL.event;
  const activeColor = config.highlightColor;
  const useHighlight =
    isPlayingActive &&
    (config.highlightStyle === "cursor-and-note" || config.highlightStyle === "note-glow");

  const baseColor = palette.jianpuColor;
  const digitFont = `700 ${Math.round(js)}px "Inter", "PingFang SC", "Microsoft YaHei UI", Arial, sans-serif`;

  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  // Helper to draw soft spotlight pill behind active beat slot (digit or prolonging dash!)
  const drawSpotlight = (sx: number) => {
    ctx.save();
    ctx.fillStyle = hexToRgba(activeColor, palette.isDark ? 0.26 : 0.14);
    drawRoundedRect(ctx, sx - js * 0.44, y - js * 0.56, js * 0.88, js * 1.12, js * 0.24);
    ctx.fill();
    ctx.restore();
  };

  if (ev.type === "rest" || evL.noteheads.length === 0) {
    // Whole-measure rest in pure Jianpu draws authentic "0  0  0  0" per beat!
    const zeroXs = isPureJianpu && evL.dashXs.length > 0 ? [cx, ...evL.dashXs] : [cx];
    ctx.font = digitFont;
    zeroXs.forEach((zx, idx) => {
      const slotActive = useHighlight && (activeSubBeatIdx === idx || zeroXs.length === 1);
      if (slotActive) drawSpotlight(zx);
      ctx.fillStyle = slotActive ? activeColor : baseColor;
      ctx.fillText("0", zx, y);
    });
  } else {
    const primary = evL.noteheads[evL.noteheads.length - 1];
    const jp = primary.jianpu;
    const digitActive = useHighlight && (activeSubBeatIdx === 0 || evL.dashXs.length === 0);

    if (digitActive) drawSpotlight(cx);

    const drawCol = digitActive ? activeColor : useHighlight ? activeColor : baseColor;
    ctx.fillStyle = drawCol;
    ctx.strokeStyle = drawCol;

    // Main digit
    ctx.font = digitFont;
    ctx.fillText(jp.digit, cx, y);

    // Grace notes (前倚音) cleanly before main digit
    if (ev.graceNotes && ev.graceNotes.length > 0 && isPureJianpu) {
      drawJianpuGraceNotes(ctx, ev.graceNotes, cx, y, js, keySignature, config.jianpuMode, drawCol);
    }

    // Sharp / Flat accidental cleanly at upper-left (just like "#4" in reference!)
    if (jp.accidental) {
      ctx.save();
      ctx.font = `700 ${Math.round(js * 0.58)}px "Inter", "Segoe UI", sans-serif`;
      ctx.fillText(jp.accidental === "#" ? "#" : "♭", cx - js * 0.44, y - js * 0.24);
      ctx.restore();
    }

    // Dotted rhythm dot cleanly to the right ("6 ·")
    if (ev.dots > 0 && evL.dashXs.length === 0) {
      const dotR = Math.max(2.0, js * 0.072);
      for (let d = 0; d < ev.dots; d++) {
        ctx.beginPath();
        ctx.arc(cx + js * (0.44 + d * 0.24), y + js * 0.04, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // High-octave dots above digit ("i")
    const octR = Math.max(2.0, js * 0.068);
    if (jp.octaveShift > 0) {
      for (let d = 0; d < jp.octaveShift; d++) {
        ctx.beginPath();
        ctx.arc(cx, y - js * (0.56 + d * 0.2), octR, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Low-octave dots strictly BELOW all underlines!
    if (jp.octaveShift < 0) {
      const beamOffset = evL.beamCount > 0 ? 0.56 + evL.beamCount * 0.16 : 0.46;
      const belowBase = y + js * (beamOffset + 0.13);
      for (let d = 0; d < Math.abs(jp.octaveShift); d++) {
        ctx.beginPath();
        ctx.arc(cx, belowBase + d * js * 0.2, octR, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Prolonging dashes "-" evenly spaced across beat slots ("6  -  -  -", "3  -  7  -")
    if (evL.dashXs.length > 0) {
      const dashHalfW = js * 0.19;
      const dashThick = Math.max(2.4, js * 0.068);
      ctx.lineCap = "round";
      evL.dashXs.forEach((dx, idx) => {
        const dashActive = useHighlight && activeSubBeatIdx === idx + 1;
        if (dashActive) drawSpotlight(dx);
        ctx.strokeStyle = dashActive ? activeColor : baseColor;
        ctx.lineWidth = dashThick;
        ctx.beginPath();
        ctx.moveTo(dx - dashHalfW, y);
        ctx.lineTo(dx + dashHalfW, y);
        ctx.stroke();
      });
    }

    // Ornaments in Pure Jianpu mode (mordent/trill ~, breath v, fermata, staccato, accent)
    if (isPureJianpu && ev.articulation) {
      const topClearY = y - js * (jp.octaveShift > 0 ? 0.72 + jp.octaveShift * 0.2 : 0.62);
      if (ev.articulation === "mordent" || ev.articulation === "trill") {
        drawMordentWave(ctx, cx, topClearY - js * 0.1, js, drawCol, ev.articulation === "trill");
      } else if (ev.articulation === "breath") {
        const bx = evL.dashXs.length > 0 ? evL.dashXs[evL.dashXs.length - 1] + js * 0.36 : cx + js * 0.46;
        drawBreathMark(ctx, bx, y - js * 0.38, js, baseColor);
      } else if (ev.articulation === "staccato") {
        ctx.beginPath();
        ctx.arc(cx, topClearY, Math.max(2.2, js * 0.065), 0, Math.PI * 2);
        ctx.fill();
      } else if (ev.articulation === "accent") {
        ctx.lineWidth = Math.max(2, js * 0.055);
        ctx.beginPath();
        ctx.moveTo(cx - js * 0.2, topClearY - js * 0.1);
        ctx.lineTo(cx + js * 0.2, topClearY);
        ctx.lineTo(cx - js * 0.2, topClearY + js * 0.1);
        ctx.stroke();
      } else if (ev.articulation === "fermata") {
        ctx.save();
        ctx.font = `${Math.round(js * 1.1)}px "Bravura", serif`;
        ctx.textBaseline = "alphabetic";
        ctx.fillText(SMUFL.fermataAbove, cx, topClearY);
        ctx.restore();
      }
    }
  }

  // Individual underlines for non-beamed 8th / 16th / 32nd notes (or beamed single rest)
  if (evL.beamCount > 0 && !evL.beamGroupId) {
    ctx.strokeStyle = useHighlight ? activeColor : baseColor;
    ctx.lineWidth = Math.max(2.0, js * 0.058);
    ctx.lineCap = "round";
    for (let b = 0; b < evL.beamCount; b++) {
      const uy = y + js * (0.50 + b * 0.155);
      ctx.beginPath();
      ctx.moveTo(cx - js * 0.32, uy);
      ctx.lineTo(cx + js * 0.32, uy);
      ctx.stroke();
    }
  }

  // Event-level Intro Parentheses "(" before note/rest and ")" after note/rest (supports mid-measure & single-measure "()"!)
  if (ev.introParenStart || ev.introParenEnd) {
    const pTopY = y - js * 0.56;
    const pBotY = y + js * 0.60;
    if (ev.introParenStart) {
      const hasAcc =
        ev.type === "note" &&
        evL.noteheads.length > 0 &&
        Boolean(evL.noteheads[evL.noteheads.length - 1].jianpu.accidental);
      const graceCount = isPureJianpu ? (ev.graceNotes?.length ?? 0) : 0;
      const leftOff = js * (0.48 + (hasAcc ? 0.30 : 0) + graceCount * 0.40);
      const lx = Math.max(evL.x + 1, cx - leftOff);
      drawIntroParen(ctx, lx, pTopY, pBotY, "left", baseColor);
    }
    if (ev.introParenEnd) {
      const lastAnchorX =
        evL.dashXs.length > 0 ? evL.dashXs[evL.dashXs.length - 1] : cx;
      const dotExtra = ev.dots > 0 && evL.dashXs.length === 0 ? ev.dots * 0.24 + 0.16 : 0;
      const breathExtra = isPureJianpu && ev.articulation === "breath" ? 0.32 : 0;
      const rx = Math.min(
        evL.x + evL.width - 1,
        lastAnchorX + js * (0.46 + dotExtra + breathExtra)
      );
      drawIntroParen(ctx, rx, pTopY, pBotY, "right", baseColor);
    }
  }

  ctx.restore();
}

function drawNoteEvent(
  ctx: CanvasRenderingContext2D,
  evL: EventLayout,
  row: StaffRowLayout,
  keySignature: number,
  ls: number,
  smuflFont: string,
  palette: ThemePalette,
  config: VideoConfig,
  isPlayingActive: boolean,
  activeSubBeatIdx: number,
  isSelected: boolean
) {
  const showStaff = config.viewMode !== "jianpu";
  const isPureJianpu = config.viewMode === "jianpu";
  const js = row.jianpuSize;
  const ev = evL.event;
  const activeColor = config.highlightColor;
  const useNoteHighlight =
    isPlayingActive &&
    (config.highlightStyle === "cursor-and-note" || config.highlightStyle === "note-glow");
  const drawColor = useNoteHighlight ? activeColor : palette.ink;

  // Selection ring in editor mode
  if (isSelected) {
    ctx.save();
    ctx.fillStyle = "rgba(59, 130, 246, 0.13)";
    ctx.strokeStyle = "rgba(59, 130, 246, 0.85)";
    ctx.lineWidth = Math.max(1.8, ls * 0.12);
    if (isPureJianpu && row.jianpuY !== null) {
      const boxW = Math.max(js * 0.96, evL.width - 4);
      drawRoundedRect(ctx, evL.x + 2, row.jianpuY - js * 0.65, boxW, js * 1.45, js * 0.18);
    } else {
      const topBox = row.topY - ls * 1.3;
      const botBox = row.jianpuY ? row.jianpuY + js * 0.8 : row.bottomY + ls * 1.3;
      drawRoundedRect(ctx, evL.centerX - ls * 1.25, topBox, ls * 2.5, botBox - topBox, ls * 0.45);
    }
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // Chord symbol above first row
  if (config.showChordSymbols && row.chordY !== null && ev.chordSymbol) {
    ctx.save();
    const cFont = isPureJianpu ? Math.round(js * 0.56) : Math.round(ls * 1.25);
    ctx.font = `700 ${cFont}px "Inter", "Segoe UI", sans-serif`;
    ctx.fillStyle = useNoteHighlight ? activeColor : palette.chordColor;
    ctx.textAlign = isPureJianpu ? "center" : "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(ev.chordSymbol, isPureJianpu ? evL.centerX : evL.centerX - ls * 0.5, row.chordY);
    ctx.restore();
  }

  // Lyric below melody row
  if (config.showLyrics && row.lyricY !== null && ev.lyric) {
    ctx.save();
    const lFont = isPureJianpu ? Math.round(js * 0.56) : Math.round(ls * 1.26);
    ctx.font = `500 ${lFont}px "PingFang SC", "Microsoft YaHei UI", "Inter", sans-serif`;
    ctx.fillStyle = useNoteHighlight ? activeColor : palette.lyricColor;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(ev.lyric, evL.centerX, row.lyricY);
    ctx.restore();
  }

  // Event-level Intro Parentheses on 5-line Staff when pure Jianpu row is hidden (viewMode === "staff")
  if (showStaff && row.jianpuY === null && (ev.introParenStart || ev.introParenEnd)) {
    const pTopY = row.topY - ls * 0.35;
    const pBotY = row.bottomY + ls * 0.35;
    if (ev.introParenStart) {
      const hasAcc = evL.noteheads.some((nh) => nh.accidentalToDraw !== null);
      const lx = Math.max(evL.x + 2, evL.centerX - ls * (hasAcc ? 2.1 : 1.35));
      drawIntroParen(ctx, lx, pTopY, pBotY, "left", palette.ink);
    }
    if (ev.introParenEnd) {
      const rx = Math.min(
        evL.x + evL.width - 2,
        evL.centerX + ls * (ev.dots > 0 ? 1.85 : 1.35)
      );
      drawIntroParen(ctx, rx, pTopY, pBotY, "right", palette.ink);
    }
  }

  // Dynamic mark (mf, f, mp...)
  if (ev.dynamic && showStaff) {
    ctx.save();
    ctx.font = `italic 700 ${Math.round(ls * 1.15)}px "Georgia", serif`;
    ctx.fillStyle = palette.mutedInk;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    const dynY = row.jianpuY !== null ? row.bottomY + ls * 1.25 : row.bottomY + ls * 1.55;
    ctx.fillText(ev.dynamic, evL.centerX, dynY);
    ctx.restore();
  }

  // Staff notation
  if (showStaff) {
    ctx.save();
    ctx.fillStyle = drawColor;
    ctx.strokeStyle = drawColor;

    if (ev.type === "rest" || evL.noteheads.length === 0) {
      ctx.font = smuflFont;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      let glyph = SMUFL.restQuarter;
      let restY = row.bottomY - ls * 2;
      if (ev.duration === "whole") {
        glyph = SMUFL.restWhole;
        restY = row.bottomY - ls * 3;
      } else if (ev.duration === "half") {
        glyph = SMUFL.restHalf;
        restY = row.bottomY - ls * 2;
      } else if (ev.duration === "eighth") {
        glyph = SMUFL.rest8th;
      } else if (ev.duration === "16th") {
        glyph = SMUFL.rest16th;
      } else if (ev.duration === "32nd") {
        glyph = SMUFL.rest32nd;
      }
      ctx.fillText(glyph, evL.centerX, restY);

      if (ev.dots > 0) {
        const dotR = Math.max(1.8, ls * 0.145);
        for (let d = 0; d < ev.dots; d++) {
          ctx.beginPath();
          ctx.arc(evL.centerX + ls * (0.98 + d * 0.42), row.bottomY - ls * 2.5, dotR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else {
      if (useNoteHighlight) {
        ctx.save();
        ctx.fillStyle = hexToRgba(activeColor, 0.25);
        for (const nh of evL.noteheads) {
          ctx.beginPath();
          ctx.arc(evL.centerX + nh.xOffset, nh.y, ls * 0.94, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // Ledger lines
      ctx.lineWidth = Math.max(1.25, ls * 0.095);
      ctx.strokeStyle = palette.staffLine;
      const minStep = Math.min(...evL.noteheads.map((n) => n.staffStep));
      const maxStep = Math.max(...evL.noteheads.map((n) => n.staffStep));
      const ledgerHalfW = ls * 0.98;
      if (minStep <= -2) {
        for (let s = -2; s >= minStep; s -= 2) {
          const ly = row.bottomY - s * (ls * 0.5);
          ctx.beginPath();
          ctx.moveTo(evL.centerX - ledgerHalfW, ly);
          ctx.lineTo(evL.centerX + ledgerHalfW, ly);
          ctx.stroke();
        }
      }
      if (maxStep >= 10) {
        for (let s = 10; s <= maxStep; s += 2) {
          const ly = row.bottomY - s * (ls * 0.5);
          ctx.beginPath();
          ctx.moveTo(evL.centerX - ledgerHalfW, ly);
          ctx.lineTo(evL.centerX + ledgerHalfW, ly);
          ctx.stroke();
        }
      }

      // Staff grace notes right before main notehead
      if (ev.graceNotes && ev.graceNotes.length > 0) {
        const gFont = `${Math.round(ls * 2.35)}px "Bravura", serif`;
        ctx.save();
        ctx.font = gFont;
        ctx.fillStyle = drawColor;
        ctx.strokeStyle = drawColor;
        ctx.textAlign = "center";
        ctx.textBaseline = "alphabetic";
        ev.graceNotes.forEach((gp, gi) => {
          const gx = evL.centerX - ls * (1.28 + (ev.graceNotes!.length - 1 - gi) * 0.95);
          const gStep = staffStepForPitch(gp, row.clef);
          const gy = row.bottomY - gStep * (ls * 0.5);
          ctx.fillText(SMUFL.noteBlack, gx, gy);
          ctx.lineWidth = Math.max(1.0, ls * 0.085);
          ctx.beginPath();
          ctx.moveTo(gx + ls * 0.34, gy);
          ctx.lineTo(gx + ls * 0.34, gy - ls * 1.9);
          ctx.moveTo(gx + ls * 0.08, gy - ls * 0.95);
          ctx.lineTo(gx + ls * 0.62, gy - ls * 1.45);
          ctx.stroke();
        });
        ctx.restore();
      }

      // Noteheads + Accidentals + Dots
      ctx.fillStyle = drawColor;
      ctx.font = smuflFont;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      const headGlyph =
        ev.duration === "whole"
          ? SMUFL.noteWhole
          : ev.duration === "half"
            ? SMUFL.noteHalf
            : SMUFL.noteBlack;

      for (const nh of evL.noteheads) {
        const nx = evL.centerX + nh.xOffset;
        ctx.fillText(headGlyph, nx, nh.y);

        if (nh.accidentalToDraw !== null) {
          const accGlyph =
            nh.accidentalToDraw === 1
              ? SMUFL.sharp
              : nh.accidentalToDraw === -1
                ? SMUFL.flat
                : nh.accidentalToDraw === 2
                  ? SMUFL.doubleSharp
                  : nh.accidentalToDraw === -2
                    ? SMUFL.doubleFlat
                    : SMUFL.natural;
          ctx.fillText(accGlyph, evL.centerX - ls * 1.15, nh.y);
        }

        if (ev.dots > 0) {
          const dotY = nh.staffStep % 2 === 0 ? nh.y - ls * 0.45 : nh.y;
          const dotR = Math.max(1.8, ls * 0.145);
          for (let d = 0; d < ev.dots; d++) {
            ctx.beginPath();
            ctx.arc(nx + ls * (1.0 + d * 0.44), dotY, dotR, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      // Stem + Flag
      if (ev.duration !== "whole") {
        ctx.strokeStyle = drawColor;
        ctx.lineWidth = Math.max(1.4, ls * 0.115);
        ctx.beginPath();
        ctx.moveTo(evL.stemX, evL.stemBaseY);
        ctx.lineTo(evL.stemX, evL.stemTipY);
        ctx.stroke();

        if (evL.beamCount > 0 && !evL.beamGroupId) {
          ctx.font = smuflFont;
          ctx.textAlign = "left";
          ctx.textBaseline = "alphabetic";
          let fGlyph = evL.stemDir === 1 ? SMUFL.flag8Up : SMUFL.flag8Down;
          if (evL.beamCount === 2) fGlyph = evL.stemDir === 1 ? SMUFL.flag16Up : SMUFL.flag16Down;
          if (evL.beamCount >= 3) fGlyph = evL.stemDir === 1 ? SMUFL.flag32Up : SMUFL.flag32Down;
          ctx.fillText(fGlyph, evL.stemX - ls * 0.04, evL.stemTipY);
        }
      }

      // Staff Articulations & Ornaments
      if (ev.articulation) {
        const topNoteY = Math.min(...evL.noteheads.map((n) => n.y));
        const botNoteY = Math.max(...evL.noteheads.map((n) => n.y));
        const ay = evL.stemDir === 1 ? botNoteY + ls * 0.95 : topNoteY - ls * 0.95;
        const aboveStaffY = Math.min(row.topY - ls * 0.85, topNoteY - ls * 1.15);
        ctx.fillStyle = drawColor;
        ctx.strokeStyle = drawColor;
        if (ev.articulation === "staccato") {
          ctx.beginPath();
          ctx.arc(evL.centerX, ay, Math.max(2.0, ls * 0.16), 0, Math.PI * 2);
          ctx.fill();
        } else if (ev.articulation === "tenuto") {
          ctx.lineWidth = Math.max(1.8, ls * 0.14);
          ctx.beginPath();
          ctx.moveTo(evL.centerX - ls * 0.48, ay);
          ctx.lineTo(evL.centerX + ls * 0.48, ay);
          ctx.stroke();
        } else if (ev.articulation === "accent") {
          ctx.lineWidth = Math.max(1.7, ls * 0.13);
          ctx.beginPath();
          ctx.moveTo(evL.centerX - ls * 0.45, ay - ls * 0.25);
          ctx.lineTo(evL.centerX + ls * 0.45, ay);
          ctx.lineTo(evL.centerX - ls * 0.45, ay + ls * 0.25);
          ctx.stroke();
        } else if (ev.articulation === "fermata") {
          ctx.font = smuflFont;
          ctx.textAlign = "center";
          ctx.textBaseline = "alphabetic";
          ctx.fillText(SMUFL.fermataAbove, evL.centerX, aboveStaffY);
        } else if (ev.articulation === "mordent" || ev.articulation === "trill") {
          drawMordentWave(ctx, evL.centerX, aboveStaffY, ls * 1.8, drawColor, ev.articulation === "trill");
        } else if (ev.articulation === "breath") {
          drawBreathMark(ctx, evL.centerX + ls * 1.2, row.topY - ls * 0.45, ls * 2.1, palette.ink);
        }
      }
    }
    ctx.restore();
  }

  // Jianpu notation
  if (config.viewMode !== "staff") {
    drawJianpuEvent(ctx, evL, row, keySignature, palette, config, isPlayingActive, activeSubBeatIdx, isPureJianpu);
  }
}

function drawBeamGroup(
  ctx: CanvasRenderingContext2D,
  bg: BeamGroupLayout,
  row: StaffRowLayout,
  ls: number,
  color: string,
  showStaff: boolean,
  showJianpu: boolean
) {
  if (bg.events.length < 2) return;
  const first = bg.events[0];
  const last = bg.events[bg.events.length - 1];
  const x0 = first.stemX;
  const x1 = last.stemX;
  const xSpan = Math.max(1, x1 - x0);
  const yAt = (x: number) => bg.yStart + ((x - x0) / xSpan) * (bg.yEnd - bg.yStart);

  if (showStaff) {
    const beamThick = Math.max(3.6, ls * 0.36);
    const beamStep = ls * 0.56 * bg.stemDir;
    ctx.save();
    ctx.fillStyle = color;

    ctx.beginPath();
    ctx.moveTo(x0, bg.yStart);
    ctx.lineTo(x1, bg.yEnd);
    ctx.lineTo(x1, bg.yEnd + beamThick * bg.stemDir);
    ctx.lineTo(x0, bg.yStart + beamThick * bg.stemDir);
    ctx.closePath();
    ctx.fill();

    for (let level = 2; level <= 3; level++) {
      let i = 0;
      while (i < bg.events.length) {
        if (bg.events[i].beamCount >= level) {
          let j = i;
          while (j + 1 < bg.events.length && bg.events[j + 1].beamCount >= level) j++;
          const off = beamStep * (level - 1);
          let bx0 = bg.events[i].stemX;
          let bx1 = bg.events[j].stemX;
          if (i === j) {
            const stub = ls * 0.85;
            if (i === bg.events.length - 1) bx0 = bx1 - stub;
            else bx1 = bx0 + stub;
          }
          const by0 = yAt(bx0) + off;
          const by1 = yAt(bx1) + off;
          ctx.beginPath();
          ctx.moveTo(bx0, by0);
          ctx.lineTo(bx1, by1);
          ctx.lineTo(bx1, by1 + beamThick * 0.88 * bg.stemDir);
          ctx.lineTo(bx0, by0 + beamThick * 0.88 * bg.stemDir);
          ctx.closePath();
          ctx.fill();
          i = j + 1;
        } else {
          i++;
        }
      }
    }
    ctx.restore();
  }

  // Crisp continuous Jianpu underlines (减时线) spanning across beamed beat groups ("2 3", "5 7")
  if (showJianpu && row.jianpuY !== null) {
    const js = row.jianpuSize;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2.0, js * 0.058);
    ctx.lineCap = "round";
    const ux0 = first.centerX - js * 0.32;
    const ux1 = last.centerX + js * 0.32;
    const baseY = row.jianpuY + js * 0.50;
    ctx.beginPath();
    ctx.moveTo(ux0, baseY);
    ctx.lineTo(ux1, baseY);
    ctx.stroke();

    for (let level = 2; level <= 3; level++) {
      let i = 0;
      while (i < bg.events.length) {
        if (bg.events[i].beamCount >= level) {
          let j = i;
          while (j + 1 < bg.events.length && bg.events[j + 1].beamCount >= level) j++;
          const uy = baseY + (level - 1) * js * 0.155;
          ctx.beginPath();
          ctx.moveTo(bg.events[i].centerX - js * 0.31, uy);
          ctx.lineTo(bg.events[j].centerX + js * 0.31, uy);
          ctx.stroke();
          i = j + 1;
        } else {
          i++;
        }
      }
    }
    ctx.restore();
  }
}

function drawTiesAndSlurs(
  ctx: CanvasRenderingContext2D,
  measure: MeasureLayout,
  prevMeasure: MeasureLayout | undefined,
  nextMeasure: MeasureLayout | undefined,
  rows: StaffRowLayout[],
  ls: number,
  color: string,
  showStaff: boolean,
  isPureJianpu: boolean
) {
  for (const row of rows) {
    const evs = measure.eventsByStaff[row.staffKey] ?? [];
    const js = row.jianpuSize;

    // 0. Incoming cross-system tie stub from previous system's last note
    if (prevMeasure && prevMeasure.systemIndex !== measure.systemIndex && evs.length > 0) {
      const prevEvs = prevMeasure.eventsByStaff[row.staffKey] ?? [];
      const prevLast = prevEvs[prevEvs.length - 1];
      if (prevLast && prevLast.noteheads.some((n) => n.pitch.tiedToNext)) {
        const targetEv = evs[0];
        if (isPureJianpu && row.jianpuY !== null) {
          const arcY = row.jianpuY - js * 0.56;
          drawTaperedArc(
            ctx,
            Math.max(measure.x - js * 0.16, targetEv.centerX - js * 0.85),
            arcY,
            targetEv.centerX - js * 0.04,
            arcY,
            js * 0.28,
            Math.max(2.6, js * 0.07),
            color
          );
        } else if (showStaff && targetEv.noteheads.length > 0) {
          const nh = targetEv.noteheads[0];
          drawTaperedArc(
            ctx,
            Math.max(measure.x - ls * 0.6, targetEv.centerX - ls * 2.2),
            nh.y - ls * 0.45,
            targetEv.centerX - ls * 0.35,
            nh.y - ls * 0.45,
            ls * 0.78,
            Math.max(2.0, ls * 0.18),
            color
          );
        }
      }
    }

    for (let i = 0; i < evs.length; i++) {
      const evL = evs[i];
      const nextEv =
        i + 1 < evs.length
          ? evs[i + 1]
          : nextMeasure && nextMeasure.systemIndex === measure.systemIndex
            ? nextMeasure.eventsByStaff[row.staffKey]?.[0]
            : undefined;

      // 1. Ties (within measure, across barline, AND outgoing stub across system breaks!)
      const hasTie = evL.noteheads.some((n) => n.pitch.tiedToNext);
      if (hasTie) {
        if (nextEv) {
          if (showStaff) {
            for (const nh of evL.noteheads) {
              if (!nh.pitch.tiedToNext) continue;
              const targetNh = nextEv.noteheads.find(
                (n) => n.pitch.step === nh.pitch.step && n.pitch.octave === nh.pitch.octave
              );
              if (targetNh) {
                const arch = evL.stemDir === 1 ? -ls * 0.95 : ls * 0.95;
                const yOff = evL.stemDir === 1 ? ls * 0.45 : -ls * 0.45;
                drawTaperedArc(
                  ctx,
                  evL.centerX + ls * 0.45,
                  nh.y + yOff,
                  nextEv.centerX - ls * 0.45,
                  targetNh.y + yOff,
                  arch,
                  Math.max(2.2, ls * 0.2),
                  color
                );
              }
            }
          }
          if (isPureJianpu && row.jianpuY !== null) {
            const arcY = row.jianpuY - js * 0.56;
            drawTaperedArc(
              ctx,
              evL.centerX,
              arcY,
              nextEv.centerX,
              arcY,
              Math.min(js * 0.48, Math.max(js * 0.26, (nextEv.centerX - evL.centerX) * 0.14)),
              Math.max(2.5, js * 0.068),
              color
            );
          }
        } else if (i === evs.length - 1 && nextMeasure) {
          // Outgoing cross-system tie stub extending gracefully just past the right barline
          const endX = Math.max(evL.centerX + (isPureJianpu ? js * 0.72 : ls * 1.9), measure.x + measure.width + (isPureJianpu ? js * 0.2 : ls * 0.4));
          if (isPureJianpu && row.jianpuY !== null) {
            const arcY = row.jianpuY - js * 0.56;
            drawTaperedArc(ctx, evL.centerX + js * 0.04, arcY, endX, arcY, js * 0.3, Math.max(2.6, js * 0.07), color);
          } else if (showStaff && evL.noteheads.length > 0) {
            const nh = evL.noteheads[0];
            drawTaperedArc(ctx, evL.centerX + ls * 0.4, nh.y - ls * 0.45, endX, nh.y - ls * 0.45, ls * 0.78, Math.max(2.0, ls * 0.18), color);
          }
        }
      }

      // 2. Slurs (graceful tapered arch over phrased groups!)
      if (evL.event.slur === "start") {
        let endEv: EventLayout | undefined;
        for (let j = i + 1; j < evs.length; j++) {
          if (evs[j].event.slur === "end") {
            endEv = evs[j];
            break;
          }
        }
        if (endEv) {
          if (showStaff && evL.noteheads.length && endEv.noteheads.length) {
            const y1 = Math.min(...evL.noteheads.map((n) => n.y)) - ls * 1.15;
            const y2 = Math.min(...endEv.noteheads.map((n) => n.y)) - ls * 1.15;
            drawTaperedArc(
              ctx,
              evL.centerX,
              y1,
              endEv.centerX,
              y2,
              Math.min(ls * 2.2, Math.max(ls * 1.0, (endEv.centerX - evL.centerX) * 0.12)),
              Math.max(2.4, ls * 0.2),
              color
            );
          }
          if (isPureJianpu && row.jianpuY !== null) {
            const maxOct = Math.max(
              evL.noteheads[evL.noteheads.length - 1]?.jianpu.octaveShift ?? 0,
              endEv.noteheads[endEv.noteheads.length - 1]?.jianpu.octaveShift ?? 0
            );
            const arcY = row.jianpuY - js * (maxOct > 0 ? 0.72 + maxOct * 0.16 : 0.56);
            const span = Math.max(10, endEv.centerX - evL.centerX);
            drawTaperedArc(
              ctx,
              evL.centerX - js * 0.06,
              arcY,
              endEv.centerX + js * 0.06,
              arcY,
              Math.min(js * 0.52, Math.max(js * 0.24, span * 0.14)),
              Math.max(2.6, js * 0.07),
              color
            );
          }
        }
      }
    }
  }
}

export interface RenderOptions {
  timeSec: number;
  isPlaying: boolean;
  pageOverride?: number | null;
  scrollYOverride?: number | null;
  editorSelection?: SelectionState | null;
  showEditorChrome?: boolean;
  pendingVoltaPreview?: {
    numbers: string;
    startIdx: number;
    hoverEndIdx: number | null;
  } | null;
  hoverGhost?: {
    measureIndex: number;
    staffKey: string;
    x: number;
    y: number;
    pitch: Pitch;
  } | null;
}

/**
 * Compute smooth, constant-velocity playhead X inside a MeasureLayout — arriving dead-center
 * on every notehead/digit and every Jianpu prolonging dash "-" at the exact millisecond each beat sounds!
 */
export function computePlayheadXInMeasure(
  ml: MeasureLayout,
  quarterBeatInMeasure: number
): number {
  const staffKeys = Object.keys(ml.eventsByStaff);
  let evs: EventLayout[] = [];
  for (const sk of staffKeys) {
    const cand = ml.eventsByStaff[sk] ?? [];
    if (cand.length > evs.length) {
      evs = cand;
    }
  }
  if (!evs || evs.length === 0) {
    const frac = Math.max(0, Math.min(1, quarterBeatInMeasure / Math.max(0.1, ml.totalQuarterBeats)));
    return ml.contentStartX + frac * (ml.contentEndX - ml.contentStartX);
  }

  const rightBarTarget = Math.max(
    ml.contentEndX,
    ml.x + ml.width - Math.max(3, (ml.x + ml.width - ml.contentEndX) * 0.35)
  );

  for (let i = 0; i < evs.length; i++) {
    const ev = evs[i];
    const bEnd = ev.beatStart + ev.beatDuration;
    if (quarterBeatInMeasure <= bEnd + 1e-5 || i === evs.length - 1) {
      const localFrac = Math.max(
        0,
        Math.min(1, (quarterBeatInMeasure - ev.beatStart) / Math.max(0.01, ev.beatDuration))
      );
      const nextTargetX =
        i + 1 < evs.length
          ? Math.max(ev.centerX + 2, evs[i + 1].centerX)
          : Math.max(ev.centerX + 4, rightBarTarget);
      const pts = [ev.centerX, ...ev.dashXs, nextTargetX];
      const segCount = pts.length - 1;
      const scaled = localFrac * segCount;
      const seg = Math.min(segCount - 1, Math.floor(scaled));
      const rem = scaled - seg;
      return pts[seg] + rem * (pts[seg + 1] - pts[seg]);
    }
  }
  return rightBarTarget;
}

/**
 * Render authentic Chinese / Concert Sheet Music Title & Metadata Header
 * modeled after real published scores ("归 来" reference style).
 */
function drawSheetHeader(
  ctx: CanvasRenderingContext2D,
  score: ScoreDocument,
  layout: ScoreLayout,
  palette: ThemePalette
) {
  const { width, scale } = layout;
  const padX = Math.round((layout.height > width ? 54 : 84) * scale);

  ctx.save();
  // Centered Title — generous spacing for short Chinese titles like "归 来"
  const rawTitle = (score.title || "未命名乐谱").trim();
  const displayTitle =
    rawTitle.length >= 2 && rawTitle.length <= 4 && /^[\u4e00-\u9fff]+$/.test(rawTitle)
      ? rawTitle.split("").join("    ")
      : rawTitle;
  ctx.fillStyle = palette.ink;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.font = `700 ${Math.round(46 * scale)}px "PingFang SC", "Microsoft YaHei UI", "Noto Sans SC", serif`;
  ctx.fillText(displayTitle, width / 2, Math.round(66 * scale));

  // Left Metadata Block: "1 = F  4/4  (subtitle)" and below it "♩ = 72"
  const kInfo = KEY_LABELS[score.defaultKeySignature] ?? KEY_LABELS[0];
  const keyText = kInfo.jianpu.replace("=", " = "); // e.g. "1 = F"
  const row1Y = Math.round(104 * scale);

  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = palette.ink;
  ctx.font = `700 ${Math.round(31 * scale)}px "Inter", "Microsoft YaHei UI", Arial, sans-serif`;
  ctx.fillText(keyText, padX, row1Y);
  const keyW = ctx.measureText(keyText).width;

  // Stacked Time Signature Fraction ("4 / 4") cleanly right next to "1 = F"
  const tsCx = padX + keyW + Math.round(28 * scale);
  drawStackedTimeSig(
    ctx,
    score.defaultTimeSignature.beats,
    score.defaultTimeSignature.beatType,
    tsCx,
    row1Y,
    24 * scale,
    palette.ink
  );

  // Subtitle / Performance hint beside time signature (like "(筒音作5指法演奏)")
  if (score.subtitle && score.subtitle.trim()) {
    ctx.fillStyle = palette.mutedInk;
    ctx.font = `500 ${Math.round(20 * scale)}px "PingFang SC", "Microsoft YaHei UI", sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const sub = score.subtitle.trim();
    const formattedSub = sub.startsWith("(") || sub.startsWith("（") ? sub : `（${sub}）`;
    ctx.fillText(formattedSub, tsCx + Math.round(24 * scale), row1Y + Math.round(1 * scale));
  }

  // Tempo line directly below "1 = F" ("♩ = 72") with generous clearance from row1
  const row2Y = Math.round(152 * scale);
  ctx.fillStyle = palette.ink;
  ctx.font = `${Math.round(29 * scale)}px "Bravura", serif`;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(SMUFL.quarterNoteSym, padX + Math.round(3 * scale), row2Y + Math.round(2 * scale));
  ctx.font = `600 ${Math.round(26 * scale)}px "Inter", "Segoe UI", sans-serif`;
  ctx.fillText(`= ${Math.round(score.defaultTempo)}`, padX + Math.round(22 * scale), row2Y + Math.round(2 * scale));

  // Right Metadata Block: Composer / Arranger (split nicely onto up to 2 lines)
  if (score.composer && score.composer.trim()) {
    const rawLines = score.composer
      .split(/\n|·|\//)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 2);
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillStyle = palette.ink;
    ctx.font = `500 ${Math.round(21 * scale)}px "PingFang SC", "Microsoft YaHei UI", sans-serif`;
    rawLines.forEach((line, idx) => {
      ctx.fillText(line, width - padX, Math.round((108 + idx * 32) * scale));
    });
  }

  ctx.restore();
}

export function renderScoreFrame(
  ctx: CanvasRenderingContext2D,
  score: ScoreDocument,
  config: VideoConfig,
  layout: ScoreLayout,
  timeline: TimelineMap,
  opts: RenderOptions
): { activePageIndex: number; scrollOffsetY: number; maxScrollY: number } {
  const palette = THEME_PALETTES[config.theme] ?? THEME_PALETTES["concert-ivory"];
  const { width, height, lineSpacing: ls, jianpuSize: js, scale } = layout;
  const smuflFont = `${Math.round(ls * 4)}px "Bravura", serif`;
  const showStaff = config.viewMode !== "jianpu";
  const showJianpu = config.viewMode !== "staff";
  const isPureJianpu = config.viewMode === "jianpu";
  const isVerticalScroll = (config.layoutMode as string) === "vertical-scroll" || (config.layoutMode as string) === "horizontal-scroll";

  // 1. Background
  const grad = ctx.createLinearGradient(0, 0, 0, height);
  grad.addColorStop(0, palette.bg);
  grad.addColorStop(1, palette.bgGradientBottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // 1b. Optional Tiled Anti-Piracy Diagonal Background Watermark
  drawTiledWatermarkLayer(ctx, score, config, width, height, scale, palette);

  const loc = locatePlayhead(timeline, opts.timeSec);
  const activeMeasure = layout.measuresByIndex[loc.measureIndex] ?? layout.measuresByIndex[0];
  const autoPageIndex = isVerticalScroll ? 0 : activeMeasure ? activeMeasure.pageIndex : 0;
  const activePageIndex =
    !isVerticalScroll && opts.pageOverride !== null && opts.pageOverride !== undefined && !opts.isPlaying
      ? Math.max(0, Math.min(layout.pages.length - 1, opts.pageOverride))
      : autoPageIndex;

  const page: PageLayout | undefined = layout.pages[activePageIndex];

  // Smooth vertical camera scrolling (eases forward AND glides smoothly upward on repeat jumps!)
  const maxScrollY = isVerticalScroll
    ? Math.max(0, layout.totalSheetHeight - height)
    : 0;
  const targetScrollForSys = (sysIdx: number): number => {
    const sys = layout.allSystems[sysIdx];
    if (!sys) return 0;
    // Keep header visible on system 0; for subsequent systems place active row comfortably near upper ~30%
    if (sysIdx === 0) return 0;
    const anchorY = (height - layout.footerHeight) * 0.28;
    return Math.max(0, Math.min(maxScrollY, sys.topY - anchorY));
  };

  let scrollOffsetY = 0;
  if (isVerticalScroll) {
    if (opts.scrollYOverride !== null && opts.scrollYOverride !== undefined && !opts.isPlaying) {
      scrollOffsetY = Math.max(0, Math.min(maxScrollY, opts.scrollYOverride));
    } else if (activeMeasure && loc.phase !== "count-in") {
      const curSysIdx = activeMeasure.systemIndex;
      const curTarget = targetScrollForSys(curSysIdx);
      const stepMt = timeline.measureTimings[loc.stepIndex];
      const prevMt = loc.stepIndex > 0 ? timeline.measureTimings[loc.stepIndex - 1] : undefined;
      const prevSysIdx = prevMt ? (layout.measuresByIndex[prevMt.measureIndex]?.systemIndex ?? curSysIdx) : curSysIdx;
      const prevTarget = targetScrollForSys(prevSysIdx);

      // Smooth cosine glide across 0.55s whenever entering a new system (downward OR repeat-jump upward!)
      if (stepMt && prevSysIdx !== curSysIdx) {
        const elapsed = Math.max(0, opts.timeSec - stepMt.startSec);
        const glideDur = Math.min(0.6, Math.max(0.28, stepMt.durationSec * 0.35));
        if (elapsed < glideDur) {
          const u = elapsed / glideDur;
          const ease = 0.5 - 0.5 * Math.cos(Math.PI * u);
          scrollOffsetY = prevTarget + (curTarget - prevTarget) * ease;
        } else {
          scrollOffsetY = curTarget;
        }
      } else {
        scrollOffsetY = curTarget;
      }
    }
  }

  // 2. Scrollable Clip Viewport (keeps progress bar footer permanently crisp and unoccluded)
  ctx.save();
  if (isVerticalScroll) {
    ctx.beginPath();
    ctx.rect(0, 0, width, height - layout.footerHeight);
    ctx.clip();
    if (scrollOffsetY > 0) ctx.translate(0, -scrollOffsetY);
  }

  // Title & Sheet Metadata Header
  if (config.showTitleHeader) {
    drawSheetHeader(ctx, score, layout, palette);
  }

  // 3. Draw Systems & Measures
  const systemsToDraw = isVerticalScroll ? layout.allSystems : (page ? page.systems : []);
  if (systemsToDraw.length > 0) {
    for (let sIdx = 0; sIdx < systemsToDraw.length; sIdx++) {
      const sys = systemsToDraw[sIdx];
      const firstRow = sys.staffRows[0];
      const lastRow = sys.staffRows[sys.staffRows.length - 1];

      // Cull completely offscreen systems during vertical scroll for blazing 60fps canvas speed
      if (isVerticalScroll) {
        const screenTop = sys.topY - scrollOffsetY;
        const screenBot = sys.bottomY - scrollOffsetY;
        if (screenBot < -220 || screenTop > height + 220) continue;
      }

      // Subtle Instrument / Part label above left of first system
      if (sIdx === 0 && (isVerticalScroll || activePageIndex === 0) && firstRow && firstRow.partName && isPureJianpu) {
        ctx.save();
        ctx.fillStyle = palette.mutedInk;
        ctx.font = `600 ${Math.round(js * 0.40)}px "PingFang SC", "Microsoft YaHei UI", sans-serif`;
        ctx.textAlign = "left";
        ctx.textBaseline = "alphabetic";
        ctx.fillText(firstRow.partName, sys.x, (firstRow.jianpuY ?? firstRow.topY) - js * 0.92);
        ctx.restore();
      }

      // Active / Selected / Pending-Volta Range Measure Background Tint
      const selA = opts.editorSelection?.measureIndex ?? -1;
      const selB =
        opts.editorSelection?.endMeasureIndex !== null &&
        opts.editorSelection?.endMeasureIndex !== undefined
          ? opts.editorSelection.endMeasureIndex
          : selA;
      const selMin = Math.min(selA, selB);
      const selMax = Math.max(selA, selB);

      const pv = opts.showEditorChrome ? opts.pendingVoltaPreview : null;
      const pvEnd = pv ? (pv.hoverEndIdx ?? pv.startIdx) : -1;
      const pvMin = pv ? Math.min(pv.startIdx, pvEnd) : -1;
      const pvMax = pv ? Math.max(pv.startIdx, pvEnd) : -1;

      for (const ml of sys.measures) {
        const isCurrentMeasure = loc.phase === "playing" && ml.measureIndex === loc.measureIndex;
        const isInPendingVolta = Boolean(pv && ml.measureIndex >= pvMin && ml.measureIndex <= pvMax);
        const isSelectedMeasure =
          Boolean(opts.showEditorChrome) &&
          selA >= 0 &&
          ml.measureIndex >= selMin &&
          ml.measureIndex <= selMax;

        const padTop = isPureJianpu ? js * 0.55 : ls * 0.6;
        const padBot = isPureJianpu ? js * 0.4 : ls * (config.showLyrics ? 2.4 : 1.2);
        const boxTop = sys.topY - padTop + (isPureJianpu && sys.hasVoltaRow ? js * 0.45 : 0);
        const boxH = sys.bottomY - sys.topY + padTop + padBot - (isPureJianpu && sys.hasVoltaRow ? js * 0.45 : 0);

        if (isInPendingVolta && pv) {
          ctx.save();
          ctx.fillStyle = "rgba(245, 158, 11, 0.14)";
          ctx.strokeStyle = "rgba(245, 158, 11, 0.88)";
          ctx.lineWidth = Math.max(2, scale * 1.8);
          ctx.setLineDash([7 * scale, 4 * scale]);
          drawRoundedRect(ctx, ml.x + 2, boxTop, ml.width - 4, boxH, Math.round(8 * scale));
          ctx.fill();
          ctx.stroke();

          // Draw live preview volta top bracket hook so user sees the exact framed span!
          const bracketY = boxTop - Math.max(4, scale * 5);
          const hookH = Math.max(8, scale * 11);
          ctx.setLineDash([]);
          ctx.beginPath();
          if (ml.measureIndex === pvMin) {
            ctx.moveTo(ml.x + 3, bracketY + hookH);
            ctx.lineTo(ml.x + 3, bracketY);
          } else {
            ctx.moveTo(ml.x + 1, bracketY);
          }
          ctx.lineTo(ml.x + ml.width - 3, bracketY);
          if (ml.measureIndex === pvMax) {
            ctx.lineTo(ml.x + ml.width - 3, bracketY + hookH);
          }
          ctx.stroke();

          if (ml.measureIndex === pvMin) {
            ctx.fillStyle = "#d97706";
            ctx.font = `700 ${Math.round(Math.max(11, scale * 13))}px "Inter", "PingFang SC", sans-serif`;
            ctx.textAlign = "left";
            ctx.textBaseline = "bottom";
            ctx.fillText(
              `${pv.numbers}. 框选 M${pvMin + 1}–M${pvMax + 1}`,
              ml.x + 8,
              bracketY - 2
            );
          }
          ctx.restore();
        } else if (isCurrentMeasure && config.highlightStyle !== "cursor-bar") {
          ctx.save();
          ctx.fillStyle = hexToRgba(config.highlightColor, palette.isDark ? 0.13 : 0.065);
          drawRoundedRect(ctx, ml.x + 3, boxTop, ml.width - 6, boxH, Math.round(10 * scale));
          ctx.fill();
          ctx.restore();
        } else if (isSelectedMeasure) {
          ctx.save();
          if (selMax > selMin) {
            ctx.fillStyle = "rgba(59, 130, 246, 0.08)";
          }
          ctx.strokeStyle = selMax > selMin ? "rgba(59, 130, 246, 0.78)" : "rgba(59, 130, 246, 0.48)";
          ctx.lineWidth = Math.max(1.5, scale * (selMax > selMin ? 1.6 : 1.25));
          ctx.setLineDash([6 * scale, 4 * scale]);
          drawRoundedRect(ctx, ml.x + 2, boxTop, ml.width - 4, boxH, Math.round(8 * scale));
          if (selMax > selMin) ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }

      // Draw continuous Volta Ending Brackets (1st / 2nd / 3rd endings across multi-measure & cross-system spans!)
      drawVoltaBracketsOnSystem(ctx, sys, layout.voltaSpans, ls, js, isPureJianpu, palette);

      // Draw 5 staff lines & piano braces (in Staff / Combined mode)
      if (showStaff) {
        ctx.save();
        ctx.strokeStyle = palette.staffLine;
        ctx.lineWidth = Math.max(1.25, ls * 0.085);
        for (const row of sys.staffRows) {
          for (let line = 0; line < 5; line++) {
            const ly = row.topY + line * ls;
            ctx.beginPath();
            ctx.moveTo(sys.x, ly);
            ctx.lineTo(sys.x + sys.width, ly);
            ctx.stroke();
          }
        }
        if (firstRow && lastRow) {
          ctx.strokeStyle = palette.barline;
          ctx.lineWidth = Math.max(1.8, ls * 0.13);
          ctx.beginPath();
          ctx.moveTo(sys.x, firstRow.topY);
          ctx.lineTo(sys.x, lastRow.bottomY);
          ctx.stroke();
        }
        for (let r = 0; r < sys.staffRows.length - 1; r++) {
          const topR = sys.staffRows[r];
          const botR = sys.staffRows[r + 1];
          if (topR.isGrandTop && botR.isGrandBottom) {
            drawCurlyBrace(ctx, sys.x - ls * 0.28, topR.topY, botR.bottomY, ls * 1.1, palette.barline);
          }
        }
        ctx.restore();
      } else if (sys.staffRows.length >= 2 && firstRow && lastRow) {
        drawCurlyBrace(
          ctx,
          sys.x - js * 0.12,
          (firstRow.jianpuY ?? firstRow.topY) - js * 0.5,
          (lastRow.jianpuY ?? lastRow.bottomY) + js * 0.55,
          js * 0.35,
          palette.barline
        );
      }

      // Draw each Measure in this System
      for (let mLocal = 0; mLocal < sys.measures.length; mLocal++) {
        const ml = sys.measures[mLocal];
        const topBarY = showStaff ? firstRow.topY : (firstRow.jianpuY ?? firstRow.topY) - js * 0.62;
        const botBarY = showStaff ? lastRow.bottomY : (lastRow.jianpuY ?? lastRow.bottomY) + js * 0.72;

        // Measure number
        if (config.showMeasureNumbers && (!isPureJianpu || mLocal === 0 || opts.showEditorChrome)) {
          ctx.save();
          const numFont = isPureJianpu ? Math.round(js * 0.28) : Math.round(ls * 0.85);
          ctx.font = `600 ${numFont}px "Inter", sans-serif`;
          ctx.fillStyle = palette.measureNumColor;
          ctx.textAlign = "left";
          ctx.textBaseline = "alphabetic";
          const ny = isPureJianpu
            ? (firstRow.jianpuY ?? firstRow.topY) - js * 0.76
            : firstRow.topY - ls * 0.72;
          ctx.fillText(String(ml.measureNumber), ml.x + (isPureJianpu ? 4 : ls * 0.25), ny);
          ctx.restore();
        }

        // Rehearsal mark box
        if (ml.rehearsalMark) {
          ctx.save();
          const fontSize = Math.round(isPureJianpu ? js * 0.38 : ls * 1.1);
          ctx.font = `700 ${fontSize}px "Inter", sans-serif`;
          const tw = ctx.measureText(ml.rehearsalMark).width;
          const bx = ml.showClef ? ml.x + ls * 3.8 : ml.x + (isPureJianpu ? js * 0.28 : ls * 1.4);
          const by = isPureJianpu
            ? (firstRow.jianpuY ?? firstRow.topY) - js * 1.25
            : firstRow.topY - ls * 3.1;
          const bw = Math.max(fontSize * 1.4, tw + fontSize * 0.7);
          const bh = fontSize * 1.32;
          ctx.fillStyle = palette.rehearsalBg;
          ctx.strokeStyle = palette.rehearsalBorder;
          ctx.lineWidth = Math.max(1.3, scale * 1.2);
          drawRoundedRect(ctx, bx, by, bw, bh, 4 * scale);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = palette.ink;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(ml.rehearsalMark, bx + bw / 2, by + bh / 2);
          ctx.restore();
        }

        // Segno (𝄋) & Coda (𝄌) above left edge of measure
        const markTopY = isPureJianpu
          ? (firstRow.jianpuY ?? firstRow.topY) - js * 0.88
          : firstRow.topY - ls * 1.7;
        if (ml.segno) {
          ctx.save();
          ctx.fillStyle = "#b45309";
          ctx.font = `${Math.round(isPureJianpu ? js * 0.78 : ls * 2.5)}px "Bravura", serif`;
          ctx.textAlign = "left";
          ctx.textBaseline = "alphabetic";
          ctx.fillText(SMUFL.segno, ml.x + (isPureJianpu ? js * 0.14 : ls * 0.35), markTopY);
          ctx.restore();
        }
        if (ml.coda) {
          ctx.save();
          ctx.fillStyle = "#be123c";
          ctx.font = `${Math.round(isPureJianpu ? js * 0.78 : ls * 2.5)}px "Bravura", serif`;
          ctx.textAlign = "left";
          ctx.textBaseline = "alphabetic";
          ctx.fillText(SMUFL.coda, ml.x + (isPureJianpu ? js * 0.14 : ls * 0.35), markTopY);
          ctx.restore();
        }

        // Navigation jump text ("D.S. al Coda", "D.C. al Fine", "To Coda", "Fine") above right edge
        if (ml.navJump) {
          ctx.save();
          const nFont = Math.round(isPureJianpu ? js * 0.30 : ls * 0.96);
          ctx.font = `italic 700 ${nFont}px "Inter", "Georgia", serif`;
          ctx.fillStyle = ml.navJump === "Fine" ? "#0f766e" : "#7c3aed";
          ctx.textAlign = "right";
          ctx.textBaseline = "alphabetic";
          ctx.fillText(ml.navJump, ml.x + ml.width - 4, markTopY - 2);
          ctx.restore();
        }

        // Measure-level Intro Parentheses "(" on left / ")" on right (deduplicated if first/last event already has one)
        const primaryStaffKey = sys.staffRows[0]?.staffKey;
        const primaryEvs = primaryStaffKey ? (ml.eventsByStaff[primaryStaffKey] ?? []) : [];
        const firstHasParen = Boolean(primaryEvs[0]?.event.introParenStart);
        const lastHasParen = Boolean(primaryEvs[primaryEvs.length - 1]?.event.introParenEnd);

        if (ml.introParenStart && !firstHasParen) {
          drawIntroParen(
            ctx,
            ml.x + (isPureJianpu ? js * 0.22 : ls * 0.55),
            topBarY + (isPureJianpu ? js * 0.08 : 0),
            botBarY - (isPureJianpu ? js * 0.12 : 0),
            "left",
            palette.ink
          );
        }
        if (ml.introParenEnd && !lastHasParen) {
          drawIntroParen(
            ctx,
            ml.x + ml.width - (isPureJianpu ? js * 0.22 : ls * 0.55),
            topBarY + (isPureJianpu ? js * 0.08 : 0),
            botBarY - (isPureJianpu ? js * 0.12 : 0),
            "right",
            palette.ink
          );
        }

        // Left repeat-start barline "||:" (independent of right barline!)
        if (ml.repeatStart && firstRow && lastRow) {
          drawRepeatStartBar(
            ctx,
            ml.x + 2,
            topBarY,
            botBarY,
            isPureJianpu ? js * 0.34 : ls,
            palette.barline
          );
        }

        // Repeat pass count hint ("×3") if repeatTimes > 2
        if (ml.repeatEnd && ml.repeatTimes > 2) {
          ctx.save();
          ctx.font = `700 ${Math.round(isPureJianpu ? js * 0.28 : ls * 0.9)}px "Inter", sans-serif`;
          ctx.fillStyle = palette.mutedInk;
          ctx.textAlign = "right";
          ctx.textBaseline = "alphabetic";
          ctx.fillText(`×${ml.repeatTimes}`, ml.x + ml.width - 3, topBarY - (isPureJianpu ? js * 0.14 : ls * 0.4));
          ctx.restore();
        }

        // Measure Prefix & Events per Staff Row
        for (const row of sys.staffRows) {
          let px = ml.x + ls * 0.65;
          if (ml.showClef && showStaff) {
            ctx.save();
            ctx.font = smuflFont;
            ctx.fillStyle = palette.ink;
            ctx.textAlign = "left";
            ctx.textBaseline = "alphabetic";
            if (row.clef === "treble") ctx.fillText(SMUFL.trebleClef, px, row.bottomY - ls * 1);
            else if (row.clef === "bass") ctx.fillText(SMUFL.bassClef, px, row.bottomY - ls * 3);
            else ctx.fillText(SMUFL.altoClef, px, row.bottomY - ls * 2);
            ctx.restore();
            px += ls * 3.1;
          }

          if (ml.showKeySignature && showStaff && ml.keySignature !== 0) {
            ctx.save();
            ctx.font = smuflFont;
            ctx.fillStyle = palette.ink;
            ctx.textAlign = "left";
            ctx.textBaseline = "alphabetic";
            const isSharp = ml.keySignature > 0;
            const count = Math.abs(ml.keySignature);
            const steps = isSharp ? SHARP_STEPS[row.clef] : FLAT_STEPS[row.clef];
            const glyph = isSharp ? SMUFL.sharp : SMUFL.flat;
            for (let k = 0; k < count && k < 7; k++) {
              ctx.fillText(glyph, px + k * ls * 0.78, row.bottomY - steps[k] * (ls * 0.5));
            }
            ctx.restore();
            px += count * ls * 0.78 + ls * 0.55;
          }

          if (ml.showTimeSignature) {
            if (showStaff) {
              drawTimeSigNumber(ctx, ml.timeSignature.beats, px + ls * 0.85, row.topY + ls * 1, smuflFont, palette.ink);
              drawTimeSigNumber(ctx, ml.timeSignature.beatType, px + ls * 0.85, row.topY + ls * 3, smuflFont, palette.ink);
            } else if (row.jianpuY !== null) {
              drawStackedTimeSig(
                ctx,
                ml.timeSignature.beats,
                ml.timeSignature.beatType,
                ml.x + js * 0.45,
                row.jianpuY,
                js * 0.52,
                palette.ink
              );
            }
          }

          // Events for this staff row (active note uses playhead beat position so repeats highlight accurately on pass 2 too!)
          const evs = ml.eventsByStaff[row.staffKey] ?? [];
          for (const evL of evs) {
            const isPlayingActive =
              loc.phase === "playing" &&
              ml.measureIndex === loc.measureIndex &&
              loc.quarterBeatInMeasure >= evL.beatStart - 0.005 &&
              loc.quarterBeatInMeasure < evL.beatStart + evL.beatDuration - 0.002;

            let activeSubBeatIdx = -1;
            if (isPlayingActive) {
              const totalSub = evL.dashXs.length + 1;
              if (totalSub > 1) {
                const frac = Math.max(
                  0,
                  Math.min(0.999, (loc.quarterBeatInMeasure - evL.beatStart) / Math.max(0.01, evL.beatDuration))
                );
                activeSubBeatIdx = Math.floor(frac * totalSub);
              } else {
                activeSubBeatIdx = 0;
              }
            }

            const isSelected =
              Boolean(opts.showEditorChrome) &&
              opts.editorSelection?.eventId === evL.event.id &&
              opts.editorSelection?.measureIndex === ml.measureIndex;

            drawNoteEvent(
              ctx,
              evL,
              row,
              ml.keySignature,
              ls,
              smuflFont,
              palette,
              config,
              isPlayingActive,
              activeSubBeatIdx,
              isSelected
            );
          }
        }

        // Beam Groups
        for (const bg of ml.beamGroups) {
          const row = sys.staffRows.find((r) => r.staffKey === bg.staffKey);
          if (row) drawBeamGroup(ctx, bg, row, ls, palette.ink, showStaff, showJianpu);
        }

        // Ties & Slurs
        drawTiesAndSlurs(
          ctx,
          ml,
          layout.measuresByIndex[ml.measureIndex - 1],
          layout.measuresByIndex[ml.measureIndex + 1],
          sys.staffRows,
          ls,
          palette.ink,
          showStaff,
          isPureJianpu
        );

        // Right Barline (respects repeatEnd independently so ":||:" works!)
        if (firstRow && lastRow) {
          const rightBarType = ml.repeatEnd
            ? "repeat-end"
            : ml.barline === "repeat-start"
              ? "normal"
              : ml.barline;
          drawBarline(
            ctx,
            ml.x + ml.width,
            topBarY,
            botBarY,
            rightBarType,
            isPureJianpu ? js * 0.34 : ls,
            palette.barline
          );
        }
      }

      // Hover Ghost Note preview in Editor Insert Mode
      if (opts.showEditorChrome && opts.hoverGhost && showStaff) {
        const hg = opts.hoverGhost;
        if (sys.measures.some((m) => m.measureIndex === hg.measureIndex)) {
          ctx.save();
          ctx.fillStyle = "rgba(59, 130, 246, 0.42)";
          ctx.font = smuflFont;
          ctx.textAlign = "center";
          ctx.textBaseline = "alphabetic";
          ctx.fillText(SMUFL.noteBlack, hg.x, hg.y);
          ctx.restore();
        }
      }
    }

    // 4. Playhead Vertical Cursor
    if (
      activeMeasure &&
      (isVerticalScroll || activeMeasure.pageIndex === activePageIndex) &&
      config.highlightStyle !== "note-glow" &&
      (loc.phase === "playing" || loc.phase === "count-in")
    ) {
      const sys = layout.allSystems[activeMeasure.systemIndex];
      if (sys) {
        const cursorX =
          loc.phase === "count-in"
            ? activeMeasure.contentStartX
            : computePlayheadXInMeasure(activeMeasure, loc.quarterBeatInMeasure);
        const firstRow = sys.staffRows[0];
        const lastRow = sys.staffRows[sys.staffRows.length - 1];
        const topY = isPureJianpu
          ? (firstRow?.jianpuY ?? sys.topY) - js * 0.48
          : sys.topY - ls * 0.85;
        const botY = isPureJianpu
          ? (lastRow?.jianpuY ?? sys.bottomY) + js * 0.68
          : sys.bottomY + ls * (config.showLyrics ? 2.2 : 1.1);

        ctx.save();
        const glowW = isPureJianpu ? js * 0.24 : ls * 0.75;
        const glowGrad = ctx.createLinearGradient(cursorX - glowW, 0, cursorX + glowW, 0);
        glowGrad.addColorStop(0, hexToRgba(config.highlightColor, 0));
        glowGrad.addColorStop(0.5, hexToRgba(config.highlightColor, 0.24));
        glowGrad.addColorStop(1, hexToRgba(config.highlightColor, 0));
        ctx.fillStyle = glowGrad;
        ctx.fillRect(cursorX - glowW, topY, glowW * 2, botY - topY);

        ctx.strokeStyle = config.highlightColor;
        ctx.lineWidth = Math.max(2.6, scale * 3.0);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(cursorX, topY);
        ctx.lineTo(cursorX, botY);
        ctx.stroke();

        ctx.fillStyle = config.highlightColor;
        const tri = Math.max(6, scale * 8.5);
        ctx.beginPath();
        ctx.moveTo(cursorX, topY + tri * 0.65);
        ctx.lineTo(cursorX - tri * 0.75, topY - tri * 0.6);
        ctx.lineTo(cursorX + tri * 0.75, topY - tri * 0.6);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }
  }

  ctx.restore(); // end clip + vertical scroll transform

  // 5a. Active Repeat Pass Badge (fixed top-right when repeating!)
  if (loc.phase === "playing" && (loc.passNumber > 1 || loc.jumpLabel)) {
    const label = loc.jumpLabel || `第 ${loc.passNumber} / ${loc.totalPasses} 遍`;
    ctx.save();
    ctx.font = `600 ${Math.round(15 * scale)}px "PingFang SC", "Inter", sans-serif`;
    const tw = ctx.measureText(label).width;
    const bw = Math.max(Math.round(98 * scale), tw + Math.round(28 * scale));
    const bh = Math.round(32 * scale);
    const bx = width - bw - Math.round(52 * scale);
    const by = Math.round(16 * scale);
    ctx.fillStyle = "rgba(180, 83, 9, 0.92)";
    drawRoundedRect(ctx, bx, by, bw, bh, bh / 2);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, bx + bw / 2, by + bh / 2);
    ctx.restore();
  }

  // 5b. Performer Upcoming Jump / Repeat Cue (bottom-right)
  if (loc.phase === "playing" && loc.jumpFromEnd && loc.progressInMeasure >= 0.4) {
    ctx.save();
    ctx.font = `600 ${Math.round(16 * scale)}px "PingFang SC", "Inter", sans-serif`;
    const tw = ctx.measureText(loc.jumpFromEnd).width;
    const bw = Math.max(Math.round(168 * scale), tw + Math.round(32 * scale));
    const bh = Math.round(36 * scale);
    const bx = width - bw - Math.round(52 * scale);
    const by = height - layout.footerHeight - bh - Math.round(10 * scale);
    ctx.fillStyle = "rgba(124, 58, 237, 0.92)";
    drawRoundedRect(ctx, bx, by, bw, bh, bh / 2);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(loc.jumpFromEnd, bx + bw / 2, by + bh / 2);
    ctx.restore();
  } else if (
    !isVerticalScroll &&
    loc.phase === "playing" &&
    page &&
    activePageIndex < layout.pages.length - 1 &&
    loc.measureIndex === page.lastMeasureIndex
  ) {
    ctx.save();
    const bw = Math.round(176 * scale);
    const bh = Math.round(36 * scale);
    const bx = width - bw - Math.round(52 * scale);
    const by = height - layout.footerHeight - bh - Math.round(10 * scale);
    ctx.fillStyle = hexToRgba(config.highlightColor, 0.92);
    drawRoundedRect(ctx, bx, by, bw, bh, bh / 2);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = `600 ${Math.round(16 * scale)}px "PingFang SC", "Inter", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`即将翻至第 ${activePageIndex + 2} 页 →`, bx + bw / 2, by + bh / 2);
    ctx.restore();
  }

  // 6. Count-in Pre-Roll Overlay
  if (loc.phase === "count-in" && (opts.isPlaying || !opts.showEditorChrome)) {
    ctx.save();
    const totalB = Math.max(1, loc.countInTotalBeats);
    const dotGap = Math.round(34 * scale);
    const pillW = Math.round((156 + totalB * 34) * scale);
    const pillH = Math.round(44 * scale);
    const px = width - pillW - Math.round(64 * scale);
    const py = Math.round(18 * scale);

    ctx.fillStyle = palette.countInBg;
    drawRoundedRect(ctx, px, py, pillW, pillH, pillH / 2);
    ctx.fill();

    ctx.fillStyle = palette.countInText;
    ctx.font = `600 ${Math.round(15 * scale)}px "PingFang SC", "Inter", sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("预备拍", px + Math.round(22 * scale), py + pillH / 2);

    const startDotX = px + Math.round(108 * scale);
    const dotY = py + pillH / 2;
    for (let b = 0; b < totalB; b++) {
      const isCurrent = b === loc.countInBeatIndex;
      const isPast = b < loc.countInBeatIndex;
      const r = Math.round((isCurrent ? 13 : 9.5) * scale);
      ctx.beginPath();
      ctx.arc(startDotX + b * dotGap, dotY, r, 0, Math.PI * 2);
      ctx.fillStyle = isCurrent
        ? config.highlightColor
        : isPast
          ? hexToRgba(config.highlightColor, 0.45)
          : "rgba(255,255,255,0.22)";
      ctx.fill();

      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.font = `700 ${Math.round((isCurrent ? 14 : 11.5) * scale)}px "Inter", sans-serif`;
      ctx.fillText(String(b + 1), startDotX + b * dotGap, dotY + 1);
    }
    ctx.restore();
  }

  // 7. Fixed Bottom Progress Bar & Page / Pass Status
  if (config.showProgressBar) {
    ctx.save();
    ctx.fillStyle = hexToRgba(palette.bgGradientBottom, 0.94);
    ctx.fillRect(0, height - layout.footerHeight, width, layout.footerHeight);

    const padX = Math.round((height > width ? 54 : 84) * scale);
    const barY = height - Math.round(22 * scale);
    const barW = width - padX * 2;
    const barH = Math.max(4, Math.round(5 * scale));
    const prog = Math.max(0, Math.min(1, opts.timeSec / Math.max(0.1, timeline.totalDurationSec)));

    ctx.fillStyle = palette.progressTrack;
    drawRoundedRect(ctx, padX, barY, barW, barH, barH / 2);
    ctx.fill();

    if (prog > 0) {
      ctx.fillStyle = config.highlightColor;
      drawRoundedRect(ctx, padX, barY, Math.max(barH, barW * prog), barH, barH / 2);
      ctx.fill();
    }

    ctx.fillStyle = palette.mutedInk;
    ctx.font = `500 ${Math.round(14 * scale)}px "Inter", "PingFang SC", monospace`;
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    const passTag = loc.totalPasses > 1 ? ` · 第 ${loc.passNumber}/${loc.totalPasses} 遍` : "";
    const statusText =
      loc.phase === "count-in"
        ? `预备拍 ${loc.countInBeatIndex + 1}/${loc.countInTotalBeats}`
        : `第 ${loc.measureIndex + 1} / ${score.measures.length} 小节 · 第 ${loc.beatNumberInMeasure} 拍${passTag}`;
    ctx.fillText(statusText, padX, barY - Math.round(8 * scale));

    ctx.textAlign = "right";
    const modeLabel = !isVerticalScroll
      ? `第 ${activePageIndex + 1}/${Math.max(1, layout.pages.length)} 页   `
      : "纵向滚动   ";
    ctx.fillText(
      `${modeLabel}${formatTimecode(opts.timeSec)} / ${formatTimecode(timeline.totalDurationSec)}`,
      width - padX,
      barY - Math.round(8 * scale)
    );
    ctx.restore();
  }

  // 8. Authorship / Copyright Watermark Overlay (WYSIWYG in live preview & MP4 video export!)
  drawAuthorshipWatermarkOverlay(ctx, score, config, layout, palette);

  return { activePageIndex, scrollOffsetY, maxScrollY };
}

export interface CanvasHitResult {
  measureIndex: number;
  partId: string;
  staffIndex: number;
  staffKey: string;
  eventId: string | null;
  subBeatIndex: number;
  clickedPitch: Pitch;
  snappedY: number;
  snappedX: number;
}

export function hitTestScoreCanvas(
  layout: ScoreLayout,
  pageIndex: number,
  canvasX: number,
  canvasY: number,
  scrollOffsetY = 0,
  isVerticalScroll = false
): CanvasHitResult | null {
  const systems = isVerticalScroll ? layout.allSystems : (layout.pages[pageIndex]?.systems ?? []);
  if (!systems.length) return null;
  const x = canvasX;
  const y = canvasY + scrollOffsetY;
  const ls = layout.lineSpacing;
  const js = layout.jianpuSize;

  for (const sys of systems) {
    if (y < sys.topY - Math.max(ls * 3, js * 0.9) || y > sys.bottomY + Math.max(ls * 4, js * 1.0)) {
      continue;
    }

    let bestRow = sys.staffRows[0];
    let bestRowDist = Infinity;
    for (const row of sys.staffRows) {
      const midY = (row.topY + row.bottomY) / 2;
      const dist = Math.abs(y - midY);
      if (dist < bestRowDist) {
        bestRowDist = dist;
        bestRow = row;
      }
    }
    if (!bestRow) continue;

    for (const ml of sys.measures) {
      if (x >= ml.x && x <= ml.x + ml.width) {
        const staffStep = Math.round((bestRow.bottomY - y) / (ls * 0.5));
        const clampedStep = Math.max(-6, Math.min(14, staffStep));
        const clickedPitch = pitchForStaffStep(clampedStep, bestRow.clef, ml.keySignature);
        const snappedY = bestRow.bottomY - clampedStep * (ls * 0.5);

        const evs = ml.eventsByStaff[bestRow.staffKey] ?? [];
        let hitEvent: EventLayout | null = null;
        let bestDist = Infinity;
        for (const evL of evs) {
          if (x >= evL.x - 4 && x <= evL.x + evL.width + 4) {
            hitEvent = evL;
            break;
          }
          const d = Math.abs(x - evL.centerX);
          if (d < Math.max(ls * 1.5, js * 0.7) && d < bestDist) {
            bestDist = d;
            hitEvent = evL;
          }
        }

        let subBeatIndex = 0;
        if (hitEvent && hitEvent.dashXs.length > 0) {
          const pts = [hitEvent.centerX, ...hitEvent.dashXs];
          let minSubDist = Infinity;
          pts.forEach((pxPt, sIdx) => {
            const sd = Math.abs(x - pxPt);
            if (sd < minSubDist) {
              minSubDist = sd;
              subBeatIndex = sIdx;
            }
          });
        }

        return {
          measureIndex: ml.measureIndex,
          partId: bestRow.partId,
          staffIndex: bestRow.staffIndex,
          staffKey: bestRow.staffKey,
          eventId: hitEvent?.event.id ?? null,
          subBeatIndex,
          clickedPitch,
          snappedY,
          snappedX: hitEvent ? hitEvent.centerX : x,
        };
      }
    }
  }
  return null;
}

export function getStaffStepForPitch(p: Pitch, clef: "treble" | "bass" | "alto"): number {
  return staffStepForPitch(p, clef);
}
