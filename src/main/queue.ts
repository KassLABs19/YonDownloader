// The download queue: analyses links, runs yt-dlp, tracks progress and enforces the concurrency limit.
// Job lifecycle: analyzing → review (optional) → queued → starting → downloading ⇄ processing → done | error | cancelled

import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import type { Job, JobPatch, Settings } from '../shared/types';
import {
  analyzeArgs, buildArgs, friendlyError, parseInfo, parseLine, qualityOptions, resolveFormat, validateClip,
} from './ytdlp';

export interface QueueDeps {
  ytdlp: () => string;
  ffmpegDir: () => string;
  settings: () => Settings;
  /** scratch folder for MP3 jobs (see start()) */
  stagingDir: () => string;
}

const ACTIVE = new Set(['starting', 'downloading', 'processing']);
const FINISHED = new Set(['done', 'error', 'cancelled']);
const MAX_ANALYZE = 3;
const HISTORY_LIMIT = 500;

let counter = 0;
const newId = () => `${Date.now().toString(36)}-${(counter++).toString(36)}`;

const env = () => ({ ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' });

export class DownloadQueue extends EventEmitter {
  jobs: Job[] = [];
  private procs = new Map<string, ChildProcess>();
  private analyzers = new Map<string, ChildProcess>();
  private cancelled = new Set<string>();
  private paused = true; // stays paused until the tools are ready

  constructor(private deps: QueueDeps) {
    super();
  }

  private changed() {
    this.emit('change');
  }

  /** Restore saved jobs; anything that was mid-download goes back into the queue. */
  load(saved: Job[]) {
    this.jobs = saved.map((j) => {
      const job: Job = { ...blankJob(j.url), ...j };
      if (ACTIVE.has(job.status)) Object.assign(job, { status: 'queued', percent: 0, speed: 0, eta: -1 });
      if (job.status === 'analyzing') job.status = job.info ? (job.skipReview ? 'queued' : 'review') : 'analyzing';
      return job;
    });
    this.changed();
  }

  /** Jobs worth saving to disk (trims old history). */
  serialize(): Job[] {
    const finished = this.jobs.filter((j) => FINISHED.has(j.status));
    const drop = new Set(finished.slice(0, Math.max(0, finished.length - HISTORY_LIMIT)).map((j) => j.id));
    return this.jobs.filter((j) => !drop.has(j.id));
  }

  setReady(ready: boolean) {
    this.paused = !ready;
    if (ready) this.pump();
  }

  /** Add links. quick=true skips the review card (hotkey / tray / clipboard). */
  add(urls: string[], quick = false): number {
    const s = this.deps.settings();
    for (const url of urls) {
      this.jobs.push({ ...blankJob(url), format: s.format, playlist: s.playlist, skipReview: quick || !s.reviewBeforeDownload });
    }
    this.changed();
    this.pump();
    return urls.length;
  }

  /**
   * Jobs using a download slot. A single video that has finished downloading and is only being
   * processed (merged/converted by ffmpeg) frees its slot so the next download can start meanwhile.
   * Playlists keep their slot because they go on to download the next item.
   */
  private running(): number {
    return this.jobs.filter((j) => j.status === 'starting' || j.status === 'downloading' || (j.status === 'processing' && j.playlist)).length;
  }

  pump() {
    if (this.paused) return;
    // analysis runs alongside downloads
    for (const j of this.jobs) {
      if (this.analyzers.size >= MAX_ANALYZE) break;
      if (j.status === 'analyzing' && !this.analyzers.has(j.id)) this.analyze(j);
    }
    const limit = Math.max(1, Math.min(4, this.deps.settings().concurrency));
    while (this.running() < limit) {
      const next = this.jobs.find((j) => j.status === 'queued');
      if (!next) break;
      this.start(next);
    }
  }

  // ------------------------------------------------------------ analysis

  private analyze(job: Job) {
    const s = this.deps.settings();
    let out = '';
    let err = '';
    let proc: ChildProcess;
    try {
      proc = spawn(this.deps.ytdlp(), analyzeArgs(job.url, { cookies: s.cookies, playlist: job.playlist }), { windowsHide: true, env: env() });
    } catch (e) {
      return this.fail(job, String(e));
    }
    this.analyzers.set(job.id, proc);
    proc.stdout!.on('data', (d) => (out += d.toString()));
    proc.stderr!.on('data', (d) => (err += d.toString()));
    proc.on('error', (e) => (err += `Could not start yt-dlp: ${e.message}`));
    proc.on('close', (code) => {
      this.analyzers.delete(job.id);
      if (job.status !== 'analyzing') return this.pump(); // removed or cancelled meanwhile
      try {
        if (code !== 0) throw new Error(lastError(err) || `yt-dlp exited with code ${code}`);
        const info = parseInfo(out);
        job.info = info;
        job.title = info.isPlaylist ? `${info.playlistTitle || info.title} (${info.entryCount} videos)` : info.title || job.url;
        job.format = resolveFormat(job.format, info);
        if (info.isPlaylist) job.clipStart = job.clipEnd = '';
        job.status = job.skipReview ? 'queued' : 'review';
      } catch (e) {
        this.fail(job, e instanceof Error ? e.message : String(e));
      }
      this.changed();
      this.pump();
    });
  }

  private fail(job: Job, msg: string) {
    job.status = 'error';
    job.error = friendlyError(msg);
    job.finishedAt = Date.now();
    this.changed();
  }

  // ------------------------------------------------------------ review

  /** Change quality/clip while a job is waiting. Returns an error message or ''. */
  edit(id: string, patch: JobPatch): string {
    const job = this.jobs.find((j) => j.id === id);
    if (!job || !['review', 'queued', 'error', 'cancelled'].includes(job.status)) return '';
    if (patch.format !== undefined && qualityOptions(job.info).some((o) => o.value === patch.format)) job.format = patch.format;
    if (patch.clipStart !== undefined) job.clipStart = patch.clipStart.slice(0, 12);
    if (patch.clipEnd !== undefined) job.clipEnd = patch.clipEnd.slice(0, 12);
    this.changed();
    return validateClip(job.clipStart, job.clipEnd, job.info?.duration ?? 0);
  }

  /** Move a reviewed job into the download queue. */
  startReviewed(id: string): string {
    const job = this.jobs.find((j) => j.id === id);
    if (!job || job.status !== 'review') return '';
    const problem = validateClip(job.clipStart, job.clipEnd, job.info?.duration ?? 0);
    if (problem) return problem;
    job.status = 'queued';
    this.changed();
    this.pump();
    return '';
  }

  startAllReviewed() {
    for (const j of this.jobs) {
      if (j.status === 'review' && !validateClip(j.clipStart, j.clipEnd, j.info?.duration ?? 0)) j.status = 'queued';
    }
    this.changed();
    this.pump();
  }

  // ------------------------------------------------------------ download

  private start(job: Job) {
    const s = this.deps.settings();
    Object.assign(job, { status: 'starting', error: '', percent: 0, files: [], completedItems: 0 });
    this.cancelled.delete(job.id);

    // MP3 jobs download the source video first and delete it after converting. If a video with
    // the same name already sits in the download folder, yt-dlp would treat it as that source and
    // delete it. So MP3 jobs work in their own scratch folder and the result is moved in afterwards.
    const staging = job.format === 'mp3' ? path.join(this.deps.stagingDir(), job.id) : '';
    if (staging) {
      fs.rmSync(staging, { recursive: true, force: true });
      fs.mkdirSync(staging, { recursive: true });
    }

    const args = buildArgs({
      url: job.url,
      outputDir: staging || s.outputDir,
      format: job.format,
      playlist: job.playlist,
      cookies: s.cookies,
      ffmpegDir: this.deps.ffmpegDir(),
      clipStart: job.clipStart,
      clipEnd: job.clipEnd,
      info: job.info,
      embedSubs: s.embedSubs,
      subLangs: s.subLangs,
      embedThumbnail: s.embedThumbnail,
      rateLimit: s.rateLimit,
      embedMetadata: s.embedMetadata,
      preciseClips: s.preciseClips,
      filenamePreset: s.filenamePreset,
      customTemplate: s.customTemplate,
    });

    let proc: ChildProcess;
    try {
      proc = spawn(this.deps.ytdlp(), args, {
        windowsHide: true,
        env: env(),
        detached: process.platform !== 'win32', // own process group so ffmpeg can be killed too
      });
    } catch (e) {
      return this.fail(job, String(e));
    }
    this.procs.set(job.id, proc);

    const errors: string[] = [];
    const tail: string[] = [];
    let lastEmit = 0;
    let lastPct = 0;
    const throttled = () => {
      const now = Date.now();
      if (now - lastEmit > 250) {
        lastEmit = now;
        this.changed();
      }
    };

    const onLine = (raw: string) => {
      const p = parseLine(raw);
      switch (p.kind) {
        case 'start':
          job.playlistIndex = p.index;
          job.playlistCount = p.count;
          if (p.count <= 1 && p.title) job.title = p.title;
          job.status = 'downloading';
          job.percent = 0;
          job.streams = p.streams;
          job.streamIndex = 0;
          lastPct = 0;
          this.changed();
          break;
        case 'progress':
          if (p.percent >= 100 && lastPct < 100) {
            // one stream finished (e.g. the video); the next one (audio) starts from 0%
            job.streamIndex++;
            if (job.streamIndex >= job.streams) {
              job.status = 'processing'; // everything downloaded; ffmpeg takes over
              job.percent = 100;
              lastPct = 100;
              this.changed();
              this.pump(); // free the slot for the next download right away
              break;
            }
            job.status = 'downloading';
            job.percent = 0;
            lastPct = 100; // ignore repeated 100% lines for the stream that just finished
            this.changed(); // show "Downloading audio" straight away
            break;
          }
          if (p.percent >= 0) lastPct = p.percent;
          if (job.status === 'processing' && p.percent >= 100) break;
          job.status = 'downloading';
          if (p.percent >= 0) job.percent = p.percent;
          job.downloadedBytes = p.downloaded;
          job.totalBytes = p.total;
          job.speed = p.speed;
          job.eta = p.eta;
          throttled();
          break;
        case 'postprocess':
          job.status = 'processing';
          job.percent = 100;
          throttled();
          break;
        case 'file':
          job.files.push(p.path);
          job.completedItems = job.files.length;
          this.changed();
          break;
        case 'error':
          errors.push(p.text);
          break;
        case 'other':
          if (p.text) {
            tail.push(p.text);
            if (tail.length > 5) tail.shift();
          }
          break;
      }
    };

    readline.createInterface({ input: proc.stdout! }).on('line', onLine);
    readline.createInterface({ input: proc.stderr! }).on('line', onLine);
    proc.on('error', (e) => errors.push(`Could not start yt-dlp: ${e.message}`));

    proc.on('close', (code) => {
      this.procs.delete(job.id);
      if (staging) {
        job.files = job.files.map((f) => moveIntoPlace(staging, f, s.outputDir));
        fs.rmSync(staging, { recursive: true, force: true });
      }
      if (this.cancelled.has(job.id)) {
        job.status = 'cancelled';
      } else if (code === 0 || (job.playlist && job.files.length > 0)) {
        job.status = 'done';
        job.percent = 100;
        job.completedItems = Math.max(job.completedItems, job.files.length);
        if (job.playlist && errors.length) job.error = `${errors.length} item(s) failed:\n` + errors.slice(0, 3).join('\n');
      } else {
        job.status = 'error';
        job.error = friendlyError(errors[errors.length - 1] || tail[tail.length - 1] || `yt-dlp exited with code ${code}`);
      }
      job.finishedAt = Date.now();
      job.speed = 0;
      job.eta = -1;
      this.changed();
      this.pump();
    });

    this.changed();
  }

  // ------------------------------------------------------------ controls

  cancel(id: string) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return;
    if (['queued', 'review', 'analyzing'].includes(job.status)) {
      const a = this.analyzers.get(id);
      if (a?.pid !== undefined) killTree(a.pid);
      job.status = 'cancelled';
      job.finishedAt = Date.now();
      this.changed();
      return;
    }
    const proc = this.procs.get(id);
    if (!proc || proc.pid === undefined) return;
    this.cancelled.add(id);
    killTree(proc.pid);
  }

  /** Try a failed/cancelled job again. Picks up the current Playlist setting. */
  retry(id: string) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job || this.procs.has(id) || this.analyzers.has(id)) return;
    const s = this.deps.settings();
    const playlistChanged = job.playlist !== s.playlist;
    Object.assign(job, {
      error: '', percent: 0, files: [], completedItems: 0, playlistIndex: 0, playlistCount: 0,
      downloadedBytes: 0, totalBytes: 0, finishedAt: 0, archived: false, playlist: s.playlist,
    });
    if (!job.info || playlistChanged) {
      job.info = null;
      job.status = 'analyzing';
    } else {
      job.status = 'queued';
    }
    this.changed();
    this.pump();
  }

  /** Download a finished job again as a new entry (same link, quality and clip). */
  redownload(id: string) {
    const old = this.jobs.find((j) => j.id === id);
    if (!old) return;
    this.jobs.push({
      ...blankJob(old.url),
      title: old.title,
      info: old.info,
      format: old.format,
      playlist: old.playlist,
      clipStart: old.clipStart,
      clipEnd: old.clipEnd,
      skipReview: true,
      status: old.info ? 'queued' : 'analyzing',
    });
    this.changed();
    this.pump();
  }

  remove(id: string) {
    if (this.procs.has(id) || this.analyzers.has(id)) this.cancel(id);
    this.jobs = this.jobs.filter((j) => j.id !== id);
    this.changed();
  }

  /** Hide finished jobs from the Queue tab; they stay in History. */
  clearFinished() {
    for (const j of this.jobs) if (FINISHED.has(j.status)) j.archived = true;
    this.changed();
  }

  clearHistory() {
    this.jobs = this.jobs.filter((j) => !FINISHED.has(j.status));
    this.changed();
  }

  lastFile(id: string): string | null {
    const job = this.jobs.find((j) => j.id === id);
    if (!job || !job.files.length) return null;
    return path.normalize(job.files[job.files.length - 1]);
  }

  hasActive(): boolean {
    return this.running() > 0 || this.analyzers.size > 0;
  }

  killAll() {
    for (const [id, p] of this.procs) {
      this.cancelled.add(id);
      if (p.pid !== undefined) killTree(p.pid);
    }
    for (const p of this.analyzers.values()) if (p.pid !== undefined) killTree(p.pid);
  }
}

