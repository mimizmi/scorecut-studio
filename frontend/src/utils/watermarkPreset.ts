import type { VideoConfig, WatermarkPosition, WatermarkStyle } from "../types/project";

const DEFAULT_WATERMARK_STORAGE_KEY = "scorecut_default_watermark_v1";

export interface WatermarkPreset {
  watermarkText: string;
  watermarkSubtext: string;
  watermarkPosition: WatermarkPosition;
  watermarkStyle: WatermarkStyle;
  watermarkOpacity: number;
  watermarkScale: number;
  watermarkTiled: boolean;
  watermarkColor: string;
  watermarkImage: string | null;
}

export function saveWatermarkPreset(config: VideoConfig): void {
  const preset: WatermarkPreset = {
    watermarkText: config.watermarkText ?? "",
    watermarkSubtext: config.watermarkSubtext ?? "",
    watermarkPosition: config.watermarkPosition ?? "bottom-right",
    watermarkStyle: config.watermarkStyle ?? "badge",
    watermarkOpacity: config.watermarkOpacity ?? 0.48,
    watermarkScale: config.watermarkScale ?? 1.0,
    watermarkTiled: Boolean(config.watermarkTiled),
    watermarkColor: config.watermarkColor ?? "",
    watermarkImage: config.watermarkImage ?? null,
  };
  try {
    localStorage.setItem(DEFAULT_WATERMARK_STORAGE_KEY, JSON.stringify(preset));
  } catch {
    // ignore storage quota errors
  }
}

export function loadWatermarkPreset(): WatermarkPreset | null {
  try {
    const raw = localStorage.getItem(DEFAULT_WATERMARK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WatermarkPreset>;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      watermarkText: typeof parsed.watermarkText === "string" ? parsed.watermarkText : "",
      watermarkSubtext: typeof parsed.watermarkSubtext === "string" ? parsed.watermarkSubtext : "",
      watermarkPosition: (parsed.watermarkPosition as WatermarkPosition) ?? "bottom-right",
      watermarkStyle: (parsed.watermarkStyle as WatermarkStyle) ?? "badge",
      watermarkOpacity: typeof parsed.watermarkOpacity === "number" ? parsed.watermarkOpacity : 0.48,
      watermarkScale: typeof parsed.watermarkScale === "number" ? parsed.watermarkScale : 1.0,
      watermarkTiled: Boolean(parsed.watermarkTiled),
      watermarkColor: typeof parsed.watermarkColor === "string" ? parsed.watermarkColor : "",
      watermarkImage: typeof parsed.watermarkImage === "string" ? parsed.watermarkImage : null,
    };
  } catch {
    return null;
  }
}

export function hasSavedWatermarkPreset(): boolean {
  try {
    return Boolean(localStorage.getItem(DEFAULT_WATERMARK_STORAGE_KEY));
  } catch {
    return false;
  }
}

export function clearWatermarkPreset(): void {
  try {
    localStorage.removeItem(DEFAULT_WATERMARK_STORAGE_KEY);
  } catch {
    // ignore
  }
}

/**
 * Resize an uploaded Logo / Seal / QR image file into a crisp compact <= 256x256 PNG Data URL
 * so project JSON stays lightweight while preserving full alpha transparency.
 */
export async function imageFileToWatermarkDataUrl(file: File, maxDim = 256): Promise<string> {
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取水印图片失败"));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("解码水印图片失败"));
    el.src = rawUrl;
  });

  const w = Math.max(1, img.naturalWidth);
  const h = Math.max(1, img.naturalHeight);
  const ratio = Math.min(1, maxDim / Math.max(w, h));
  const outW = Math.max(1, Math.round(w * ratio));
  const outH = Math.max(1, Math.round(h * ratio));

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return rawUrl;
  ctx.clearRect(0, 0, outW, outH);
  ctx.drawImage(img, 0, 0, outW, outH);
  return canvas.toDataURL("image/png");
}
