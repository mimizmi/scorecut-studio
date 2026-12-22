import { create } from "zustand";
import { api } from "../api/client";
import { audioEngine } from "../engine/audioEngine";
import {
  eventBeats,
  FIFTHS_TO_TONIC_PC,
  getEffectiveMeasureMeta,
  measureCapacityBeats,
  midiToPitch,
  splitBeatsToRests,
  transposePitch,
  uid,
} from "../engine/musicTheory";
import type { CanvasHitResult } from "../engine/scoreRenderer";
import { buildProjectTimeline, resolveVoltaSpans } from "../engine/timingEngine";
import type {
  AudioTrack,
  ClefType,
  DurationName,
  InstrumentType,
  Measure,
  NavJumpType,
  PendingVoltaState,
  Pitch,
  ProjectData,
  ProjectSummary,
  ScoreDocument,
  ScoreEvent,
  SelectionState,
  VideoConfig,
} from "../types/project";

export type ToolMode = "select" | "insert-note" | "insert-rest";
export type KeyboardInputMode = "jianpu" | "staff";

interface ToastState {
  message: string;
  type: "info" | "success" | "error";
}

interface StudioState {
  project: ProjectData | null;
  projectsList: ProjectSummary[];
  loading: boolean;
  isDirty: boolean;
  isSaving: boolean;
  lastSavedAt: string | null;
  toast: ToastState | null;

  // Undo / Redo history (snapshots of ProjectData)
  past: ProjectData[];
  future: ProjectData[];

  // Playback state
  isPlaying: boolean;
  currentTimeSec: number;
  loopEnabled: boolean;
  pageOverride: number | null;

  // Editor tool state
  toolMode: ToolMode;
  keyboardMode: KeyboardInputMode;
  inputOctave: -1 | 0 | 1; // relative Jianpu octave shift (-1 low, 0 mid, +1 high)
  showQuickPad: boolean;
  showRefOverlay: boolean;
  activeDuration: DurationName;
  activeDots: 0 | 1 | 2;
  activeAccidental: -1 | 0 | 1;
  selection: SelectionState;
  pendingVolta: PendingVoltaState | null;

  // Actions
  showToast: (message: string, type?: ToastState["type"]) => void;
  clearToast: () => void;

  bootstrap: () => Promise<void>;
  refreshProjectsList: () => Promise<void>;
  openProject: (id: string) => Promise<void>;
  createNewProject: (
    name: string,
    template: "demo-jasmine" | "demo-ode" | "demo-flute" | "blank-treble" | "blank-piano"
  ) => Promise<void>;
  duplicateCurrentProject: (newName?: string) => Promise<void>;
  deleteProjectById: (id: string) => Promise<void>;
  saveCurrentProject: (silent?: boolean) => Promise<void>;
  renameProject: (name: string) => void;

  undo: () => void;
  redo: () => void;

  // Playback
  setCurrentTimeSec: (sec: number) => void;
  togglePlay: () => Promise<void>;
  stopPlayback: () => void;
  seekTo: (sec: number) => void;
  seekToMeasure: (measureIndex: number) => void;
  setLoopEnabled: (v: boolean) => void;
  setPageOverride: (page: number | null) => void;

  // Tools & Selection
  setToolMode: (m: ToolMode) => void;
  setKeyboardMode: (m: KeyboardInputMode) => void;
  setInputOctave: (oct: -1 | 0 | 1) => void;
  setShowQuickPad: (v: boolean) => void;
  setShowRefOverlay: (v: boolean) => void;
  setReferenceImages: (imgs: string[]) => void;
  setActiveDuration: (d: DurationName) => void;
  setActiveDots: (d: 0 | 1 | 2) => void;
  setActiveAccidental: (a: -1 | 0 | 1) => void;
  setSelection: (patch: Partial<SelectionState>) => void;
  navigateEvent: (delta: -1 | 1) => void;

  // Score edits
  updateScoreMeta: (patch: Partial<ScoreDocument>) => void;
  updateVideoConfig: (patch: Partial<VideoConfig>) => void;
  updateMixerSettings: (patch: {
    scoreSynthMuted?: boolean;
    scoreSynthVolume?: number;
    metronomeEnabled?: boolean;
    metronomeVolume?: number;
  }) => void;
  replaceScore: (score: ScoreDocument, label?: string) => void;

  handleCanvasClick: (hit: CanvasHitResult, shiftKey: boolean) => void;
  updateSelectedEvent: (updater: (ev: ScoreEvent) => ScoreEvent) => void;
  insertNoteByPitch: (pitch: Pitch, asChordTone?: boolean) => void;
  insertJianpuDegree: (degree: 1 | 2 | 3 | 4 | 5 | 6 | 7, replaceSelected?: boolean) => void;
  addGraceNoteToSelected: (pitch?: Pitch) => void;
  removeGraceNoteFromSelected: (gIdx: number) => void;
  insertRestEvent: () => void;
  deleteSelectedEvent: () => void;
  shiftSelectedPitch: (semitones: number) => void;
  transposeScope: (semitones: number, scope: "event" | "measure" | "score") => void;

  // Repeat / Volta / Navigation / Structural Markers
  toggleMeasureRepeatStart: (index: number) => void;
  toggleMeasureRepeatEnd: (index: number) => void;
  startPendingVolta: (
    startIdx: number,
    numbers: string,
    openRight?: boolean,
    autoRepeatEnd?: boolean
  ) => void;
  cancelPendingVolta: () => void;
  applyVoltaRange: (
    startIdx: number,
    endIdx: number,
    numbers: string,
    openRight?: boolean,
    autoRepeatEnd?: boolean
  ) => void;
  applyVoltaEnding: (startIdx: number, numbers: string, span?: number, openRight?: boolean) => void;
  extendVoltaEnding: (index: number, delta: -1 | 1) => void;
  clearVoltaEnding: (index: number) => void;
  toggleMeasureSegno: (index: number) => void;
  toggleMeasureCoda: (index: number) => void;
  setMeasureNavJump: (index: number, jump: NavJumpType | null) => void;
  toggleIntroParen: (index: number, side: "start" | "end") => void;

  addMeasure: (afterIndex?: number) => void;
  duplicateMeasure: (index: number) => void;
  deleteMeasure: (index: number) => void;
  updateMeasure: (index: number, patch: Partial<Measure>) => void;
  autoFillMeasureRests: (index: number) => void;

