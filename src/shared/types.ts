// Types shared between the Electron main process, the preload bridge and the React UI.

/** 'best', 'mp3', or a maximum video height such as '1080'. */
export type FormatChoice = string;

export type CookieBrowser = 'none' | 'firefox' | 'chrome' | 'edge' | 'brave' | 'opera' | 'vivaldi';

export type FilenamePreset = 'smart' | 'title' | 'title_id' | 'uploader_title' | 'date_title' | 'custom';

export type RateLimit = '' | '500K' | '1M' | '2M' | '5M' | '10M';

export interface Settings {
  outputDir: string;
  format: FormatChoice;
  playlist: boolean;
  cookies: CookieBrowser;
  concurrency: number;
  closeToTray: boolean;
  /** Show a review card (thumbnail, qualities, clip) before each download starts. */
  reviewBeforeDownload: boolean;
  watchClipboard: boolean;
  embedSubs: boolean;
  subLangs: string;
  embedThumbnail: boolean;
  /** title/channel/date tags in videos (MP3s always get them) */
  embedMetadata: boolean;
  /** frame-exact clip cuts (re-encodes, slower) vs fast keyframe cuts */
  preciseClips: boolean;
  rateLimit: RateLimit;
  filenamePreset: FilenamePreset;
  customTemplate: string;
  autoUpdateYtdlp: boolean;
  /** internal: last automatic yt-dlp update check (ms since epoch) */
  lastYtdlpCheck: number;
}

export type JobStatus =
  | 'analyzing'
  | 'review'
  | 'queued'
  | 'starting'
  | 'downloading'
  | 'processing'
  | 'done'
  | 'error'
  | 'cancelled';

/** What yt-dlp reported about a link before downloading it. */
export interface MediaInfo {
  title: string;
  thumbnail: string;
  duration: number; // seconds, 0 unknown
  uploader: string;
  extractor: string;
  /** distinct video heights available, highest first */
  heights: number[];
  isPlaylist: boolean;
  playlistTitle: string;
  entryCount: number;
}

export interface Job {
  id: string;
  url: string;
  title: string;
  format: FormatChoice;
  playlist: boolean;
  /** clip range as typed by the user, e.g. "1:20" – "2:05"; empty = whole video */
  clipStart: string;
  clipEnd: string;
  info: MediaInfo | null;
  /** go straight to the queue after analysis, skipping the review card */
  skipReview: boolean;
  status: JobStatus;
  /** 0–100 for the current item */
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  speed: number; // bytes/sec
  eta: number; // seconds, -1 unknown
  /** streams in the current item (2 = video then audio) and which one is downloading */
  streams: number;
  streamIndex: number;
  playlistIndex: number; // 0 if not a playlist
  playlistCount: number;
  completedItems: number;
  files: string[];
  error: string;
  addedAt: number;
  finishedAt: number;
  /** hidden from the Queue tab (still listed in History) */
  archived: boolean;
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

export type AppUpdatePhase = 'none' | 'available' | 'downloading' | 'ready' | 'error';

export interface AppUpdateState {
  phase: AppUpdatePhase;
  version: string;
  percent: number;
  /** release page, for portable (zip) installs that can't self-update */
  url: string;
  /** true when installed with the Setup.exe (can self-update) */
  installed: boolean;
}

export interface AppState {
  appVersion: string;
  settings: Settings;
  jobs: Job[];
  tools: ToolsState;
  update: AppUpdateState;
}

export interface JobPatch {
  format?: FormatChoice;
  clipStart?: string;
  clipEnd?: string;
}

export interface YonApi {
  getState(): Promise<AppState>;
  onState(cb: (s: AppState) => void): () => void;
  addUrls(text: string): Promise<number>;
  updateSettings(patch: Partial<Settings>): Promise<void>;
  chooseFolder(): Promise<void>;
  openFolder(): Promise<void>;
  editJob(id: string, patch: JobPatch): Promise<string>;
  startJob(id: string): Promise<string>;
  startAllReview(): Promise<void>;
  cancel(id: string): Promise<void>;
  retry(id: string): Promise<void>;
  redownload(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  clearFinished(): Promise<void>;
  clearHistory(): Promise<void>;
  showFile(id: string): Promise<void>;
  updateYtdlp(): Promise<void>;
  retrySetup(): Promise<void>;
  pasteFromClipboard(): Promise<string>;
  installAppUpdate(): Promise<void>;
  openUrl(url: string): Promise<void>;
}