export function blankJob(url: string): Job {
  return {
    id: newId(),
    url,
    title: url,
    format: 'best',
    playlist: false,
    clipStart: '',
    clipEnd: '',
    info: null,
    skipReview: false,
    status: 'analyzing',
    percent: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    speed: 0,
    eta: -1,
    streams: 1,
    streamIndex: 0,
    playlistIndex: 0,
    playlistCount: 0,
    completedItems: 0,
    files: [],
    error: '',
    addedAt: Date.now(),
    finishedAt: 0,
    archived: false,
  };
}

/** Move a finished file from a scratch folder into the download folder without overwriting anything. */
export function moveIntoPlace(stagingRoot: string, file: string, outputDir: string): string {
  try {
    if (!fs.existsSync(file)) return file;
    const rel = path.relative(stagingRoot, file);
    let dest = path.join(outputDir, rel.startsWith('..') ? path.basename(file) : rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const ext = path.extname(dest);
    const base = dest.slice(0, dest.length - ext.length);
    for (let n = 2; fs.existsSync(dest); n++) dest = `${base} (${n})${ext}`;
    try {
      fs.renameSync(file, dest);
    } catch {
      fs.copyFileSync(file, dest); // different drive
      fs.rmSync(file, { force: true });
    }
    return dest;
  } catch {
    return file;
  }
}

function lastError(stderr: string): string {
  const lines = stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const err = [...lines].reverse().find((l) => /^ERROR:/i.test(l));
  return (err || lines[lines.length - 1] || '').replace(/^ERROR:\s*/i, '');
}

function killTree(pid: number) {
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
  } else {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
    }
  }
}
