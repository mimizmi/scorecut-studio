import type { ProjectData } from "../types/project";
import { computeScoreLayout, getResolutionSize } from "./scoreLayout";
import { preloadWatermarkImage, renderScoreFrame } from "./scoreRenderer";
import { buildProjectTimeline } from "./timingEngine";

export interface ExportProgress {
  phase: "preparing" | "rendering" | "finalizing" | "done" | "error" | "cancelled";
  frame: number;
  totalFrames: number;
  percent: number;
  message: string;
  url?: string;
  filename?: string;
  sizeBytes?: number;
}

function canvasToPngBuffer(canvas: HTMLCanvasElement): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("Canvas PNG 编码失败"));
          return;
        }
        blob.arrayBuffer().then(resolve).catch(reject);
      },
      "image/png"
    );
  });
}

export async function exportProjectVideo(
  project: ProjectData,
  outputName: string,
  onProgress: (p: ExportProgress) => void,
  abortSignal?: AbortSignal
): Promise<ExportProgress> {
  // Explicitly force-load Bravura SMuFL font & any custom watermark logo image before rendering Frame 0
  await document.fonts.load('60px "Bravura"', "\uE050\uE0A4");
  await document.fonts.ready;
  if (project.videoConfig.watermarkEnabled && project.videoConfig.watermarkImage) {
    await preloadWatermarkImage(project.videoConfig.watermarkImage);
  }

  const { width, height } = getResolutionSize(project.videoConfig.resolution);
  const fps = project.videoConfig.fps;
  const timeline = buildProjectTimeline(project);
  const totalDurationSec = Math.max(1.0, timeline.totalDurationSec + 0.5);
  const totalFrames = Math.max(1, Math.ceil(totalDurationSec * fps));

  onProgress({
    phase: "preparing",
    frame: 0,
    totalFrames,
    percent: 0,
    message: "正在初始化渲染画布与 FFmpeg 混音管道...",
  });

  const layout = computeScoreLayout(project.score, project.videoConfig, timeline, width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("无法创建 2D Canvas 渲染上下文");
  }

  const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${wsProto}//${window.location.host}/api/projects/${project.id}/export/video`;

  return await new Promise<ExportProgress>((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.binaryType = "arraybuffer";
    let finished = false;

    const handleAbort = () => {
      if (finished) return;
      finished = true;
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "cancel" }));
        }
        ws.close();
      } catch {
        // ignore
      }
      const res: ExportProgress = {
        phase: "cancelled",
        frame: 0,
        totalFrames,
        percent: 0,
        message: "已取消导出",
      };
      onProgress(res);
      resolve(res);
    };

    if (abortSignal) {
      if (abortSignal.aborted) {
        handleAbort();
        return;
      }
      abortSignal.addEventListener("abort", handleAbort, { once: true });
    }

    ws.onerror = () => {
      if (finished) return;
      finished = true;
      reject(new Error("无法连接到后端视频导出服务"));
    };

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: "init",
          project,
          width,
          height,
          fps,
          totalDurationSec,
          outputName,
        })
      );
    };

    ws.onmessage = async (ev) => {
      if (finished) return;
      if (typeof ev.data !== "string") return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }

      if (msg.type === "error") {
        finished = true;
        ws.close();
        reject(new Error(String(msg.message || "导出失败")));
        return;
      }

      if (msg.type === "done") {
        finished = true;
        ws.close();
        const doneState: ExportProgress = {
          phase: "done",
          frame: totalFrames,
          totalFrames,
          percent: 100,
          message: "视频导出完成！",
          url: String(msg.url || ""),
          filename: String(msg.filename || ""),
          sizeBytes: Number(msg.sizeBytes || 0),
        };
        onProgress(doneState);
        resolve(doneState);
        return;
      }

      if (msg.type === "ready") {
        try {
          for (let f = 0; f < totalFrames; f++) {
            if (finished || abortSignal?.aborted) return;

            const t = f / fps;
            renderScoreFrame(ctx, project.score, project.videoConfig, layout, timeline, {
              timeSec: t,
              isPlaying: true,
              showEditorChrome: false,
            });

            const buf = await canvasToPngBuffer(canvas);
            if (finished || abortSignal?.aborted) return;

            // Backpressure guard so browser RAM stays low
            while (ws.bufferedAmount > 8 * 1024 * 1024) {
              await new Promise((r) => setTimeout(r, 15));
              if (finished || abortSignal?.aborted) return;
            }
            ws.send(buf);

            if (f % 3 === 0 || f === totalFrames - 1) {
              const pct = Math.min(96, Math.round(((f + 1) / totalFrames) * 96));
              onProgress({
                phase: "rendering",
                frame: f + 1,
                totalFrames,
                percent: pct,
                message: `正在渲染视频帧 ${f + 1} / ${totalFrames} (${width}×${height} ${fps}fps)...`,
              });
              // Yield to UI thread so progress bar & cancel stay snappy
              await new Promise((r) => setTimeout(r, 0));
            }
          }

          onProgress({
            phase: "finalizing",
            frame: totalFrames,
            totalFrames,
            percent: 98,
            message: "正在合成多轨音频并封装 H.264 MP4...",
          });
          ws.send(JSON.stringify({ type: "finish" }));
        } catch (err) {
          if (!finished) {
            finished = true;
            try {
              ws.close();
            } catch {
              // ignore
            }
            reject(err);
          }
        }
      }
    };
  });
}
