// Types shared between the Electron main process, the preload bridge and the React UI.

export type FormatChoice = 'best' | '2160' | '1440' | '1080' | '720' | '480' | 'mp3';

export type CookieBrowser = 'none' | 'firefox' | 'chrome' | 'edge' | 'brave' | 'opera' | 'vivaldi';

export interface Settings {
  outputDir: string;
  format: FormatChoice;
  playlist: boolean;
  cookies: CookieBrowser;
  concurrency: number;
  closeToTray: boolean;
}

export type JobStatus =
  | 'queued'
  | 'starting'
  | 'downloading'
  | 'processing'
  | 'done'
  | 'error'
  | 'cancelled';

export interface Job {
  id: string;
  url: string;
  title: string;
  format: FormatChoice;
  playlist: boolean;
  status: JobStatus;
  /** 0–100 for the current item */
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  speed: number; // bytes/sec
  eta: number; // seconds, -1 unknown
  playlistIndex: number; // 0 if not a playlist
  playlistCount: number;
  completedItems: number;
  files: string[];
  error: string;
  addedAt: number;
}

export type ToolsPhase = 'checking' | 'downloading' | 'ready' | 'error' | 'updating';

export interface ToolsState {
  phase: ToolsPhase;
  message: string;
  /** 0–100 progress of the current setup step, -1 when unknown */
  percent: number;
  ytdlpVersion: string;
  hotkeyOk: boolean;
}

export interface AppState {
  settings: Settings;
  jobs: Job[];
  tools: ToolsState;
}

export interface YonApi {
  getState(): Promise<AppState>;
  onState(cb: (s: AppState) => void): () => void;
  addUrls(text: string): Promise<number>;
  updateSettings(patch: Partial<Settings>): Promise<void>;
  chooseFolder(): Promise<void>;
  openFolder(): Promise<void>;
  cancel(id: string): Promise<void>;
  retry(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  clearFinished(): Promise<void>;
  showFile(id: string): Promise<void>;
  updateYtdlp(): Promise<void>;
  retrySetup(): Promise<void>;
  pasteFromClipboard(): Promise<string>;
}
