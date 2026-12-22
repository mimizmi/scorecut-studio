from __future__ import annotations

import asyncio
import re
import subprocess
import tempfile
import time
from pathlib import Path

from ..audio.synth_export import compute_measure_timings, render_score_and_metronome_wavs
from ..models import ProjectData
from ..runtime_paths import get_ffmpeg_executable, subprocess_no_window_kwargs
from ..storage import exports_dir, media_dir


def _safe_filename(name: str) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\s]+', "_", name.strip())
    return cleaned[:48] or "scorecut_video"


class VideoExportSession:
    """Streams PNG frames over stdin into FFmpeg and mixes all project audio tracks into H.264/AAC MP4."""

    def __init__(
        self,
        project: ProjectData,
        width: int,
        height: int,
        fps: int,
        total_duration_sec: float,
        output_name: str | None = None,
    ) -> None:
        self.project = project
        self.width = width
        self.height = height
        self.fps = fps
        self.total_duration_sec = max(1.0, total_duration_sec)
        self.temp_dir = Path(tempfile.mkdtemp(prefix="scorecut_exp_"))

        stamp = time.strftime("%Y%m%d_%H%M%S")
        base = _safe_filename(output_name or project.score.title or project.name)
        self.output_filename = f"{base}_{stamp}.mp4"
        self.output_path = exports_dir(project.id) / self.output_filename
        self.proc: subprocess.Popen[bytes] | None = None
        self.stderr_tail: list[str] = []

    def start(self) -> None:
        vc = self.project.videoConfig
        _, count_in_sec = compute_measure_timings(self.project.score, vc.countInMeasures)

        score_wav, metro_wav = render_score_and_metronome_wavs(
            project=self.project,
            total_duration_sec=self.total_duration_sec,
            out_dir=self.temp_dir,
            include_score=vc.includeScoreSynthInExport,
            include_metronome=vc.includeMetronomeInExport,
            include_count_in_clicks=(vc.countInMeasures > 0),
        )

        # Build FFmpeg command
        cmd: list[str] = [
            get_ffmpeg_executable(),
            "-y",
            "-v", "error",
            "-f", "image2pipe",
            "-vcodec", "png",
            "-framerate", str(self.fps),
            "-i", "pipe:0",
        ]

        audio_inputs: list[tuple[int, str]] = []  # (input_idx, filter_chain)
        next_idx = 1

        # Uploaded audio tracks (respecting Solo & Mute)
        any_solo = any(t.solo for t in self.project.audioTracks)
        mdir = media_dir(self.project.id)
        for track in self.project.audioTracks:
            if track.muted or (any_solo and not track.solo):
                continue
            fpath = mdir / track.filename
            if not fpath.exists():
                continue
            cmd.extend(["-i", str(fpath)])
            idx = next_idx
            next_idx += 1

            filters: list[str] = []
            t_start = max(0.0, track.trimStartSec)
            t_end = track.trimEndSec if track.trimEndSec > t_start else 0.0
            if t_start > 0.0 or t_end > 0.0:
                if t_end > 0.0:
                    filters.append(f"atrim=start={t_start:.4f}:end={t_end:.4f}")
                else:
                    filters.append(f"atrim=start={t_start:.4f}")
                filters.append("asetpts=PTS-STARTPTS")

            # Shift track forward by count_in_sec + offsetSec
            delay_sec = count_in_sec + track.offsetSec
            if delay_sec < 0.0:
                filters.append(f"atrim=start={abs(delay_sec):.4f}")
                filters.append("asetpts=PTS-STARTPTS")
            elif delay_sec > 0.001:
                delay_ms = int(round(delay_sec * 1000.0))
                filters.append(f"adelay={delay_ms}|{delay_ms}")

            # Stereo pan + volume
            pan = max(-1.0, min(1.0, track.pan))
            l_gain = max(0.0, min(2.0, track.volume * (1.0 - max(0.0, pan))))
            r_gain = max(0.0, min(2.0, track.volume * (1.0 - max(0.0, -pan))))
            filters.append("aformat=sample_rates=44100:channel_layouts=stereo")
            filters.append(f"pan=stereo|c0={l_gain:.4f}*c0|c1={r_gain:.4f}*c1")

            audio_inputs.append((idx, ",".join(filters)))

        if score_wav is not None and score_wav.exists():
            cmd.extend(["-i", str(score_wav)])
            idx = next_idx
            next_idx += 1
            vol = max(0.0, min(2.0, vc.scoreSynthVolume))
            audio_inputs.append((idx, f"aformat=sample_rates=44100:channel_layouts=stereo,volume={vol:.4f}"))

        if metro_wav is not None and metro_wav.exists():
            cmd.extend(["-i", str(metro_wav)])
            idx = next_idx
            next_idx += 1
            vol = max(0.0, min(2.0, vc.metronomeVolume))
            audio_inputs.append((idx, f"aformat=sample_rates=44100:channel_layouts=stereo,volume={vol:.4f}"))

        if not audio_inputs:
            # Generate silent stereo audio so MP4 always has valid audio track for players/editors
            cmd.extend(["-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100"])
            idx = next_idx
            next_idx += 1
            audio_inputs.append((idx, "aformat=sample_rates=44100:channel_layouts=stereo"))

        # Assemble filter_complex for audio mixing
        fc_parts: list[str] = []
        mix_labels: list[str] = []
        for idx, chain in audio_inputs:
            lbl = f"[a{idx}]"
            fc_parts.append(f"[{idx}:a]{chain}{lbl}")
            mix_labels.append(lbl)

        if len(mix_labels) == 1:
            fc_parts.append(f"{mix_labels[0]}alimiter=limit=0.95[aout]")
        else:
            joined = "".join(mix_labels)
            fc_parts.append(
                f"{joined}amix=inputs={len(mix_labels)}:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]"
            )

        cmd.extend([
            "-filter_complex", ";".join(fc_parts),
            "-map", "0:v:0",
            "-map", "[aout]",
            "-c:v", "libx264",
            "-preset", "medium",
            "-crf", "18",
            "-pix_fmt", "yuv420p",
            "-c:a", "aac",
            "-b:a", "192k",
            "-t", f"{self.total_duration_sec:.3f}",
            "-movflags", "+faststart",
            str(self.output_path),
        ])

        self.proc = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            bufsize=1024 * 1024 * 4,
            **subprocess_no_window_kwargs(),
        )

    def write_frame_sync(self, png_bytes: bytes) -> None:
        if self.proc is None or self.proc.stdin is None:
            raise RuntimeError("FFmpeg exporter is not running.")
        if self.proc.poll() is not None:
            err = (self.proc.stderr.read().decode("utf-8", errors="replace") if self.proc.stderr else "")
            raise RuntimeError(f"FFmpeg 提前退出 (code={self.proc.returncode}): {err}")
        self.proc.stdin.write(png_bytes)

    async def write_frame(self, png_bytes: bytes) -> None:
        await asyncio.to_thread(self.write_frame_sync, png_bytes)

    def finish_sync(self) -> Path:
        if self.proc is None:
            raise RuntimeError("FFmpeg exporter was not started.")
        try:
            if self.proc.stdin:
                self.proc.stdin.flush()
                self.proc.stdin.close()
        except Exception:
            pass
        stderr_bytes = self.proc.stderr.read() if self.proc.stderr else b""
        rc = self.proc.wait(timeout=180)
        self._cleanup_temp()
        if rc != 0:
            err_msg = stderr_bytes.decode("utf-8", errors="replace").strip()
            raise RuntimeError(f"FFmpeg 编码失败 (code={rc}): {err_msg}")
        return self.output_path

    async def finish(self) -> Path:
        return await asyncio.to_thread(self.finish_sync)

    def abort(self) -> None:
        if self.proc is not None:
            try:
                if self.proc.stdin:
                    self.proc.stdin.close()
            except Exception:
                pass
            try:
                self.proc.terminate()
                self.proc.wait(timeout=5)
            except Exception:
                try:
                    self.proc.kill()
                except Exception:
                    pass
            self.proc = None
        self._cleanup_temp()

    def _cleanup_temp(self) -> None:
        import shutil
        shutil.rmtree(self.temp_dir, ignore_errors=True)