  addPart: (clef: ClefType, name: string, instrument: InstrumentType) => void;
  removePart: (partId: string) => void;
  updatePart: (partId: string, patch: { name?: string; volume?: number; muted?: boolean; instrument?: InstrumentType }) => void;

  // Audio tracks
  addAudioTrack: (track: AudioTrack) => void;
  updateAudioTrack: (trackId: string, patch: Partial<AudioTrack>) => void;
  removeAudioTrack: (trackId: string) => void;
  autoAlignScoreToTrack: (trackId: string) => void;
  clearAllSyncAnchors: () => void;
}

function cloneProject(p: ProjectData): ProjectData {
  return JSON.parse(JSON.stringify(p)) as ProjectData;
}

const MAX_HISTORY = 60;

export const useStudioStore = create<StudioState>((set, get) => {
  const mutateProject = (mutator: (draft: ProjectData) => void, recordUndo = true) => {
    const cur = get().project;
    if (!cur) return;
    const prevSnapshot = recordUndo ? cloneProject(cur) : null;
    const draft = cloneProject(cur);
    mutator(draft);
    set((s) => ({
      project: draft,
      isDirty: true,
      past: prevSnapshot ? [...s.past.slice(-(MAX_HISTORY - 1)), prevSnapshot] : s.past,
      future: recordUndo ? [] : s.future,
    }));
  };

  let toastTimer: number | null = null;

  return {
    project: null,
    projectsList: [],
    loading: true,
    isDirty: false,
    isSaving: false,
    lastSavedAt: null,
    toast: null,

    past: [],
    future: [],

    isPlaying: false,
    currentTimeSec: 0,
    loopEnabled: false,
    pageOverride: null,

    toolMode: "select",
    keyboardMode: "jianpu",
    inputOctave: 0,
    showQuickPad: true,
    showRefOverlay: false,
    activeDuration: "quarter",
    activeDots: 0,
    activeAccidental: 0,
    pendingVolta: null,
    selection: {
      measureIndex: 0,
      endMeasureIndex: null,
      partId: "part_piano",
      staffIndex: 0,
      eventId: null,
      trackId: null,
    },

    showToast: (message, type = "info") => {
      if (toastTimer !== null) window.clearTimeout(toastTimer);
      set({ toast: { message, type } });
      toastTimer = window.setTimeout(() => {
        set({ toast: null });
      }, 3600);
    },

    clearToast: () => set({ toast: null }),

    bootstrap: async () => {
      set({ loading: true });
      try {
        const [proj, list] = await Promise.all([api.getDefaultProject(), api.listProjects()]);
        const firstPart = proj.score.parts[0]?.id ?? "part_1";
        const firstEv = proj.score.measures[0]?.staves[`${firstPart}:0`]?.events[0]?.id ?? null;
        set({
          project: proj,
          projectsList: list,
          loading: false,
          isDirty: false,
          past: [],
          future: [],
          currentTimeSec: 0,
          pageOverride: null,
          pendingVolta: null,
          selection: {
            measureIndex: 0,
            endMeasureIndex: null,
            partId: firstPart,
            staffIndex: 0,
            eventId: firstEv,
            trackId: proj.audioTracks[0]?.id ?? null,
          },
        });
        void audioEngine.preloadAllTracks(proj.audioTracks);
      } catch (err) {
        set({ loading: false });
        get().showToast(`无法连接后端服务: ${err instanceof Error ? err.message : String(err)}`, "error");
      }
    },

    refreshProjectsList: async () => {
      try {
        const list = await api.listProjects();
        set({ projectsList: list });
      } catch {
        // ignore
      }
    },

    openProject: async (id) => {
      audioEngine.stop();
      set({ loading: true, isPlaying: false });
      try {
        const proj = await api.getProject(id);
        const firstPart = proj.score.parts[0]?.id ?? "part_1";
        const firstEv = proj.score.measures[0]?.staves[`${firstPart}:0`]?.events[0]?.id ?? null;
        set({
          project: proj,
          loading: false,
          isDirty: false,
          past: [],
          future: [],
          currentTimeSec: 0,
          pageOverride: null,
          pendingVolta: null,
          selection: {
            measureIndex: 0,
            endMeasureIndex: null,
            partId: firstPart,
            staffIndex: 0,
            eventId: firstEv,
            trackId: proj.audioTracks[0]?.id ?? null,
          },
        });
        void audioEngine.preloadAllTracks(proj.audioTracks);
        get().showToast(`已打开项目「${proj.name}」`, "success");
      } catch (err) {
        set({ loading: false });
        get().showToast(`打开项目失败: ${err instanceof Error ? err.message : String(err)}`, "error");
      }
    },

    createNewProject: async (name, template) => {
      audioEngine.stop();
      set({ isPlaying: false });
      try {
        const proj = await api.createProject(name, template);
        const list = await api.listProjects();
        const firstPart = proj.score.parts[0]?.id ?? "part_1";
        const firstEv = proj.score.measures[0]?.staves[`${firstPart}:0`]?.events[0]?.id ?? null;
        set({
          project: proj,
          projectsList: list,
          isDirty: false,
          past: [],
          future: [],
          currentTimeSec: 0,
          pageOverride: null,
          pendingVolta: null,
          selection: {
            measureIndex: 0,
            endMeasureIndex: null,
            partId: firstPart,
            staffIndex: 0,
            eventId: firstEv,
            trackId: null,
          },
        });
        get().showToast(`已创建项目「${proj.name}」`, "success");
      } catch (err) {
        get().showToast(`创建失败: ${err instanceof Error ? err.message : String(err)}`, "error");
      }
    },

    duplicateCurrentProject: async (newName) => {
      const cur = get().project;
      if (!cur) return;
      try {
        await get().saveCurrentProject(true);
        const copy = await api.duplicateProject(cur.id, newName);
        const list = await api.listProjects();
        set({ project: copy, projectsList: list, isDirty: false, past: [], future: [] });
        get().showToast(`已另存副本「${copy.name}」`, "success");
      } catch (err) {
        get().showToast(`复制失败: ${err instanceof Error ? err.message : String(err)}`, "error");
      }
    },

    deleteProjectById: async (id) => {
      try {
        await api.deleteProject(id);
        const list = await api.listProjects();
        set({ projectsList: list });
        if (get().project?.id === id) {
          if (list.length > 0) {
            await get().openProject(list[0].id);
          } else {
            await get().bootstrap();
          }
        }
        get().showToast("已删除项目", "info");
      } catch (err) {
        get().showToast(`删除失败: ${err instanceof Error ? err.message : String(err)}`, "error");
      }
    },

    saveCurrentProject: async (silent = false) => {
      const proj = get().project;
      if (!proj) return;
      set({ isSaving: true });
      try {
        const saved = await api.saveProject(proj);
        const list = await api.listProjects();
        set({
          project: saved,
          projectsList: list,
          isDirty: false,
          isSaving: false,
          lastSavedAt: new Date().toLocaleTimeString(),
        });
        if (!silent) get().showToast("项目已保存", "success");
      } catch (err) {
        set({ isSaving: false });
        if (!silent) get().showToast(`保存失败: ${err instanceof Error ? err.message : String(err)}`, "error");
      }
    },

    renameProject: (name) => {
      mutateProject((d) => {
        d.name = name;
      });
    },

    undo: () => {
      const { past, project } = get();
      if (past.length === 0 || !project) return;
      const prev = past[past.length - 1];
      set((s) => ({
        project: prev,
        past: s.past.slice(0, -1),
        future: [cloneProject(project), ...s.future.slice(0, MAX_HISTORY - 1)],
        isDirty: true,
      }));
    },

    redo: () => {
      const { future, project } = get();
      if (future.length === 0 || !project) return;
      const next = future[0];
      set((s) => ({
        project: next,
        future: s.future.slice(1),
        past: [...s.past.slice(-(MAX_HISTORY - 1)), cloneProject(project)],
        isDirty: true,
      }));
    },

    setCurrentTimeSec: (sec) => set({ currentTimeSec: sec }),

    togglePlay: async () => {
      const { isPlaying, project, currentTimeSec, loopEnabled } = get();
      if (!project) return;
      if (isPlaying) {
        audioEngine.stop();
        set({ isPlaying: false });
        return;
      }
      const tl = buildProjectTimeline(project);
      const startFrom = currentTimeSec >= tl.totalDurationSec - 0.1 ? 0 : currentTimeSec;
      set({ isPlaying: true, pageOverride: null, currentTimeSec: startFrom });
      await audioEngine.start(project, startFrom, loopEnabled, () => {
        set({ isPlaying: false, currentTimeSec: 0 });
      });
    },

    stopPlayback: () => {
      audioEngine.stop();
      set({ isPlaying: false, currentTimeSec: 0, pageOverride: null });
    },

    seekTo: (sec) => {
      const { isPlaying, project, loopEnabled } = get();
      const clamped = Math.max(0, sec);
      set({ currentTimeSec: clamped, pageOverride: null });
      if (isPlaying && project) {
        void audioEngine.start(project, clamped, loopEnabled, () => {
          set({ isPlaying: false, currentTimeSec: 0 });
        });
      }
    },

    seekToMeasure: (measureIndex) => {
      const proj = get().project;
      if (!proj) return;
      const tl = buildProjectTimeline(proj);
      const stepIdx = tl.firstStepByMeasure[measureIndex] ?? 0;
      const mt = tl.measureTimings[stepIdx];
      if (mt) {
        get().seekTo(mt.startSec);
      }
    },

    setLoopEnabled: (v) => set({ loopEnabled: v }),
    setPageOverride: (page) => set({ pageOverride: page }),

    setToolMode: (m) => set({ toolMode: m }),
    setKeyboardMode: (m) => set({ keyboardMode: m }),
    setInputOctave: (oct) => set({ inputOctave: oct }),
    setShowQuickPad: (v) => set({ showQuickPad: v }),
    setShowRefOverlay: (v) => set({ showRefOverlay: v }),
    setReferenceImages: (imgs) => {
      mutateProject((d) => {
        d.referenceImages = imgs;
      }, false);
      set({ showRefOverlay: imgs.length > 0 });
    },
    setActiveDuration: (d) => set({ activeDuration: d }),
    setActiveDots: (d) => set({ activeDots: d }),
    setActiveAccidental: (a) => set({ activeAccidental: a }),
    setSelection: (patch) => set((s) => ({ selection: { ...s.selection, ...patch } })),

    navigateEvent: (delta) => {
      const { project, selection } = get();
      if (!project) return;
      const skey = `${selection.partId}:${selection.staffIndex}`;
      let mIdx = Math.max(0, Math.min(project.score.measures.length - 1, selection.measureIndex));
      let evs = project.score.measures[mIdx]?.staves[skey]?.events ?? [];
      let eIdx = selection.eventId ? evs.findIndex((e) => e.id === selection.eventId) : -1;

      if (eIdx < 0) {
        if (evs.length > 0) {
          set({ selection: { ...selection, measureIndex: mIdx, eventId: evs[0].id } });
        }
        return;
      }
      eIdx += delta;
      if (eIdx < 0) {
        if (mIdx > 0) {
          mIdx -= 1;
          evs = project.score.measures[mIdx]?.staves[skey]?.events ?? [];
          if (evs.length > 0) {
            set({ selection: { ...selection, measureIndex: mIdx, eventId: evs[evs.length - 1].id } });
          }
        }
      } else if (eIdx >= evs.length) {
        if (mIdx < project.score.measures.length - 1) {
          mIdx += 1;
          evs = project.score.measures[mIdx]?.staves[skey]?.events ?? [];
          if (evs.length > 0) {
            set({ selection: { ...selection, measureIndex: mIdx, eventId: evs[0].id } });
          }
        }
      } else {
        set({ selection: { ...selection, measureIndex: mIdx, eventId: evs[eIdx].id } });
      }
    },

    updateScoreMeta: (patch) => {
      mutateProject((d) => {
        Object.assign(d.score, patch);
      });
    },

    updateVideoConfig: (patch) => {
      mutateProject((d) => {
        Object.assign(d.videoConfig, patch);
      }, false);
    },

    updateMixerSettings: (patch) => {
      mutateProject((d) => {
        if (patch.scoreSynthMuted !== undefined) d.scoreSynthMuted = patch.scoreSynthMuted;
        if (patch.scoreSynthVolume !== undefined) {
          d.scoreSynthVolume = patch.scoreSynthVolume;
          d.videoConfig.scoreSynthVolume = patch.scoreSynthVolume;
        }
        if (patch.metronomeEnabled !== undefined) d.metronomeEnabled = patch.metronomeEnabled;
        if (patch.metronomeVolume !== undefined) {
          d.metronomeVolume = patch.metronomeVolume;
          d.videoConfig.metronomeVolume = patch.metronomeVolume;
        }
      }, false);
      const updated = get().project;
      if (updated) audioEngine.updateLiveMix(updated);
    },

    replaceScore: (score, label) => {
      audioEngine.stop();
      set({ isPlaying: false, currentTimeSec: 0, pageOverride: null });
      mutateProject((d) => {
        d.score = score;
      });
      const firstPart = score.parts[0]?.id ?? "part_1";
      const firstEv = score.measures[0]?.staves[`${firstPart}:0`]?.events[0]?.id ?? null;
      set({
        selection: {
          measureIndex: 0,
          endMeasureIndex: null,
          partId: firstPart,
          staffIndex: 0,
          eventId: firstEv,
          trackId: get().selection.trackId,
        },
        pendingVolta: null,
      });
      if (label) get().showToast(label, "success");
    },

    handleCanvasClick: (hit, shiftKey) => {
      const { toolMode, activeDuration, activeDots, activeAccidental, project, pendingVolta } = get();
      if (!project) return;

      // Interactive 2-click Volta framing: clicking any measure finishes [startIdx .. hit.measureIndex]!
      if (pendingVolta) {
        get().applyVoltaRange(
          pendingVolta.startIdx,
          hit.measureIndex,
          pendingVolta.numbers,
          pendingVolta.openRight,
          pendingVolta.autoRepeatEnd
        );
        return;
      }

      const pitchToUse: Pitch = {
        step: hit.clickedPitch.step,
        octave: hit.clickedPitch.octave,
        alter: activeAccidental !== 0 ? activeAccidental : hit.clickedPitch.alter,
      };

      if (toolMode === "select") {
        set((s) => {
          const isRangeSelect = shiftKey && s.selection.measureIndex !== hit.measureIndex;
          return {
            selection: {
              ...s.selection,
              measureIndex: isRangeSelect ? s.selection.measureIndex : hit.measureIndex,
              endMeasureIndex: isRangeSelect ? hit.measureIndex : null,
              partId: hit.partId,
              staffIndex: hit.staffIndex,
              eventId: isRangeSelect ? null : hit.eventId,
            },
          };
        });
        // Audition clicked note
        const m = project.score.measures[hit.measureIndex];
        const ev = m?.staves[hit.staffKey]?.events.find((e) => e.id === hit.eventId);
        if (!shiftKey && ev && ev.type === "note" && ev.pitches.length > 0) {
          ev.pitches.forEach((p) => audioEngine.auditionPitch(p, 0.36));
        }
        return;
      }

      // Insert Note or Insert Rest mode
      let createdId = hit.eventId;
      mutateProject((d) => {
        const m = d.score.measures[hit.measureIndex];
        if (!m) return;
        if (!m.staves[hit.staffKey]) m.staves[hit.staffKey] = { events: [] };
        const events = m.staves[hit.staffKey].events;

        if (toolMode === "insert-rest") {
          const newRest: ScoreEvent = {
            id: uid("ev"),
            type: "rest",
            pitches: [],
            duration: activeDuration,
            dots: activeDots,
          };
          if (hit.eventId) {
            const idx = events.findIndex((e) => e.id === hit.eventId);
            if (idx >= 0) {
              events[idx] = { ...events[idx], type: "rest", pitches: [], duration: activeDuration, dots: activeDots };
              createdId = events[idx].id;
              return;
            }
          }
          events.push(newRest);
          createdId = newRest.id;
          return;
        }

        // Insert Note mode
        if (hit.eventId) {
          const idx = events.findIndex((e) => e.id === hit.eventId);
          if (idx >= 0) {
            const existing = events[idx];
            if (shiftKey && existing.type === "note") {
              // Shift+Click adds/toggles a harmony chord tone on the existing note!
              const existsIdx = existing.pitches.findIndex(
                (p) => p.step === pitchToUse.step && p.octave === pitchToUse.octave
              );
              if (existsIdx >= 0 && existing.pitches.length > 1) {
                existing.pitches.splice(existsIdx, 1);
              } else if (existsIdx < 0) {
                existing.pitches.push(pitchToUse);
              }
              createdId = existing.id;
              return;
            }
            if (existing.type === "rest") {
              // Replace whole rest cleanly with new note + remaining rests
              const meta = getEffectiveMeasureMeta(d.score, hit.measureIndex);
              const cap = measureCapacityBeats(meta.timeSignature);
              const newNote: ScoreEvent = {
                id: existing.id,
                type: "note",
                pitches: [pitchToUse],
                duration: activeDuration,
                dots: activeDots,
                chordSymbol: existing.chordSymbol,
                lyric: existing.lyric,
              };
              const newB = eventBeats(newNote);
              const restB = eventBeats(existing);
              if (events.length === 1 && existing.duration === "whole" && newB < cap) {
                const fillers = splitBeatsToRests(cap - newB);
                events.splice(idx, 1, newNote, ...fillers);
              } else if (newB < restB - 0.05) {
                const fillers = splitBeatsToRests(restB - newB);
                events.splice(idx, 1, newNote, ...fillers);
              } else {
                events[idx] = newNote;
              }
              createdId = newNote.id;
              return;
            }
            // Clicking directly on an existing note in insert mode updates its pitch & duration
            existing.pitches = [pitchToUse];
            existing.duration = activeDuration;
            existing.dots = activeDots;
            createdId = existing.id;
            return;
          }
        }

        // Append note to measure
        const newEv: ScoreEvent = {
          id: uid("ev"),
          type: "note",
          pitches: [pitchToUse],
          duration: activeDuration,
          dots: activeDots,
        };
        events.push(newEv);
        createdId = newEv.id;
      });

      if (toolMode === "insert-note") {
        audioEngine.auditionPitch(pitchToUse, 0.36);
      }

      set((s) => ({
        selection: {
          ...s.selection,
          measureIndex: hit.measureIndex,
          partId: hit.partId,
          staffIndex: hit.staffIndex,
          eventId: createdId,
        },
      }));
    },

    updateSelectedEvent: (updater) => {
      const { selection } = get();
      if (!selection.eventId) return;
      const skey = `${selection.partId}:${selection.staffIndex}`;
      mutateProject((d) => {
        const m = d.score.measures[selection.measureIndex];
        const evs = m?.staves[skey]?.events;
        if (!evs) return;
        const idx = evs.findIndex((e) => e.id === selection.eventId);
        if (idx >= 0) {
          evs[idx] = updater(evs[idx]);
        }
      });
    },

    insertNoteByPitch: (pitch, asChordTone = false) => {
      const { selection, activeDuration, activeDots, project } = get();
      if (!project) return;
      const skey = `${selection.partId}:${selection.staffIndex}`;
      let nextSelection = { ...selection };

      mutateProject((d) => {
        const mIdx = Math.min(d.score.measures.length - 1, Math.max(0, selection.measureIndex));
        const m = d.score.measures[mIdx];
        if (!m) return;
        if (!m.staves[skey]) m.staves[skey] = { events: [] };
        const evs = m.staves[skey].events;
        const curIdx = selection.eventId ? evs.findIndex((e) => e.id === selection.eventId) : -1;

        if (asChordTone && curIdx >= 0 && evs[curIdx].type === "note") {
          const exists = evs[curIdx].pitches.some(
            (p) => p.step === pitch.step && p.octave === pitch.octave
          );
          if (!exists) evs[curIdx].pitches.push(pitch);
          return;
        }

        const newEv: ScoreEvent = {
          id: uid("ev"),
          type: "note",
          pitches: [pitch],
          duration: activeDuration,
          dots: activeDots,
        };

        if (curIdx >= 0 && evs[curIdx].type === "rest") {
          const restB = eventBeats(evs[curIdx]);
          const noteB = eventBeats(newEv);
          if (noteB < restB - 0.05) {
            evs.splice(curIdx, 1, newEv, ...splitBeatsToRests(restB - noteB));
          } else {
            evs[curIdx] = newEv;
          }
          nextSelection.eventId = newEv.id;
        } else {
          // Check remaining capacity in current measure; if full, advance to next measure!
          const meta = getEffectiveMeasureMeta(d.score, mIdx);
          const cap = measureCapacityBeats(meta.timeSignature);
          const curBeats = evs.reduce((acc, e) => acc + eventBeats(e), 0);
          if (curIdx >= 0 && curBeats + eventBeats(newEv) <= cap + 0.05) {
            evs.splice(curIdx + 1, 0, newEv);
            nextSelection.eventId = newEv.id;
          } else if (curBeats + eventBeats(newEv) <= cap + 0.05) {
            evs.push(newEv);
            nextSelection.eventId = newEv.id;
          } else {
            // Move to next measure (or create one if at the end!)
            let targetIdx = mIdx + 1;
            if (targetIdx >= d.score.measures.length) {
              const newM: Measure = {
                id: uid("m"),
                number: d.score.measures.length + 1,
                barline: "final",
                staves: {},
              };
              d.score.measures[d.score.measures.length - 1].barline = "normal";
              for (const p of d.score.parts) {
                const sc = p.clef === "grand" ? 2 : 1;
                for (let si = 0; si < sc; si++) {
                  newM.staves[`${p.id}:${si}`] = {
                    events: [{ id: uid("ev"), type: "rest", pitches: [], duration: "whole", dots: 0 }],
                  };
                }
              }
              d.score.measures.push(newM);
              targetIdx = d.score.measures.length - 1;
            }
            const nextM = d.score.measures[targetIdx];
            const nextEvs = nextM.staves[skey]?.events ?? [];
            const nextMeta = getEffectiveMeasureMeta(d.score, targetIdx);
            const nextCap = measureCapacityBeats(nextMeta.timeSignature);
            if (nextEvs.length === 1 && nextEvs[0].type === "rest" && nextEvs[0].duration === "whole") {
              const rem = nextCap - eventBeats(newEv);
              nextM.staves[skey] = {
                events: rem > 0.05 ? [newEv, ...splitBeatsToRests(rem)] : [newEv],
              };
            } else {
              nextEvs.unshift(newEv);
              nextM.staves[skey] = { events: nextEvs };
            }
            nextSelection = { ...nextSelection, measureIndex: targetIdx, eventId: newEv.id };
          }
        }
      });

      audioEngine.auditionPitch(pitch, 0.35);
      set({ selection: nextSelection });
    },

    insertRestEvent: () => {
      const { selection, activeDuration, activeDots } = get();
      const skey = `${selection.partId}:${selection.staffIndex}`;
      let nextId: string | null = selection.eventId;
      mutateProject((d) => {
        const m = d.score.measures[selection.measureIndex];
        if (!m) return;
        if (!m.staves[skey]) m.staves[skey] = { events: [] };
        const evs = m.staves[skey].events;
        const newRest: ScoreEvent = {
          id: uid("ev"),
          type: "rest",
          pitches: [],
          duration: activeDuration,
          dots: activeDots,
        };
        const idx = selection.eventId ? evs.findIndex((e) => e.id === selection.eventId) : -1;
        if (idx >= 0) evs.splice(idx + 1, 0, newRest);
        else evs.push(newRest);
        nextId = newRest.id;
      });
      set((s) => ({ selection: { ...s.selection, eventId: nextId } }));
    },

    deleteSelectedEvent: () => {
      const { selection } = get();
      if (!selection.eventId) return;
      const skey = `${selection.partId}:${selection.staffIndex}`;
      let nextEvId: string | null = null;
      mutateProject((d) => {
        const m = d.score.measures[selection.measureIndex];
        const evs = m?.staves[skey]?.events;
        if (!evs) return;
        const idx = evs.findIndex((e) => e.id === selection.eventId);
        if (idx < 0) return;
        if (evs.length === 1) {
          evs[0] = { id: uid("ev"), type: "rest", pitches: [], duration: "whole", dots: 0 };
          nextEvId = evs[0].id;
        } else {
          evs.splice(idx, 1);
          nextEvId = evs[Math.min(idx, evs.length - 1)]?.id ?? null;
        }
      });
      set((s) => ({ selection: { ...s.selection, eventId: nextEvId } }));
    },

    shiftSelectedPitch: (semitones) => {
      const { selection, project } = get();
      if (!selection.eventId || !project) return;
      const skey = `${selection.partId}:${selection.staffIndex}`;
      let previewPitch: Pitch | null = null;
      mutateProject((d) => {
        const m = d.score.measures[selection.measureIndex];
        const ev = m?.staves[skey]?.events.find((e) => e.id === selection.eventId);
        if (!ev || ev.type !== "note" || ev.pitches.length === 0) return;
        const meta = getEffectiveMeasureMeta(d.score, selection.measureIndex);
        ev.pitches = ev.pitches.map((p) => transposePitch(p, semitones, meta.keySignature < 0));
        previewPitch = ev.pitches[ev.pitches.length - 1];
      });
      if (previewPitch) audioEngine.auditionPitch(previewPitch, 0.32);
    },

    transposeScope: (semitones, scope) => {
      const { selection } = get();
      mutateProject((d) => {
        const preferFlat = d.score.defaultKeySignature < 0;
        const transposeMeasure = (m: Measure) => {
          for (const st of Object.values(m.staves)) {
            for (const ev of st.events) {
              if (ev.type === "note") {
                ev.pitches = ev.pitches.map((p) => transposePitch(p, semitones, preferFlat));
              }
            }
          }
        };
        if (scope === "score") {
          d.score.measures.forEach(transposeMeasure);
        } else if (scope === "measure") {
          const m = d.score.measures[selection.measureIndex];
          if (m) transposeMeasure(m);
        } else {
          const skey = `${selection.partId}:${selection.staffIndex}`;
          const m = d.score.measures[selection.measureIndex];
          const ev = m?.staves[skey]?.events.find((e) => e.id === selection.eventId);
          if (ev && ev.type === "note") {
            ev.pitches = ev.pitches.map((p) => transposePitch(p, semitones, preferFlat));
          }
        }
      });
      get().showToast(`已移调 ${semitones > 0 ? "+" : ""}${semitones} 半音`, "success");
    },

    addMeasure: (afterIndex) => {
      let insertedIdx = 0;
      mutateProject((d) => {
        const idx = afterIndex !== undefined ? afterIndex + 1 : d.score.measures.length;
        insertedIdx = idx;
        const staves: Measure["staves"] = {};
        for (const p of d.score.parts) {
          const sc = p.clef === "grand" ? 2 : 1;
          for (let si = 0; si < sc; si++) {
            staves[`${p.id}:${si}`] = {
              events: [{ id: uid("ev"), type: "rest", pitches: [], duration: "whole", dots: 0 }],
            };
          }
        }
        const newM: Measure = {
          id: uid("m"),
          number: idx + 1,
          barline: "normal",
          staves,
        };
        d.score.measures.splice(idx, 0, newM);
        d.score.measures.forEach((m, i) => {
          m.number = i + 1;
          if (i < d.score.measures.length - 1 && m.barline === "final") m.barline = "normal";
        });
        d.score.measures[d.score.measures.length - 1].barline = "final";
      });
      set((s) => ({ selection: { ...s.selection, measureIndex: insertedIdx, eventId: null } }));
    },

    duplicateMeasure: (index) => {
      mutateProject((d) => {
        const src = d.score.measures[index];
        if (!src) return;
        const copy = JSON.parse(JSON.stringify(src)) as Measure;
        copy.id = uid("m");
        copy.syncStartSec = null;
        for (const st of Object.values(copy.staves)) {
          st.events.forEach((e) => {
            e.id = uid("ev");
          });
        }
        d.score.measures.splice(index + 1, 0, copy);
        d.score.measures.forEach((m, i) => {
          m.number = i + 1;
          if (i < d.score.measures.length - 1 && m.barline === "final") m.barline = "normal";
        });
        d.score.measures[d.score.measures.length - 1].barline = "final";
      });
      set((s) => ({ selection: { ...s.selection, measureIndex: index + 1, eventId: null } }));
    },

    deleteMeasure: (index) => {
      const cur = get().project;
      if (!cur || cur.score.measures.length <= 1) {
        get().showToast("至少需要保留 1 个小节", "info");
        return;
      }
      mutateProject((d) => {
        d.score.measures.splice(index, 1);
        d.score.measures.forEach((m, i) => {
          m.number = i + 1;
        });
        d.score.measures[d.score.measures.length - 1].barline = "final";
      });
      set((s) => ({
        selection: {
          ...s.selection,
          measureIndex: Math.max(0, Math.min(index, (get().project?.score.measures.length ?? 1) - 1)),
          eventId: null,
        },
      }));
    },

    updateMeasure: (index, patch) => {
      mutateProject((d) => {
        const m = d.score.measures[index];
        if (m) Object.assign(m, patch);
      });
    },

    autoFillMeasureRests: (index) => {
      mutateProject((d) => {
        const m = d.score.measures[index];
        if (!m) return;
        const meta = getEffectiveMeasureMeta(d.score, index);
        const cap = measureCapacityBeats(meta.timeSignature);
        for (const st of Object.values(m.staves)) {
          const used = st.events.reduce((acc, e) => acc + eventBeats(e), 0);
          if (used < cap - 0.05) {
            st.events.push(...splitBeatsToRests(cap - used));
          }
        }
      });
      get().showToast(`已补齐第 ${index + 1} 小节剩余休止符`, "success");
    },

    addPart: (clef, name, instrument) => {
      const pid = uid("part");
      mutateProject((d) => {
        d.score.parts.push({ id: pid, name, instrument, clef, volume: 0.85, muted: false });
        const sc = clef === "grand" ? 2 : 1;
        for (const m of d.score.measures) {
          for (let si = 0; si < sc; si++) {
            m.staves[`${pid}:${si}`] = {
              events: [{ id: uid("ev"), type: "rest", pitches: [], duration: "whole", dots: 0 }],
            };
          }
        }
      });
      get().showToast(`已添加声部「${name}」`, "success");
    },

    removePart: (partId) => {
      const cur = get().project;
      if (!cur || cur.score.parts.length <= 1) {
        get().showToast("至少需要保留 1 个声部", "info");
        return;
      }
      mutateProject((d) => {
        d.score.parts = d.score.parts.filter((p) => p.id !== partId);
        for (const m of d.score.measures) {
          delete m.staves[`${partId}:0`];
          delete m.staves[`${partId}:1`];
        }
      });
      const firstP = get().project?.score.parts[0]?.id ?? "part_1";
      set((s) => ({ selection: { ...s.selection, partId: firstP, staffIndex: 0, eventId: null } }));
    },

    updatePart: (partId, patch) => {
      mutateProject((d) => {
        const p = d.score.parts.find((x) => x.id === partId);
        if (p) Object.assign(p, patch);
      });
    },

    addAudioTrack: (track) => {
      mutateProject((d) => {
        d.audioTracks.push(track);
      });
      void audioEngine.preloadTrack(track);
      set((s) => ({ selection: { ...s.selection, trackId: track.id } }));
    },

    updateAudioTrack: (trackId, patch) => {
      mutateProject((d) => {
        const tr = d.audioTracks.find((t) => t.id === trackId);
        if (tr) Object.assign(tr, patch);
      }, false);
      const updated = get().project;
      if (updated) audioEngine.updateLiveMix(updated);
    },

    removeAudioTrack: (trackId) => {
      mutateProject((d) => {
        d.audioTracks = d.audioTracks.filter((t) => t.id !== trackId);
      });
      set((s) => ({
        selection: {
          ...s.selection,
          trackId: get().project?.audioTracks[0]?.id ?? null,
        },
      }));
    },

    autoAlignScoreToTrack: (trackId) => {
      const proj = get().project;
      if (!proj) return;
      const track = proj.audioTracks.find((t) => t.id === trackId);
      if (!track || !track.analysis) {
        get().showToast("请先对该音轨执行节拍自动识别", "info");
        return;
      }
      const analysis = track.analysis;
      mutateProject((d) => {
        if (analysis.bpm >= 40 && analysis.bpm <= 240) {
          d.score.defaultTempo = Math.round(analysis.bpm * 10) / 10;
        }
        const downbeats = analysis.downbeats.length > 0 ? analysis.downbeats : analysis.beats;
        if (downbeats.length > 0) {
          const offset = track.offsetSec - track.trimStartSec;
          d.score.measures.forEach((m, idx) => {
            if (idx < downbeats.length) {
              m.syncStartSec = Math.max(0, Number((downbeats[idx] + offset).toFixed(3)));
            } else {
              m.syncStartSec = null;
            }
          });
        }
      });
      get().showToast(
        `已自动对齐至「${track.name}」（BPM ${analysis.bpm}，锁定 ${Math.min(
          proj.score.measures.length,
          track.analysis.downbeats.length
        )} 个小节同步锚点）`,
        "success"
      );
    },

    clearAllSyncAnchors: () => {
      mutateProject((d) => {
        d.score.measures.forEach((m) => {
          m.syncStartSec = null;
        });
      });
      get().showToast("已清除全部时间轴同步锚点（恢复均匀 BPM 播放）", "info");
    },

    insertJianpuDegree: (degree, replaceSelected = false) => {
      const { project, selection, inputOctave, activeAccidental } = get();
      if (!project) return;
      const meta = getEffectiveMeasureMeta(project.score, selection.measureIndex);
      const tonicPc = project.videoConfig.jianpuMode === "fixed" ? 0 : (FIFTHS_TO_TONIC_PC[meta.keySignature] ?? 0);
      const baseMidi = 60 + (tonicPc > 7 ? tonicPc - 12 : tonicPc);
      const majorOffsets = [0, 2, 4, 5, 7, 9, 11];
      const semitone = majorOffsets[Math.max(0, Math.min(6, degree - 1))];
      const midi = baseMidi + inputOctave * 12 + semitone + activeAccidental;
      const pitch = midiToPitch(midi, meta.keySignature < 0);

      if (replaceSelected && selection.eventId) {
        const skey = `${selection.partId}:${selection.staffIndex}`;
        const m = project.score.measures[selection.measureIndex];
        const existing = m?.staves[skey]?.events.find((e) => e.id === selection.eventId);
        if (existing) {
          mutateProject((d) => {
            const evs = d.score.measures[selection.measureIndex]?.staves[skey]?.events;
            const target = evs?.find((e) => e.id === selection.eventId);
            if (target) {
              target.type = "note";
              target.pitches = [pitch];
            }
          });
          audioEngine.auditionPitch(pitch, 0.35);
          return;
        }
      }
      get().insertNoteByPitch(pitch, false);
    },

    addGraceNoteToSelected: (pitch) => {
      const { project, selection } = get();
      if (!project || !selection.eventId) return;
      const skey = `${selection.partId}:${selection.staffIndex}`;
      const m = project.score.measures[selection.measureIndex];
      const ev = m?.staves[skey]?.events.find((e) => e.id === selection.eventId);
      if (!ev || ev.type !== "note") {
        get().showToast("请先选中一个音符再添加前倚音", "info");
        return;
      }
      const basePitch = ev.pitches[ev.pitches.length - 1] ?? { step: "C", octave: 4, alter: 0 };
      const gPitch = pitch ?? transposePitch(basePitch, -2, project.score.defaultKeySignature < 0);
      mutateProject((d) => {
        const target = d.score.measures[selection.measureIndex]?.staves[skey]?.events.find(
          (e) => e.id === selection.eventId
        );
        if (target) {
          target.graceNotes = [...(target.graceNotes ?? []), gPitch].slice(-3);
        }
      });
      audioEngine.auditionPitch(gPitch, 0.22);
    },

    removeGraceNoteFromSelected: (gIdx) => {
      const { selection } = get();
      if (!selection.eventId) return;
      const skey = `${selection.partId}:${selection.staffIndex}`;
      mutateProject((d) => {
        const target = d.score.measures[selection.measureIndex]?.staves[skey]?.events.find(
          (e) => e.id === selection.eventId
        );
        if (target && target.graceNotes) {
          target.graceNotes = target.graceNotes.filter((_, i) => i !== gIdx);
        }
      });
    },

    toggleMeasureRepeatStart: (index) => {
      mutateProject((d) => {
        const m = d.score.measures[index];
        if (!m) return;
        const next = !(m.repeatStart || m.barline === "repeat-start");
        m.repeatStart = next;
        if (!next && m.barline === "repeat-start") m.barline = m.repeatEnd ? "repeat-end" : "normal";
        else if (next && m.barline === "normal") m.barline = "repeat-start";
      });
    },

    toggleMeasureRepeatEnd: (index) => {
      mutateProject((d) => {
        const m = d.score.measures[index];
        if (!m) return;
        const next = !(m.repeatEnd || m.barline === "repeat-end");
        m.repeatEnd = next;
        if (next) {
          m.barline = "repeat-end";
          if (!m.repeatTimes || m.repeatTimes < 2) m.repeatTimes = 2;
        } else {
          m.barline = m.repeatStart ? "repeat-start" : "normal";
        }
      });
    },

    startPendingVolta: (startIdx, numbers, openRight, autoRepeatEnd) => {
      const proj = get().project;
      if (!proj) return;
      const n = proj.score.measures.length;
      if (n === 0) return;
      const s = Math.max(0, Math.min(n - 1, startIdx));
      const label = numbers.trim() || "1";
      const isSecond = label === "2" || label === "3";
      set((st) => ({
        pendingVolta: {
          numbers: label,
          startIdx: s,
          openRight: openRight ?? isSecond,
          autoRepeatEnd: autoRepeatEnd ?? !isSecond,
        },
        selection: {
          ...st.selection,
          measureIndex: s,
          endMeasureIndex: null,
        },
      }));
      get().showToast(
        `已定 ${label}房子开头：第 ${s + 1} 小节 → 请点击谱面上的结尾小节整段框住（Esc 取消）`,
        "info"
      );
    },

    cancelPendingVolta: () => {
      if (get().pendingVolta) {
        set({ pendingVolta: null });
        get().showToast("已取消房子起止框选", "info");
      }
    },

    applyVoltaRange: (startIdx, endIdx, numbers, openRight, autoRepeatEnd = false) => {
      let sNorm = 0;
      let eNorm = 0;
      const label = numbers.trim() || "1";
      const finalOpenRight = openRight ?? (label === "2" || label === "3");

      mutateProject((d) => {
        const n = d.score.measures.length;
        if (n === 0) return;
        const a = Math.max(0, Math.min(n - 1, startIdx));
        const b = Math.max(0, Math.min(n - 1, endIdx));
        const s = Math.min(a, b);
        const e = Math.max(a, b);
        sNorm = s;
        eNorm = e;

        // Heal any existing overlapping volta spans so no orphaned "middle"/"end" fragments remain
        const existingSpans = resolveVoltaSpans(d.score.measures);
        for (const sp of existingSpans) {
          if (sp.endIdx < s || sp.startIdx > e) continue;

          // If extending/re-framing a span whose old endIdx is now interior (s <= sp.endIdx < e),
          // and autoRepeatEnd is moving `:||` to the new end `e`, clear the old interior `:||`
          if (autoRepeatEnd && sp.endIdx >= s && sp.endIdx < e) {
            const oldEndM = d.score.measures[sp.endIdx];
            if (oldEndM && (oldEndM.repeatEnd || oldEndM.barline === "repeat-end")) {
              oldEndM.repeatEnd = false;
              oldEndM.barline = oldEndM.repeatStart ? "repeat-start" : "normal";
            }
          }

          if (sp.startIdx < s) {
            const leftEnd = s - 1;
            for (let i = sp.startIdx; i <= leftEnd; i++) {
              const pos =
                sp.startIdx === leftEnd
                  ? "single"
                  : i === sp.startIdx
                    ? "start"
                    : i === leftEnd
                      ? "end"
                      : "middle";
              d.score.measures[i].ending = {
                numbers: sp.numbers,
                position: pos,
                openRight: false,
              };
            }
          }
          if (sp.endIdx > e) {
            const rightStart = e + 1;
            for (let i = rightStart; i <= sp.endIdx; i++) {
              const pos =
                rightStart === sp.endIdx
                  ? "single"
                  : i === rightStart
                    ? "start"
                    : i === sp.endIdx
                      ? "end"
                      : "middle";
              d.score.measures[i].ending = {
                numbers: sp.numbers,
                position: pos,
                openRight: i === sp.endIdx ? sp.openRight : false,
              };
            }
          }
        }

        for (let i = s; i <= e; i++) {
          let position: "single" | "start" | "middle" | "end" = "single";
          if (s === e) position = "single";
          else if (i === s) position = "start";
          else if (i === e) position = "end";
          else position = "middle";
          d.score.measures[i].ending = {
            numbers: label,
            position,
            openRight: i === e ? finalOpenRight : false,
          };
        }

        if (autoRepeatEnd) {
          const endM = d.score.measures[e];
          if (endM) {
            endM.repeatEnd = true;
            endM.barline = "repeat-end";
            if (!endM.repeatTimes || endM.repeatTimes < 2) endM.repeatTimes = 2;
          }
        }
      });

      set((st) => ({
        pendingVolta: null,
        selection: {
          ...st.selection,
          measureIndex: sNorm,
          endMeasureIndex: eNorm > sNorm ? eNorm : null,
        },
      }));

      if (sNorm === eNorm) {
        get().showToast(
          `已在第 ${sNorm + 1} 小节设置 ${label} 房子${autoRepeatEnd ? "（含 :||）" : ""}`,
          "success"
        );
      } else {
        get().showToast(
          `已整段框住第 ${sNorm + 1}–${eNorm + 1} 小节（共 ${eNorm - sNorm + 1} 小节）为 ${label} 房子${autoRepeatEnd ? "（末尾已加 :||）" : ""}`,
          "success"
        );
      }
    },

    applyVoltaEnding: (startIdx, numbers, span = 1, openRight = false) => {
      const endIdx = startIdx + Math.max(1, span) - 1;
      get().applyVoltaRange(startIdx, endIdx, numbers, openRight, false);
    },

    extendVoltaEnding: (index, delta) => {
      mutateProject((d) => {
        const spans = resolveVoltaSpans(d.score.measures);
        const sp = spans.find((x) => index >= x.startIdx && index <= x.endIdx);
        if (!sp) return;
        const n = d.score.measures.length;
        const newEnd = Math.max(sp.startIdx, Math.min(n - 1, sp.endIdx + delta));
        if (delta < 0 && newEnd < sp.endIdx) {
          d.score.measures[sp.endIdx].ending = null;
        }
        for (let i = sp.startIdx; i <= newEnd; i++) {
          const position = sp.startIdx === newEnd ? "single" : i === sp.startIdx ? "start" : i === newEnd ? "end" : "middle";
          d.score.measures[i].ending = {
            numbers: sp.numbers,
            position,
            openRight: i === newEnd ? sp.openRight : false,
          };
        }
      });
    },

    clearVoltaEnding: (index) => {
      mutateProject((d) => {
        const spans = resolveVoltaSpans(d.score.measures);
        const sp = spans.find((x) => index >= x.startIdx && index <= x.endIdx);
        if (sp) {
          for (let i = sp.startIdx; i <= sp.endIdx; i++) {
            d.score.measures[i].ending = null;
          }
        } else if (d.score.measures[index]) {
          d.score.measures[index].ending = null;
        }
      });
    },

    toggleMeasureSegno: (index) => {
      mutateProject((d) => {
        const m = d.score.measures[index];
        if (m) m.segno = !m.segno;
      });
    },

    toggleMeasureCoda: (index) => {
      mutateProject((d) => {
        const m = d.score.measures[index];
        if (m) m.coda = !m.coda;
      });
    },

    setMeasureNavJump: (index, jump) => {
      mutateProject((d) => {
        const m = d.score.measures[index];
        if (m) m.navJump = jump;
      });
    },

    toggleIntroParen: (index, side) => {
      mutateProject((d) => {
        const m = d.score.measures[index];
        if (!m) return;
        if (side === "start") m.introParenStart = !m.introParenStart;
        else m.introParenEnd = !m.introParenEnd;
      });
    },
  };
});
