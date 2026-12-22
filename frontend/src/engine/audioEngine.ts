import type { AudioTrack, Pitch, ProjectData } from "../types/project";
import { pitchToHz, pitchToMidi, staffEventBeatsList } from "./musicTheory";
import { buildProjectTimeline, type TimelineMap } from "./timingEngine";

interface ScheduledNote {
  startSec: number;
  durSec: number;
  hz: number;
  gain: number;
  pan: number;
}

interface ScheduledClick {
  timeSec: number;
  accent: boolean;
  isCountIn: boolean;
}

function safeFinite(val: unknown, fallback: number): number {
  const n = typeof val === "number" ? val : Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export interface AudioStartDiagnostics {
  contextState: AudioContextState;
  scheduledScoreNotes: number;
  activeAudioTracks: number;
  failedTracks: string[];
}

class StudioAudioEngine {
  private ctx: AudioContext | null = null;
  private bufferCache = new Map<string, AudioBuffer>();
  private rawBytePromises = new Map<string, Promise<ArrayBuffer | null>>();
  private inflightDecodes = new Map<string, Promise<AudioBuffer | null>>();

  private activeSources: AudioBufferSourceNode[] = [];
  private trackGainNodes = new Map<string, GainNode>();
  private trackPanNodes = new Map<string, StereoPannerNode>();

  private masterLimiter: DynamicsCompressorNode | null = null;
  private masterAnalyser: AnalyserNode | null = null;
  private analyserData: Float32Array<ArrayBuffer> | null = null;
  private scoreMasterGain: GainNode | null = null;
  private metroMasterGain: GainNode | null = null;
  private countInMasterGain: GainNode | null = null;

  private isPlaying = false;
  private playSessionId = 0;
  private ctxStartAt = 0; // AudioContext time corresponding to timeline t = 0
  private currentStartOffset = 0;
  private totalDurationSec = 10;
  private loopEnabled = false;

  private schedulerTimer: number | null = null;
  private scoreNotes: ScheduledNote[] = [];
  private metroClicks: ScheduledClick[] = [];
  private nextNoteIdx = 0;
  private nextClickIdx = 0;
  private onEndedCb: (() => void) | null = null;
  private gestureListenerInstalled = false;

  constructor() {
    this.installGlobalGestureUnlock();
  }

  private installGlobalGestureUnlock(): void {
    if (this.gestureListenerInstalled || typeof window === "undefined") return;
    this.gestureListenerInstalled = true;

    const unlock = () => {
      this.unlockFromUserGesture();
      if (this.ctx && this.ctx.state === "running") {
        window.removeEventListener("pointerdown", unlock, true);
        window.removeEventListener("keydown", unlock, true);
      }
    };
    window.addEventListener("pointerdown", unlock, true);
    window.addEventListener("keydown", unlock, true);
  }

  private createFreshContext(): AudioContext {
    const AC =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AC();

    const masterLimiter = ctx.createDynamicsCompressor();
    masterLimiter.threshold.setValueAtTime(-3, ctx.currentTime);
    masterLimiter.knee.setValueAtTime(12, ctx.currentTime);
    masterLimiter.ratio.setValueAtTime(8, ctx.currentTime);
    masterLimiter.attack.setValueAtTime(0.003, ctx.currentTime);
    masterLimiter.release.setValueAtTime(0.15, ctx.currentTime);

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.5;
    masterLimiter.connect(analyser);
    analyser.connect(ctx.destination);

    this.masterLimiter = masterLimiter;
    this.masterAnalyser = analyser;
    this.analyserData = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));

    this.scoreMasterGain = ctx.createGain();
    this.scoreMasterGain.connect(masterLimiter);

    this.metroMasterGain = ctx.createGain();
    this.metroMasterGain.connect(masterLimiter);

    this.countInMasterGain = ctx.createGain();
    this.countInMasterGain.connect(masterLimiter);

    this.ctx = ctx;
    return ctx;
  }

  /**
   * Synchronously create / resume AudioContext inside a direct user click or keydown handler
   * BEFORE any async `await` boundary so browser autoplay policies never block audio output!
   */
  unlockFromUserGesture(): AudioContext {
    let ctx = this.ctx;
    if (!ctx || ctx.state === "closed") {
      ctx = this.createFreshContext();
    }
    if (ctx.state !== "running") {
      try {
        void ctx.resume();
        // Play a 1-sample silent buffer to wake OS WASAPI / CoreAudio output stream immediately
        const silentBuf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = silentBuf;
        src.connect(ctx.destination);
        src.start(0);
      } catch {
        // ignore
      }
    }
    return ctx;
  }

  /**
   * Ensure AudioContext is genuinely in "running" state; recreates context if stuck after OS device switch.
   */
  private async ensureRunningContext(): Promise<AudioContext> {
    let ctx = this.unlockFromUserGesture();
    if (ctx.state === "running") return ctx;

    const resumeWithTimeout = async (target: AudioContext, ms: number): Promise<boolean> => {
      try {
        await Promise.race([
          target.resume(),
          new Promise<void>((resolve) => window.setTimeout(resolve, ms)),
        ]);
      } catch {
        // ignore
      }
      return target.state === "running";
    };

    const ok = await resumeWithTimeout(ctx, 900);
    if (ok) return ctx;

    // Stale/interrupted AudioContext (e.g. headphones unplugged or created before gesture): recreate fresh!
    try {
      await ctx.close();
    } catch {
      // ignore
    }
    ctx = this.createFreshContext();
    await resumeWithTimeout(ctx, 900);
    return ctx;
  }

  /**
   * Prefetch raw audio file bytes in the background WITHOUT touching `new AudioContext()`
   * prior to a user gesture.
   */
  prefetchTrackBytes(track: AudioTrack): Promise<ArrayBuffer | null> {
    if (this.bufferCache.has(track.url)) {
      return Promise.resolve(null);
    }
    const existing = this.rawBytePromises.get(track.url);
    if (existing) return existing;

    const p = (async () => {
      try {
        const res = await fetch(track.url);
        if (!res.ok) return null;
        return await res.arrayBuffer();
      } catch {
        return null;
      } finally {
        // Once decoded into bufferCache later, raw bytes can be released
        if (this.bufferCache.has(track.url)) {
          this.rawBytePromises.delete(track.url);
        }
      }
    })();

    this.rawBytePromises.set(track.url, p);
    return p;
  }

  prefetchAllTrackBytes(tracks: AudioTrack[]): void {
    for (const t of tracks) {
      void this.prefetchTrackBytes(t);
    }
  }

  /**
   * Decode an AudioTrack into an AudioBuffer, properly awaiting any in-flight decode
   * AND automatically falling back to Backend FFmpeg `?format=wav` when stock Chromium/Electron
   * lacks proprietary codecs (e.g. `.m4a`, `.aac`, `.wma`, 24-bit extensible `.wav`).
   */
  async preloadTrack(track: AudioTrack, existingCtx?: AudioContext): Promise<AudioBuffer | null> {
    const cached = this.bufferCache.get(track.url);
    if (cached) return cached;

    const inflight = this.inflightDecodes.get(track.url);
    if (inflight) return await inflight;

    const decodePromise = (async (): Promise<AudioBuffer | null> => {
      const ctx = existingCtx ?? (await this.ensureRunningContext());

      // 1. Try native browser/Electron decodeAudioData first
      try {
        let raw = await this.prefetchTrackBytes(track);
        if (!raw) {
          const res = await fetch(track.url);
          if (res.ok) raw = await res.arrayBuffer();
        }
        if (raw && raw.byteLength > 0) {
          // Slice copy so raw ArrayBuffer is not detached if fallback retry is needed
          const decoded = await ctx.decodeAudioData(raw.slice(0));
          this.bufferCache.set(track.url, decoded);
          this.rawBytePromises.delete(track.url);
          return decoded;
        }
      } catch (nativeErr) {
        console.warn(`[AudioEngine] Native decodeAudioData failed for ${track.name}, retrying via FFmpeg WAV:`, nativeErr);
      }

      // 2. Fallback: request universal 16-bit 44.1kHz stereo PCM WAV transcoded by bundled FFmpeg
      try {
        const sep = track.url.includes("?") ? "&" : "?";
        const wavRes = await fetch(`${track.url}${sep}format=wav`);
        if (!wavRes.ok) return null;
        const wavArr = await wavRes.arrayBuffer();
        if (wavArr.byteLength === 0) return null;
        const decodedWav = await ctx.decodeAudioData(wavArr);
        this.bufferCache.set(track.url, decodedWav);
        this.rawBytePromises.delete(track.url);
        return decodedWav;
      } catch (wavErr) {
        console.error(`[AudioEngine] FFmpeg WAV fallback decode also failed for ${track.name}:`, wavErr);
        return null;
      }
    })();

    this.inflightDecodes.set(track.url, decodePromise);
    try {
      return await decodePromise;
    } finally {
      this.inflightDecodes.delete(track.url);
    }
  }

  async preloadAllTracks(
    tracks: AudioTrack[],
    existingCtx?: AudioContext
  ): Promise<{ loadedCount: number; failedNames: string[] }> {
    let loadedCount = 0;
    const failedNames: string[] = [];
    await Promise.all(
      tracks.map(async (t) => {
        const buf = await this.preloadTrack(t, existingCtx);
        if (buf) loadedCount++;
        else failedNames.push(t.name);
      })
    );
    return { loadedCount, failedNames };
  }

  auditionPitch(pitch: Pitch, durationSec = 0.42): void {
    const ctx = this.unlockFromUserGesture();
    const now = ctx.currentTime + 0.006;
    const dest = this.masterLimiter ?? ctx.destination;
    this.triggerPianoVoice(ctx, pitchToHz(pitch), now, durationSec, 0.30, 0, dest);
  }

  private triggerPianoVoice(
    ctx: AudioContext,
    rawHz: number,
    rawWhen: number,
    rawDurSec: number,
    rawGainVal: number,
    rawPanVal: number,
    dest: AudioNode
  ): void {
    const hz = Math.max(24, Math.min(8000, safeFinite(rawHz, 440)));
    const gainVal = Math.max(0, Math.min(1.5, safeFinite(rawGainVal, 0.22)));
    if (gainVal <= 0.001) return;

    const when = Math.max(ctx.currentTime, safeFinite(rawWhen, ctx.currentTime));
    const durSec = Math.max(0.045, Math.min(12, safeFinite(rawDurSec, 0.35)));
    const panVal = Math.max(-1, Math.min(1, safeFinite(rawPanVal, 0)));

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const osc3 = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();
    const panner = ctx.createStereoPanner();

    osc1.type = "triangle";
    osc1.frequency.setValueAtTime(hz, when);
    osc2.type = "sine";
    osc2.frequency.setValueAtTime(hz * 2, when);
    osc3.type = "sine";
    osc3.frequency.setValueAtTime(hz * 3, when);

    const osc2Gain = ctx.createGain();
    osc2Gain.gain.setValueAtTime(0.32, when);
    const osc3Gain = ctx.createGain();
    osc3Gain.gain.setValueAtTime(0.11, when);

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(Math.min(5400, hz * 5.8), when);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(420, hz * 1.8),
      when + Math.max(0.16, durSec)
    );

    const peakEnd = when + 0.008;
    const sustainEnd = when + Math.max(0.06, durSec * 0.72);
    const releaseEnd = Math.max(sustainEnd + 0.05, when + durSec + 0.12);

    env.gain.setValueAtTime(0.0001, when);
    env.gain.linearRampToValueAtTime(gainVal, peakEnd);
    env.gain.exponentialRampToValueAtTime(Math.max(0.001, gainVal * 0.52), sustainEnd);
    env.gain.exponentialRampToValueAtTime(0.0001, releaseEnd);

    panner.pan.setValueAtTime(panVal, when);

    osc1.connect(filter);
    osc2.connect(osc2Gain);
    osc2Gain.connect(filter);
    osc3.connect(osc3Gain);
    osc3Gain.connect(filter);
    filter.connect(env);
    env.connect(panner);
    panner.connect(dest);

    osc1.start(when);
    osc2.start(when);
    osc3.start(when);
    const stopAt = releaseEnd + 0.03;
    osc1.stop(stopAt);
    osc2.stop(stopAt);
    osc3.stop(stopAt);
  }

  private triggerClick(ctx: AudioContext, rawWhen: number, accent: boolean, dest: AudioNode): void {
    const when = Math.max(ctx.currentTime, safeFinite(rawWhen, ctx.currentTime));
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = "triangle";
    const startFreq = accent ? 1620 : 1080;
    const endFreq = accent ? 980 : 680;
    osc.frequency.setValueAtTime(startFreq, when);
    osc.frequency.exponentialRampToValueAtTime(endFreq, when + 0.038);

    env.gain.setValueAtTime(0.0001, when);
    env.gain.linearRampToValueAtTime(accent ? 0.58 : 0.36, when + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, when + 0.055);

    osc.connect(env);
    env.connect(dest);
    osc.start(when);
    osc.stop(when + 0.065);
  }

  private buildScheduleLists(project: ProjectData, timeline: TimelineMap): void {
    const notes: ScheduledNote[] = [];
    const clicks: ScheduledClick[] = [];

    for (const part of project.score.parts) {
      if (part.muted) continue;
      const partVol = Math.max(0, Math.min(2, safeFinite(part.volume, 0.85)));
      if (partVol <= 0.001) continue;

      const staves = part.clef === "grand" ? 2 : 1;
      for (let si = 0; si < staves; si++) {
        const pan = staves === 2 ? (si === 0 ? 0.15 : -0.15) : 0;
        const openTies = new Map<number, { note: ScheduledNote; expectedNextSec: number }>();

        for (const mt of timeline.measureTimings) {
          const measure = project.score.measures[mt.measureIndex];
          if (!measure) continue;
          // Fallback to first available staff in measure if partId was renamed/imported differently
          const staffData =
            measure.staves[`${part.id}:${si}`] ??
            (si === 0 ? Object.values(measure.staves)[0] : undefined);
          if (!staffData || staffData.events.length === 0) continue;

          const ebList = staffEventBeatsList(staffData.events, mt.timeSignature);
          let qCursor = 0;

          for (let eIdx = 0; eIdx < staffData.events.length; eIdx++) {
            const ev = staffData.events[eIdx];
            const eb = ebList[eIdx] ?? 1;
            const evStart =
              mt.startSec + (qCursor / Math.max(0.1, mt.totalQuarterBeats)) * mt.durationSec;
            const evDur = (eb / Math.max(0.1, mt.totalQuarterBeats)) * mt.durationSec;
            qCursor += eb;

            if (ev.graceNotes && ev.graceNotes.length > 0 && ev.type === "note") {
              const gStep = Math.min(0.085, (evDur * 0.22) / ev.graceNotes.length);
              ev.graceNotes.forEach((gp, gIdx) => {
                const gStart = Math.max(0, evStart - (ev.graceNotes!.length - gIdx) * gStep);
                notes.push({
                  startSec: gStart,
                  durSec: Math.max(0.045, gStep * 0.9),
                  hz: pitchToHz(gp),
                  gain: 0.16 * partVol,
                  pan,
                });
              });
            }

            if (ev.type === "note" && ev.pitches.length > 0) {
              const perGain = (0.28 * partVol) / Math.sqrt(Math.max(1, ev.pitches.length));
              for (const p of ev.pitches) {
                const midi = pitchToMidi(p);
                const existingTie = openTies.get(midi);
                if (existingTie && Math.abs(evStart - existingTie.expectedNextSec) < 0.045) {
                  existingTie.note.durSec += evDur * 0.98;
                  if (p.tiedToNext) {
                    existingTie.expectedNextSec = evStart + evDur;
                  } else {
                    openTies.delete(midi);
                  }
                } else {
                  const sched: ScheduledNote = {
                    startSec: evStart,
                    durSec: Math.max(0.055, evDur * (p.tiedToNext ? 1.0 : 0.94)),
                    hz: pitchToHz(p),
                    gain: perGain,
                    pan,
                  };
                  notes.push(sched);
                  if (p.tiedToNext) {
                    openTies.set(midi, { note: sched, expectedNextSec: evStart + evDur });
                  } else {
                    openTies.delete(midi);
                  }
                }
              }
            } else {
              openTies.clear();
            }
          }
        }
      }
    }
    notes.sort((a, b) => a.startSec - b.startSec);

    // Count-in clicks (always audible on countInMasterGain when countInMeasures > 0)
    if (timeline.countInSec > 0.01 && timeline.countInMeasures > 0) {
      const mDur = timeline.countInSec / timeline.countInMeasures;
      const bpmBeats = Math.max(1, timeline.countInBeatsPerMeasure);
      for (let cm = 0; cm < timeline.countInMeasures; cm++) {
        for (let b = 0; b < bpmBeats; b++) {
          clicks.push({
            timeSec: cm * mDur + (b / bpmBeats) * mDur,
            accent: b === 0,
            isCountIn: true,
          });
        }
      }
    }

    // Metronome measure clicks
    if (project.metronomeEnabled) {
      for (const mt of timeline.measureTimings) {
        const beatUnitQ = 4 / Math.max(1, mt.timeSignature.beatType);
        const beats = Math.max(1, Math.round(mt.totalQuarterBeats / beatUnitQ));
        for (let b = 0; b < beats; b++) {
          clicks.push({
            timeSec:
              mt.startSec +
              ((b * beatUnitQ) / Math.max(0.1, mt.totalQuarterBeats)) * mt.durationSec,
            accent: b === 0,
            isCountIn: false,
          });
        }
      }
    }
    clicks.sort((a, b) => a.timeSec - b.timeSec);

    this.scoreNotes = notes;
    this.metroClicks = clicks;
  }

  async start(
    project: ProjectData,
    fromSec: number,
    loop: boolean,
    onEnded: () => void
  ): Promise<AudioStartDiagnostics | null> {
    this.stop();
    const sessionId = ++this.playSessionId;

    const ctx = await this.ensureRunningContext();
    if (sessionId !== this.playSessionId) return null;

    const anySolo = project.audioTracks.some((t) => t.solo);
    const audibleTracks = project.audioTracks.filter(
      (t) => !t.muted && (!anySolo || t.solo) && safeFinite(t.volume, 1) > 0.001
    );
    const { failedNames } = await this.preloadAllTracks(audibleTracks, ctx);
    if (sessionId !== this.playSessionId) return null;

    // Re-check context state right after async track decode in case browser suspended during long fetch
    if (ctx.state !== "running") {
      try {
        await ctx.resume();
      } catch {
        // ignore
      }
    }
    if (sessionId !== this.playSessionId) return null;

    const timeline = buildProjectTimeline(project);
    this.totalDurationSec = Math.max(0.5, safeFinite(timeline.totalDurationSec, 10));
    this.loopEnabled = loop;
    this.onEndedCb = onEnded;

    this.buildScheduleLists(project, timeline);

    const safeStart = Math.max(0, Math.min(this.totalDurationSec - 0.02, safeFinite(fromSec, 0)));
    this.currentStartOffset = safeStart;
    this.ctxStartAt = ctx.currentTime - safeStart;
    this.isPlaying = true;

    this.nextNoteIdx = this.scoreNotes.findIndex((n) => n.startSec >= safeStart - 0.02);
    if (this.nextNoteIdx < 0) this.nextNoteIdx = this.scoreNotes.length;
    this.nextClickIdx = this.metroClicks.findIndex((c) => c.timeSec >= safeStart - 0.02);
    if (this.nextClickIdx < 0) this.nextClickIdx = this.metroClicks.length;

    const synthVol = project.scoreSynthMuted
      ? 0
      : Math.max(0, Math.min(2, safeFinite(project.scoreSynthVolume, 0.8)));
    const metroVol = Math.max(0, Math.min(2, safeFinite(project.metronomeVolume, 0.6)));
    const countInVol = Math.max(0.45, metroVol);

    if (this.scoreMasterGain) {
      this.scoreMasterGain.gain.cancelScheduledValues(ctx.currentTime);
      this.scoreMasterGain.gain.setValueAtTime(synthVol, ctx.currentTime);
    }
    if (this.metroMasterGain) {
      this.metroMasterGain.gain.cancelScheduledValues(ctx.currentTime);
      this.metroMasterGain.gain.setValueAtTime(metroVol, ctx.currentTime);
    }
    if (this.countInMasterGain) {
      this.countInMasterGain.gain.cancelScheduledValues(ctx.currentTime);
      this.countInMasterGain.gain.setValueAtTime(countInVol, ctx.currentTime);
    }

    // Start uploaded audio tracks with exact countIn + offset + trim!
    let startedTracks = 0;
    for (const track of project.audioTracks) {
      const buf = this.bufferCache.get(track.url);
      if (!buf) continue;
      const src = ctx.createBufferSource();
      src.buffer = buf;

      const gainNode = ctx.createGain();
      const trVol = Math.max(0, Math.min(2.5, safeFinite(track.volume, 1)));
      const effectiveVol = track.muted || (anySolo && !track.solo) ? 0 : trVol;
      gainNode.gain.setValueAtTime(effectiveVol, ctx.currentTime);

      const panNode = ctx.createStereoPanner();
      panNode.pan.setValueAtTime(Math.max(-1, Math.min(1, safeFinite(track.pan, 0))), ctx.currentTime);

      src.connect(gainNode);
      gainNode.connect(panNode);
      panNode.connect(this.masterLimiter ?? ctx.destination);

      this.trackGainNodes.set(track.id, gainNode);
      this.trackPanNodes.set(track.id, panNode);

      const clipTimelineStart = timeline.countInSec + safeFinite(track.offsetSec, 0);
      const trimStart = Math.max(0, safeFinite(track.trimStartSec, 0));
      const rawTrimEnd = safeFinite(track.trimEndSec, buf.duration);
      const trimEnd = rawTrimEnd > trimStart ? Math.min(buf.duration, rawTrimEnd) : buf.duration;
      const clipLen = Math.max(0, trimEnd - trimStart);
      const clipTimelineEnd = clipTimelineStart + clipLen;

      if (safeStart < clipTimelineEnd && clipLen > 0.01) {
        if (safeStart <= clipTimelineStart) {
          const delay = clipTimelineStart - safeStart;
          src.start(ctx.currentTime + delay, trimStart, clipLen);
        } else {
          const skip = safeStart - clipTimelineStart;
          const rem = Math.max(0, clipLen - skip);
          if (rem > 0.01) {
            src.start(ctx.currentTime, trimStart + skip, rem);
          }
        }
        this.activeSources.push(src);
        if (effectiveVol > 0.001) startedTracks++;
      }
    }

    const tick = () => {
      if (!this.isPlaying || !this.ctx || sessionId !== this.playSessionId) return;
      const nowTimeline = this.ctx.currentTime - this.ctxStartAt;

      if (nowTimeline >= this.totalDurationSec) {
        if (this.loopEnabled) {
          void this.start(project, 0, true, onEnded);
        } else {
          this.stop();
          this.onEndedCb?.();
        }
        return;
      }

      const horizon = nowTimeline + 0.18;

      while (this.nextNoteIdx < this.scoreNotes.length) {
        const n = this.scoreNotes[this.nextNoteIdx];
        if (n.startSec > horizon) break;
        const when = Math.max(this.ctx.currentTime, this.ctxStartAt + n.startSec);
        if (this.scoreMasterGain) {
          this.triggerPianoVoice(
            this.ctx,
            n.hz,
            when,
            n.durSec,
            n.gain,
            n.pan,
            this.scoreMasterGain
          );
        }
        this.nextNoteIdx++;
      }

      while (this.nextClickIdx < this.metroClicks.length) {
        const c = this.metroClicks[this.nextClickIdx];
        if (c.timeSec > horizon) break;
        const when = Math.max(this.ctx.currentTime, this.ctxStartAt + c.timeSec);
        const targetGain = c.isCountIn ? this.countInMasterGain : this.metroMasterGain;
        if (targetGain) {
          this.triggerClick(this.ctx, when, c.accent, targetGain);
        }
        this.nextClickIdx++;
      }
    };

    tick();
    this.schedulerTimer = window.setInterval(tick, 40);

    return {
      contextState: ctx.state,
      scheduledScoreNotes: this.scoreNotes.length,
      activeAudioTracks: startedTracks,
      failedTracks: failedNames,
    };
  }

  updateLiveMix(project: ProjectData): void {
    if (!this.ctx || !this.isPlaying) return;
    const now = this.ctx.currentTime;
    if (this.scoreMasterGain) {
      const synthVol = project.scoreSynthMuted
        ? 0
        : Math.max(0, Math.min(2, safeFinite(project.scoreSynthVolume, 0.8)));
      this.scoreMasterGain.gain.cancelScheduledValues(now);
      this.scoreMasterGain.gain.setTargetAtTime(synthVol, now, 0.02);
    }
    if (this.metroMasterGain) {
      const metroVol = Math.max(0, Math.min(2, safeFinite(project.metronomeVolume, 0.6)));
      this.metroMasterGain.gain.cancelScheduledValues(now);
      this.metroMasterGain.gain.setTargetAtTime(metroVol, now, 0.02);
    }
    if (this.countInMasterGain) {
      const countInVol = Math.max(0.45, Math.min(2, safeFinite(project.metronomeVolume, 0.6)));
      this.countInMasterGain.gain.cancelScheduledValues(now);
      this.countInMasterGain.gain.setTargetAtTime(countInVol, now, 0.02);
    }
    const anySolo = project.audioTracks.some((t) => t.solo);
    for (const track of project.audioTracks) {
      const gn = this.trackGainNodes.get(track.id);
      const pn = this.trackPanNodes.get(track.id);
      if (gn) {
        const vol =
          track.muted || (anySolo && !track.solo)
            ? 0
            : Math.max(0, Math.min(2.5, safeFinite(track.volume, 1)));
        gn.gain.cancelScheduledValues(now);
        gn.gain.setTargetAtTime(vol, now, 0.02);
      }
      if (pn) {
        pn.pan.setTargetAtTime(Math.max(-1, Math.min(1, safeFinite(track.pan, 0))), now, 0.02);
      }
    }
  }

  getContextState(): AudioContextState | "uninitialized" {
    return this.ctx ? this.ctx.state : "uninitialized";
  }

  /**
   * Real-time peak audio amplitude [0..1] flowing into AudioContext.destination.
   */
  getOutputLevel(): number {
    if (!this.ctx || this.ctx.state !== "running" || !this.masterAnalyser || !this.analyserData) {
      return 0;
    }
    this.masterAnalyser.getFloatTimeDomainData(this.analyserData);
    let peak = 0;
    for (let i = 0; i < this.analyserData.length; i++) {
      const a = Math.abs(this.analyserData[i]);
      if (a > peak) peak = a;
    }
    return Math.min(1, peak * 2.2);
  }

  getCurrentTimeSec(): number {
    if (!this.isPlaying || !this.ctx) return this.currentStartOffset;
    const rawElapsed = this.ctx.currentTime - this.ctxStartAt;
    const ctxWithLat = this.ctx as AudioContext & { baseLatency?: number; outputLatency?: number };
    const hwLat = Math.max(
      0,
      Math.min(0.06, safeFinite(ctxWithLat.baseLatency, 0) + safeFinite(ctxWithLat.outputLatency, 0))
    );
    const adjusted =
      rawElapsed >= this.currentStartOffset + hwLat
        ? rawElapsed - hwLat
        : this.currentStartOffset;
    return Math.max(0, Math.min(this.totalDurationSec, adjusted));
  }

  stop(): void {
    this.playSessionId++;
    this.isPlaying = false;
    if (this.schedulerTimer !== null) {
      window.clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    for (const src of this.activeSources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // ignore
      }
    }
    this.activeSources = [];
    this.trackGainNodes.clear();
    this.trackPanNodes.clear();
  }
}

export const audioEngine = new StudioAudioEngine();
