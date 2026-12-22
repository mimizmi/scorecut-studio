export type UpdaterStatus =
  | "idle"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "downloaded"
  | "error";

export interface UpdaterState {
  version: string;
  status: UpdaterStatus;
  latestVersion: string | null;
  releaseNotes: string;
  releaseUrl: string;
  progress: number;
  bytesPerSecond: number;
  transferred: number;
  total: number;
  error: string | null;
  isPackaged: boolean;
  checkedAt: string | null;
}

export interface ScoreCutUpdaterBridge {
  isDesktop: boolean;
  getState: () => Promise<UpdaterState>;
  check: () => Promise<UpdaterState>;
  download: () => Promise<UpdaterState>;
  install: () => Promise<boolean>;
  openReleases: () => Promise<boolean>;
  onState: (listener: (state: UpdaterState) => void) => () => void;
}

declare global {
  interface Window {
    scorecutUpdater?: ScoreCutUpdaterBridge;
  }
}

export {};
