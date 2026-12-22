from __future__ import annotations

import math
import subprocess
import uuid
from pathlib import Path

import numpy as np
from scipy import signal

from ..models import (
    AudioAnalysis,
    Measure,
    Part,
    Pitch,
    ScoreDocument,
    ScoreEvent,
    StaffData,
    TimeSignature,
)
from ..runtime_paths import get_ffmpeg_executable, subprocess_no_window_kwargs

MAJOR_PROFILE = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR_PROFILE = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
NOTE_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
MAJOR_FIFTHS = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5]
MINOR_FIFTHS = [-3, 4, -1, 6, 1, -4, 3, -2, 5, 0, -5, 2]
MIDI_SHARP = [
    ("C", 0), ("C", 1), ("D", 0), ("D", 1), ("E", 0), ("F", 0),
    ("F", 1), ("G", 0), ("G", 1), ("A", 0), ("A", 1), ("B", 0),
]


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


def decode_audio_mono(filepath: Path, sr: int = 22050) -> np.ndarray:
    """Decode any audio file via FFmpeg into float32 mono PCM array."""
    cmd = [
        get_ffmpeg_executable(),
        "-v", "error",
        "-i", str(filepath),
        "-f", "f32le",
        "-ac", "1",
        "-ar", str(sr),
        "pipe:1",
    ]
    proc = subprocess.run(cmd, capture_output=True, check=False, **subprocess_no_window_kwargs())
    if proc.returncode != 0 or not proc.stdout:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"FFmpeg 音频解码失败: {err or '未知错误'}")
    samples = np.frombuffer(proc.stdout, dtype=np.float32)
    return samples


