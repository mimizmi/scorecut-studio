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
}

class StudioAudioEngine {
  private ctx: AudioContext | null = null;
  private bufferCache = new Map<string, AudioBuffer>();
  private loadingUrls = new Set<string>();

  private activeSources: AudioBufferSourceNode[] = [];
  private trackGainNodes = new Map<string, GainNode>();
  private trackPanNodes = new Map<string, StereoPannerNode>();

  private scoreMasterGain: GainNode | null = null;
  private metroMasterGain: GainNode | null = null;

  private isPlaying = false;
  private ctxStartAt = 0; // AudioContext time corresponding to timeline t = 0
  private currentStartOffset = 0;
  private totalDurationSec = 10;
  private loopEnabled = false;

  private schedulerTimer: number | null = null;
  private scheduledUntilSec = 0;
  private scoreNotes: ScheduledNote[] = [];
  private metroClicks: ScheduledClick[] = [];
  private nextNoteIdx = 0;
  private nextClickIdx = 0;
  private onEndedCb: (() => void) | null = null;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AC();
      this.scoreMasterGain = this.ctx.createGain();
      this.scoreMasterGain.connect(this.ctx.destination);
      this.metroMasterGain = this.ctx.createGain();
      this.metroMasterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  async preloadTrack(track: AudioTrack): Promise<void> {
    if (this.bufferCache.has(track.url) || this.loadingUrls.has(track.url)) return;
    this.loadingUrls.add(track.url);
    try {
      const ctx = this.ensureContext();
      const res = await fetch(track.url);
      if (!res.ok) return;
      const arr = await res.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arr);
      this.bufferCache.set(track.url, decoded);
    } catch {
      // Ignore decode failure silently; user still sees track
    } finally {
      this.loadingUrls.delete(track.url);
    }
  }

  async preloadAllTracks(tracks: AudioTrack[]): Promise<void> {
    await Promise.all(tracks.map((t) => this.preloadTrack(t)));
  }

  auditionPitch(pitch: Pitch, durationSec = 0.42): void {
    const ctx = this.ensureContext();
    const now = ctx.currentTime + 0.005;
    this.triggerPianoVoice(ctx, pitchToHz(pitch), now, durationSec, 0.24, 0, ctx.destination);
  }

  private triggerPianoVoice(
    ctx: AudioContext,
    hz: number,
    when: number,
    durSec: number,
    gainVal: number,
    panVal: number,
    dest: AudioNode
  ): void {
    if (gainVal <= 0.001) return;
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();
    const panner = ctx.createStereoPanner();

    osc1.type = "triangle";
    osc1.frequency.setValueAtTime(hz, when);
    osc2.type = "sine";
    osc2.frequency.setValueAtTime(hz * 2, when);

    const osc2Gain = ctx.createGain();
    osc2Gain.gain.setValueAtTime(0.28, when);

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(Math.min(4800, hz * 5.2), when);
    filter.frequency.exponentialRampToValueAtTime(Math.max(400, hz * 1.6), when + Math.max(0.15, durSec));

    env.gain.setValueAtTime(0.0001, when);
    env.gain.linearRampToValueAtTime(gainVal, when + 0.01);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0008, gainVal * 0.48), when + Math.max(0.08, durSec * 0.72));
    env.gain.exponentialRampToValueAtTime(0.0001, when + durSec + 0.12);

    panner.pan.setValueAtTime(Math.max(-1, Math.min(1, panVal)), when);

    osc1.connect(filter);
    osc2.connect(osc2Gain);
    osc2Gain.connect(filter);
    filter.connect(env);
    env.connect(panner);
    panner.connect(dest);

    osc1.start(when);
    osc2.start(when);
    const stopAt = when + durSec + 0.16;
    osc1.stop(stopAt);
    osc2.stop(stopAt);
  }

  private triggerClick(ctx: AudioContext, when: number, accent: boolean, dest: AudioNode): void {
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(accent ? 1480 : 980, when);
    env.gain.setValueAtTime(0.0001, when);
    env.gain.linearRampToValueAtTime(accent ? 0.42 : 0.25, when + 0.003);
    env.gain.exponentialRampToValueAtTime(0.0001, when + 0.045);
    osc.connect(env);
    env.connect(dest);
    osc.start(when);
    osc.stop(when + 0.055);
  }

  private buildScheduleLists(project: ProjectData, timeline: TimelineMap): void {
    const notes: ScheduledNote[] = [];
    const clicks: ScheduledClick[] = [];

    for (const part of project.score.parts) {
      if (part.muted) continue;
      const staves = part.clef === "grand" ? 2 : 1;
      for (let si = 0; si < staves; si++) {
        const pan = staves === 2 ? (si === 0 ? 0.15 : -0.15) : 0;
        // Track active tied pitches across consecutive events & measure boundaries so ties sustain smoothly without re-striking!
        const openTies = new Map<number, { note: ScheduledNote; expectedNextSec: number }>();

        for (const mt of timeline.measureTimings) {
          const measure = project.score.measures[mt.measureIndex];
          if (!measure) continue;
          const staffData = measure.staves[`${part.id}:${si}`];
          if (!staffData || staffData.events.length === 0) continue;

          const ebList = staffEventBeatsList(staffData.events, mt.timeSignature);
          let qCursor = 0;

          for (let eIdx = 0; eIdx < staffData.events.length; eIdx++) {
            const ev = staffData.events[eIdx];
            const eb = ebList[eIdx] ?? 1;
            const evStart = mt.startSec + (qCursor / Math.max(0.1, mt.totalQuarterBeats)) * mt.durationSec;
            const evDur = (eb / Math.max(0.1, mt.totalQuarterBeats)) * mt.durationSec;
            qCursor += eb;

            // Play crisp grace notes right before main note
            if (ev.graceNotes && ev.graceNotes.length > 0 && ev.type === "note") {
              const gStep = Math.min(0.085, (evDur * 0.22) / ev.graceNotes.length);
              ev.graceNotes.forEach((gp, gIdx) => {
                const gStart = Math.max(0, evStart - (ev.graceNotes!.length - gIdx) * gStep);
                notes.push({
                  startSec: gStart,
                  durSec: Math.max(0.04, gStep * 0.9),
                  hz: pitchToHz(gp),
                  gain: 0.11 * part.volume,
                  pan,
                });
              });
            }

            if (ev.type === "note" && ev.pitches.length > 0) {
              const perGain = (0.18 * part.volume) / Math.sqrt(Math.max(1, ev.pitches.length));
              for (const p of ev.pitches) {
                const midi = pitchToMidi(p);
                const existingTie = openTies.get(midi);
                if (existingTie && Math.abs(evStart - existingTie.expectedNextSec) < 0.045) {
                  // Sustain tied note instead of re-striking!
                  existingTie.note.durSec += evDur * 0.98;
                  if (p.tiedToNext) {
                    existingTie.expectedNextSec = evStart + evDur;
                  } else {
                    openTies.delete(midi);
                  }
                } else {
                  const sched: ScheduledNote = {
                    startSec: evStart,
                    durSec: Math.max(0.05, evDur * (p.tiedToNext ? 1.0 : 0.94)),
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

    // Count-in clicks
    if (timeline.countInSec > 0.01 && timeline.countInMeasures > 0) {
      const mDur = timeline.countInSec / timeline.countInMeasures;
      const bpmBeats = Math.max(1, timeline.countInBeatsPerMeasure);
      for (let cm = 0; cm < timeline.countInMeasures; cm++) {
        for (let b = 0; b < bpmBeats; b++) {
          clicks.push({
            timeSec: cm * mDur + (b / bpmBeats) * mDur,
            accent: b === 0,
          });
        }
      }
    }

    // Metronome measure clicks (matches actual effective beats in pickup / compound / full measures)
    if (project.metronomeEnabled) {
      for (const mt of timeline.measureTimings) {
        const beatUnitQ = 4 / Math.max(1, mt.timeSignature.beatType);
        const beats = Math.max(1, Math.round(mt.totalQuarterBeats / beatUnitQ));
        for (let b = 0; b < beats; b++) {
          clicks.push({
            timeSec: mt.startSec + ((b * beatUnitQ) / Math.max(0.1, mt.totalQuarterBeats)) * mt.durationSec,
            accent: b === 0,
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
  ): Promise<void> {
    this.stop();
    const ctx = this.ensureContext();
    await this.preloadAllTracks(project.audioTracks);

    const timeline = buildProjectTimeline(project);
    this.totalDurationSec = timeline.totalDurationSec;
    this.loopEnabled = loop;
    this.onEndedCb = onEnded;

    this.buildScheduleLists(project, timeline);

    const safeStart = Math.max(0, Math.min(this.totalDurationSec - 0.02, fromSec));
    this.currentStartOffset = safeStart;
    this.ctxStartAt = ctx.currentTime - safeStart;
    this.scheduledUntilSec = safeStart;
    this.isPlaying = true;

    // Position event cursors at safeStart
    this.nextNoteIdx = this.scoreNotes.findIndex((n) => n.startSec >= safeStart - 0.02);
    if (this.nextNoteIdx < 0) this.nextNoteIdx = this.scoreNotes.length;
    this.nextClickIdx = this.metroClicks.findIndex((c) => c.timeSec >= safeStart - 0.02);
    if (this.nextClickIdx < 0) this.nextClickIdx = this.metroClicks.length;

    // Master gains
    if (this.scoreMasterGain) {
      this.scoreMasterGain.gain.setValueAtTime(
        project.scoreSynthMuted ? 0 : project.scoreSynthVolume,
        ctx.currentTime
      );
    }
    if (this.metroMasterGain) {
      this.metroMasterGain.gain.setValueAtTime(project.metronomeVolume, ctx.currentTime);
    }

    // Start uploaded audio tracks with exact countIn + offset + trim!
    const anySolo = project.audioTracks.some((t) => t.solo);
    for (const track of project.audioTracks) {
      const buf = this.bufferCache.get(track.url);
      if (!buf) continue;
      const src = ctx.createBufferSource();
      src.buffer = buf;

      const gainNode = ctx.createGain();
      const effectiveVol = track.muted || (anySolo && !track.solo) ? 0 : track.volume;
      gainNode.gain.setValueAtTime(effectiveVol, ctx.currentTime);

      const panNode = ctx.createStereoPanner();
      panNode.pan.setValueAtTime(Math.max(-1, Math.min(1, track.pan)), ctx.currentTime);

      src.connect(gainNode);
      gainNode.connect(panNode);
      panNode.connect(ctx.destination);

      this.trackGainNodes.set(track.id, gainNode);
      this.trackPanNodes.set(track.id, panNode);

      const clipTimelineStart = timeline.countInSec + track.offsetSec;
      const trimStart = Math.max(0, track.trimStartSec);
      const trimEnd = track.trimEndSec > trimStart ? Math.min(buf.duration, track.trimEndSec) : buf.duration;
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
      }
    }

    // Lookahead scheduler loop
    const tick = () => {
      if (!this.isPlaying || !this.ctx) return;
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
      this.scheduledUntilSec = horizon;

      while (this.nextNoteIdx < this.scoreNotes.length) {
        const n = this.scoreNotes[this.nextNoteIdx];
        if (n.startSec > horizon) break;
        const when = Math.max(this.ctx.currentTime, this.ctxStartAt + n.startSec);
        if (this.scoreMasterGain) {
          this.triggerPianoVoice(this.ctx, n.hz, when, n.durSec, n.gain, n.pan, this.scoreMasterGain);
        }
        this.nextNoteIdx++;
      }

      while (this.nextClickIdx < this.metroClicks.length) {
        const c = this.metroClicks[this.nextClickIdx];
        if (c.timeSec > horizon) break;
        const when = Math.max(this.ctx.currentTime, this.ctxStartAt + c.timeSec);
        if (this.metroMasterGain) {
          this.triggerClick(this.ctx, when, c.accent, this.metroMasterGain);
        }
        this.nextClickIdx++;
      }
    };

    tick();
    this.schedulerTimer = window.setInterval(tick, 45);
  }

  updateLiveMix(project: ProjectData): void {
    if (!this.ctx || !this.isPlaying) return;
    const now = this.ctx.currentTime;
    if (this.scoreMasterGain) {
      this.scoreMasterGain.gain.setTargetAtTime(
        project.scoreSynthMuted ? 0 : project.scoreSynthVolume,
        now,
        0.02
      );
    }
    if (this.metroMasterGain) {
      this.metroMasterGain.gain.setTargetAtTime(project.metronomeVolume, now, 0.02);
    }
    const anySolo = project.audioTracks.some((t) => t.solo);
    for (const track of project.audioTracks) {
      const gn = this.trackGainNodes.get(track.id);
      const pn = this.trackPanNodes.get(track.id);
      if (gn) {
        const vol = track.muted || (anySolo && !track.solo) ? 0 : track.volume;
        gn.gain.setTargetAtTime(vol, now, 0.02);
      }
      if (pn) {
        pn.pan.setTargetAtTime(Math.max(-1, Math.min(1, track.pan)), now, 0.02);
      }
    }
  }

  getCurrentTimeSec(): number {
    if (!this.isPlaying || !this.ctx) return this.currentStartOffset;
    const rawElapsed = this.ctx.currentTime - this.ctxStartAt;
    // Compensate subtle OS audio hardware output buffer latency (clamped <= 60ms) so visual cursor aligns acoustically
    const ctxWithLat = this.ctx as AudioContext & { baseLatency?: number; outputLatency?: number };
    const hwLat = Math.max(0, Math.min(0.06, (ctxWithLat.baseLatency ?? 0) + (ctxWithLat.outputLatency ?? 0)));
    const adjusted = rawElapsed >= this.currentStartOffset + hwLat ? rawElapsed - hwLat : this.currentStartOffset;
    return Math.max(0, Math.min(this.totalDurationSec, adjusted));
  }

  stop(): void {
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