def _compute_waveform_peaks(samples: np.ndarray, num_bins: int = 1600) -> list[float]:
    if samples.size == 0:
        return [0.0] * 64
    n = min(num_bins, max(64, samples.size // 64))
    chunk = max(1, samples.size // n)
    trimmed = samples[: chunk * n].reshape(n, chunk)
    peaks = np.max(np.abs(trimmed), axis=1)
    max_p = float(np.max(peaks)) if peaks.size else 1.0
    if max_p > 1e-6:
        peaks = peaks / max_p
    return [round(float(v), 4) for v in peaks]


def _estimate_key(freqs: np.ndarray, mag: np.ndarray) -> tuple[str, int]:
    """Estimate musical key via 12-bin chroma + Krumhansl-Schmuckler correlation."""
    valid = (freqs >= 65.0) & (freqs <= 2400.0)
    if not np.any(valid):
        return "C major", 0
    f_sub = freqs[valid]
    m_sub = mag[valid, :].mean(axis=1)
    midi = 69.0 + 12.0 * np.log2(f_sub / 440.0)
    pcs = np.mod(np.round(midi).astype(int), 12)
    chroma = np.zeros(12, dtype=np.float64)
    for pc in range(12):
        chroma[pc] = float(m_sub[pcs == pc].sum())
    if chroma.sum() < 1e-8:
        return "C major", 0

    best_score = -1e9
    best_label = "C major"
    best_fifths = 0
    for root in range(12):
        rot = np.roll(chroma, -root)
        c_maj = float(np.corrcoef(rot, MAJOR_PROFILE)[0, 1])
        c_min = float(np.corrcoef(rot, MINOR_PROFILE)[0, 1])
        if c_maj > best_score:
            best_score = c_maj
            best_label = f"{NOTE_NAMES[root]} major"
            best_fifths = MAJOR_FIFTHS[root]
        if c_min > best_score:
            best_score = c_min
            best_label = f"{NOTE_NAMES[root]} minor"
            best_fifths = MINOR_FIFTHS[root]
    return best_label, best_fifths


def _dp_beat_track(
    onset_env: np.ndarray,
    fps: float,
    bpm: float,
    first_onset_sec: float = 0.0,
) -> list[float]:
    """Ellis (2007) dynamic programming beat tracker anchored after leading silence."""
    n = len(onset_env)
    if n < 8:
        return []
    period = max(4.0, (60.0 / bpm) * fps)
    tightness = 100.0

    # Smooth onset slightly with Gaussian kernel
    win = max(3, int(round(period / 12.0)) | 1)
    k = signal.windows.gaussian(win, std=max(0.8, win / 4.0))
    k /= k.sum()
    local_score = np.convolve(onset_env, k, mode="same")

    cum_score = np.zeros(n, dtype=np.float64)
    backlink = np.full(n, -1, dtype=np.int32)

    min_lag = max(2, int(round(0.5 * period)))
    max_lag = max(min_lag + 1, int(round(2.0 * period)))
    lags = np.arange(min_lag, max_lag + 1, dtype=np.float64)
    penalties = -tightness * (np.log(lags / period) ** 2)

    for t in range(n):
        best_prev = -1
        best_val = 0.0
        lo = max(0, t - max_lag)
        hi = t - min_lag + 1
        if hi > lo:
            # candidate prev indices in [lo, hi)
            prev_idxs = np.arange(lo, hi)
            dist = t - prev_idxs  # matches lags
            pen = penalties[dist - min_lag]
            cand = cum_score[prev_idxs] + pen
            arg = int(np.argmax(cand))
            if cand[arg] > 0:
                best_val = float(cand[arg])
                best_prev = int(prev_idxs[arg])
        cum_score[t] = local_score[t] + best_val
        backlink[t] = best_prev

    # Start backtracking from strongest peak in last ~2 periods
    tail_start = max(0, n - int(round(period * 2.5)))
    end_idx = tail_start + int(np.argmax(cum_score[tail_start:]))
    beats_idx: list[int] = []
    cur = end_idx
    while cur >= 0:
        beats_idx.append(cur)
        cur = int(backlink[cur])
    beats_idx.reverse()

    # Fill leading beats back toward first_onset_sec (never extrapolate fake beats into opening silence!)
    min_valid_idx = max(0, int(round(max(0.0, first_onset_sec - 0.06) * fps)))
    while beats_idx and beats_idx[0] - period >= min_valid_idx:
        beats_idx.insert(0, max(min_valid_idx, int(round(beats_idx[0] - period))))

    beats_idx = [idx for idx in beats_idx if idx >= max(0, int(round((first_onset_sec - 0.08) * fps)))]
    first_onset_idx = int(round(first_onset_sec * fps))
    if not beats_idx and n > first_onset_idx:
        beats_idx = [first_onset_idx]
    elif beats_idx and beats_idx[0] - first_onset_idx > period * 0.62:
        win_lo = max(0, first_onset_idx - 2)
        win_hi = min(n, int(round(first_onset_idx + period * 0.45)) + 1)
        if win_hi > win_lo:
            local_pk = win_lo + int(np.argmax(local_score[win_lo:win_hi]))
            beats_idx.insert(0, local_pk)

    return [round(idx / fps, 4) for idx in beats_idx]


def analyze_audio_file(filepath: Path, beats_per_measure: int = 4) -> AudioAnalysis:
    sr = 22050
    samples = decode_audio_mono(filepath, sr=sr)
    duration = float(samples.size) / sr
    peaks = _compute_waveform_peaks(samples, num_bins=1600)

    if duration < 0.4:
        return AudioAnalysis(
            bpm=100.0,
            beats=[],
            downbeats=[],
            onsets=[],
            peaks=peaks,
            detectedKey="C major",
            detectedKeyFifths=0,
            duration=round(duration, 4),
            firstOnsetSec=0.0,
        )

    nperseg = 1024
    hop = 256
    freqs, times, zxx = signal.stft(samples, fs=sr, nperseg=nperseg, noverlap=nperseg - hop)
    mag = np.abs(zxx)
    fps = sr / float(hop)  # ~86.1328 Hz

    # Log-compressed spectral flux onset strength
    log_mag = np.log1p(12.0 * mag)
    diff = np.maximum(0.0, np.diff(log_mag, axis=1, prepend=log_mag[:, :1]))
    flux = diff.mean(axis=0)
    # Subtract local moving median/mean for crisp transient emphasis
    smooth_len = max(5, int(round(fps * 0.25)) | 1)
    baseline = np.convolve(flux, np.ones(smooth_len) / smooth_len, mode="same")
    onset_env = np.maximum(0.0, flux - baseline * 0.85)
    std = float(np.std(onset_env))
    if std > 1e-6:
        onset_env = onset_env / std

    # Detect true first musical onset (ignoring opening digital silence / low tape hiss)
    frame_energy = np.sqrt(np.mean(mag * mag, axis=0))
    p95_e = float(np.percentile(frame_energy, 95)) if frame_energy.size else 0.0
    first_onset_sec = 0.0
    if p95_e > 1e-6:
        e_thresh = p95_e * 0.085
        active_frames = np.where((frame_energy >= e_thresh) | (onset_env >= 1.15))[0]
        if active_frames.size > 0:
            first_onset_sec = round(max(0.0, float(active_frames[0]) / fps), 4)

    # Autocorrelation BPM estimation (58..185 BPM)
    ac_full = signal.correlate(onset_env, onset_env, mode="full")[len(onset_env) - 1 :]
    min_bpm, max_bpm = 58.0, 185.0
    min_lag = max(4, int(round((60.0 / max_bpm) * fps)))
    max_lag = min(len(ac_full) - 1, int(round((60.0 / min_bpm) * fps)))

    bpm = 100.0
    if max_lag > min_lag + 2:
        lags = np.arange(min_lag, max_lag + 1)
        bpms = 60.0 * fps / lags
        # Gentle prior centered around 108 BPM to avoid half/double-time errors
        prior = np.exp(-0.5 * ((np.log2(bpms / 108.0)) / 0.65) ** 2)
        weighted = ac_full[lags] * prior
        best_pos = int(np.argmax(weighted))
        bpm = round(float(bpms[best_pos]), 1)

    beats = _dp_beat_track(onset_env, fps, bpm, first_onset_sec=first_onset_sec)

    # Refine BPM from median inter-beat interval if enough beats
    if len(beats) >= 4:
        ibis = np.diff(beats)
        med_ibi = float(np.median(ibis))
        if 0.28 <= med_ibi <= 1.2:
            bpm = round(60.0 / med_ibi, 1)

    # Estimate downbeats using low-frequency beat energy + transient strength + proximity to first onset
    low_mask = freqs <= 240.0
    low_energy = mag[low_mask, :].mean(axis=0) if np.any(low_mask) else flux
    low_max = float(np.max(low_energy)) if low_energy.size else 1.0
    low_norm = low_energy / max(1e-6, low_max)
    onset_max = float(np.max(onset_env)) if onset_env.size else 1.0
    onset_norm = onset_env / max(1e-6, onset_max)
    combined_accent = 0.62 * low_norm + 0.38 * onset_norm

    bpm_div = max(1, beats_per_measure)
    best_phase = 0
    best_phase_score = -1.0
    for phase in range(min(bpm_div, max(1, len(beats)))):
        cand_beats = beats[phase::bpm_div]
        idxs = [min(len(combined_accent) - 1, int(round(b * fps))) for b in cand_beats]
        if idxs:
            sc = float(np.mean(combined_accent[idxs]))
            if phase == 0:
                sc *= 1.12
            if sc > best_phase_score:
                best_phase_score = sc
                best_phase = phase
    downbeats = beats[best_phase::bpm_div] if beats else []

    # Onset peaks
    peak_idxs, _ = signal.find_peaks(onset_env, height=1.1, distance=max(2, int(round(fps * 0.08))))
    onsets = [round(float(idx / fps), 4) for idx in peak_idxs[:600]]

    detected_key, detected_fifths = _estimate_key(freqs, mag)

    return AudioAnalysis(
        bpm=bpm,
        beats=beats,
        downbeats=downbeats,
        onsets=onsets,
        peaks=peaks,
        detectedKey=detected_key,
        detectedKeyFifths=detected_fifths,
        duration=round(duration, 4),
        firstOnsetSec=first_onset_sec,
    )


def _yin_pitch_hz(frame: np.ndarray, sr: int, fmin: float = 110.0, fmax: float = 1050.0) -> float | None:
    """Fast YIN-style pitch estimator for monophonic melody transcription."""
    n = len(frame)
    rms = float(np.sqrt(np.mean(frame * frame)))
    if rms < 0.015:
        return None
    min_tau = max(4, int(sr / fmax))
    max_tau = min(n // 2, int(sr / fmin))
    if max_tau <= min_tau + 2:
        return None

    # Compute autocorrelation via FFT for speed
    fft_len = 1 << (n * 2 - 1).bit_length()
    F = np.fft.rfft(frame, n=fft_len)
    acf = np.fft.irfft(F * np.conj(F))[:max_tau]
    sq = frame * frame
    cum_sq = np.cumsum(sq)
    # Difference function d(tau)
    taus = np.arange(1, max_tau)
    e0 = cum_sq[n - taus - 1]
    e1 = cum_sq[n - 1] - cum_sq[taus - 1]
    d = np.zeros(max_tau, dtype=np.float64)
    d[1:] = np.maximum(0.0, e0 + e1 - 2.0 * acf[1:])

    cmndf = np.ones(max_tau, dtype=np.float64)
    running = np.cumsum(d[1:])
    cmndf[1:] = d[1:] * taus / np.maximum(1e-9, running)

    sub = cmndf[min_tau:max_tau]
    # Find first local dip below threshold 0.22
    below = np.where(sub < 0.22)[0]
    if len(below) > 0:
        idx = int(below[0])
        while idx + 1 < len(sub) and sub[idx + 1] < sub[idx]:
            idx += 1
        tau = min_tau + idx
    else:
        arg = int(np.argmin(sub))
        if sub[arg] > 0.35:
            return None
        tau = min_tau + arg

    return float(sr) / float(tau)


def transcribe_audio_melody_to_score(
    filepath: Path,
    filename: str,
    beats_per_measure: int = 4,
) -> tuple[ScoreDocument, AudioAnalysis]:
    """Auto-transcribe a monophonic melody audio track into an editable ScoreDocument synced to the audio."""
    analysis = analyze_audio_file(filepath, beats_per_measure=beats_per_measure)
    sr = 22050
    samples = decode_audio_mono(filepath, sr=sr)
    duration = len(samples) / float(sr)

    bpm = max(45.0, min(200.0, analysis.bpm))
    beat_sec = 60.0 / bpm
    start_sec = analysis.downbeats[0] if analysis.downbeats else (analysis.beats[0] if analysis.beats else 0.0)

    # Sample pitch at eighth-note grid (2 slots per beat)
    slots_per_beat = 2
    slots_per_measure = beats_per_measure * slots_per_beat
    total_measures = max(1, min(64, int(math.ceil(max(0.5, duration - start_sec) / (beats_per_measure * beat_sec)))))

    part_id = "part_melody"
    measures: list[Measure] = []
    win_len = 2048

    for m_idx in range(total_measures):
        m_start = start_sec + m_idx * beats_per_measure * beat_sec
        # Estimate MIDI note (or None for rest) for each eighth-note slot
        slot_midis: list[int | None] = []
        for s_idx in range(slots_per_measure):
            t_center = m_start + (s_idx + 0.5) * (beat_sec / slots_per_beat)
            c_samp = int(t_center * sr)
            i0 = max(0, c_samp - win_len // 2)
            i1 = min(len(samples), i0 + win_len)
            if i1 - i0 < 512:
                slot_midis.append(None)
                continue
            hz = _yin_pitch_hz(samples[i0:i1], sr)
            if hz is None:
                slot_midis.append(None)
            else:
                midi = int(round(69.0 + 12.0 * math.log2(hz / 440.0)))
                slot_midis.append(max(48, min(88, midi)))

        # Run-length merge slots into musical durations (8th, quarter, dotted-quarter, half, whole)
        events: list[ScoreEvent] = []
        i = 0
        while i < len(slot_midis):
            val = slot_midis[i]
            j = i + 1
            while j < len(slot_midis) and slot_midis[j] == val:
                j += 1
            rem_slots = j - i
            while rem_slots > 0:
                if rem_slots >= 8 and i == 0:
                    take, dname, dots = 8, "whole", 0
                elif rem_slots >= 6:
                    take, dname, dots = 6, "half", 1
                elif rem_slots >= 4:
                    take, dname, dots = 4, "half", 0
                elif rem_slots >= 3:
                    take, dname, dots = 3, "quarter", 1
                elif rem_slots >= 2:
                    take, dname, dots = 2, "quarter", 0
                else:
                    take, dname, dots = 1, "eighth", 0
                if val is None:
                    events.append(ScoreEvent(id=_uid("ev"), type="rest", pitches=[], duration=dname, dots=dots))
                else:
                    step, alter = MIDI_SHARP[val % 12]
                    octv = (val // 12) - 1
                    events.append(
                        ScoreEvent(
                            id=_uid("ev"),
                            type="note",
                            pitches=[Pitch(step=step, octave=max(1, min(8, octv)), alter=alter)],
                            duration=dname,
                            dots=dots,
                        )
                    )
                rem_slots -= take
            i = j

        measures.append(
            Measure(
                id=_uid("m"),
                number=m_idx + 1,
                syncStartSec=round(m_start, 4),
                barline="final" if m_idx == total_measures - 1 else "normal",
                staves={f"{part_id}:0": StaffData(events=events)},
            )
        )

    score = ScoreDocument(
        title=filename.rsplit(".", 1)[0],
        subtitle="音频旋律自动识别乐谱",
        composer="",
        defaultTempo=bpm,
        defaultTimeSignature=TimeSignature(beats=beats_per_measure, beatType=4),
        defaultKeySignature=analysis.detectedKeyFifths,
        parts=[Part(id=part_id, name="识别旋律", instrument="piano", clef="treble")],
        measures=measures,
    )
    return score, analysis
