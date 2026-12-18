// The download queue: runs yt-dlp processes, tracks progress and enforces the concurrency limit.

import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import readline from 'node:readline';
import type { Job, Settings } from '../shared/types';
import { buildArgs, friendlyError, parseLine } from './ytdlp';

export interface QueueDeps {
  ytdlp: () => string;
  ffmpegDir: () => string;
  settings: () => Settings;
}

let counter = 0;
const newId = () => `${Date.now().toString(36)}-${(counter++).toString(36)}`;

export class DownloadQueue extends EventEmitter {
  jobs: Job[] = [];
  private procs = new Map<string, ChildProcess>();
  private cancelled = new Set<string>();
  private paused = true; // stays paused until the tools are ready

  constructor(private deps: QueueDeps) {
    super();
  }

  private changed() {
    this.emit('change');
  }

  setReady(ready: boolean) {
    this.paused = !ready;
    if (ready) this.pump();
  }

  add(urls: string[]): number {
    const s = this.deps.settings();
    for (const url of urls) {
      this.jobs.push({
        id: newId(),
        url,
        title: url,
        format: s.format,
        playlist: s.playlist,
        status: 'queued',
        percent: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        speed: 0,
        eta: -1,
        playlistIndex: 0,
        playlistCount: 0,
        completedItems: 0,
        files: [],
        error: '',
        addedAt: Date.now(),
      });
    }
    this.changed();
    this.pump();
    return urls.length;
  }

  private running(): number {
    return this.jobs.filter((j) => j.status === 'starting' || j.status === 'downloading' || j.status === 'processing').length;
  }

  pump() {
    if (this.paused) return;
    const limit = Math.max(1, Math.min(4, this.deps.settings().concurrency));
    while (this.running() < limit) {
      const next = this.jobs.find((j) => j.status === 'queued');
      if (!next) break;
      this.start(next);
    }
  }

  private start(job: Job) {
    const s = this.deps.settings();
    job.status = 'starting';
    job.error = '';
    job.percent = 0;
    this.cancelled.delete(job.id);

    const args = buildArgs({
      url: job.url,
      outputDir: s.outputDir,
      format: job.format,
      playlist: job.playlist,
      cookies: s.cookies,
      ffmpegDir: this.deps.ffmpegDir(),
    });

    let proc: ChildProcess;
    try {
      proc = spawn(this.deps.ytdlp(), args, {
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
        detached: process.platform !== 'win32', // own process group so we can kill ffmpeg too
      });
    } catch (e) {
      job.status = 'error';
      job.error = String(e);
      this.changed();
      return;
    }
    this.procs.set(job.id, proc);

    const errors: string[] = [];
    const tail: string[] = [];
    let lastEmit = 0;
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
          job.title = p.title;
          job.status = 'downloading';
          job.percent = 0;
          this.changed();
          break;
        case 'progress':
          // 100% with no saved file yet means ffmpeg is merging/converting
          job.status = p.percent >= 100 ? 'processing' : 'downloading';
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

    proc.on('error', (e) => {
      errors.push(`Could not start yt-dlp: ${e.message}`);
    });

    proc.on('close', (code) => {
      this.procs.delete(job.id);
      if (this.cancelled.has(job.id)) {
        job.status = 'cancelled';
      } else if (code === 0 || (job.playlist && job.files.length > 0)) {
        job.status = 'done';
        job.percent = 100;
        job.completedItems = Math.max(job.completedItems, job.files.length);
        if (job.playlist && errors.length) job.error = `${errors.length} item(s) failed:\n` + errors.slice(0, 3).join('\n');
      } else {
        job.status = 'error';
        const msg = errors[errors.length - 1] || tail[tail.length - 1] || `yt-dlp exited with code ${code}`;
        job.error = friendlyError(msg);
      }
      job.speed = 0;
      job.eta = -1;
      this.changed();
      this.pump();
    });

    this.changed();
  }

  cancel(id: string) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return;
    if (job.status === 'queued') {
      job.status = 'cancelled';
      this.changed();
      return;
    }
    const proc = this.procs.get(id);
    if (!proc || proc.pid === undefined) return;
    this.cancelled.add(id);
    killTree(proc.pid);
  }

  retry(id: string) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job || this.procs.has(id)) return;
    const s = this.deps.settings();
    Object.assign(job, {
      status: 'queued', error: '', percent: 0, files: [], completedItems: 0,
      playlistIndex: 0, playlistCount: 0, downloadedBytes: 0, totalBytes: 0,
      // a retry picks up the current Format/Playlist choices, so switching to e.g. 720p then Retry works
      format: s.format, playlist: s.playlist,
    });
    this.changed();
    this.pump();
  }

  remove(id: string) {
    if (this.procs.has(id)) this.cancel(id);
    this.jobs = this.jobs.filter((j) => j.id !== id);
    this.changed();
  }

  clearFinished() {
    this.jobs = this.jobs.filter((j) => !['done', 'error', 'cancelled'].includes(j.status));
    this.changed();
  }

  firstFile(id: string): string | null {
    const job = this.jobs.find((j) => j.id === id);
    if (!job || !job.files.length) return null;
    return path.normalize(job.files[job.files.length - 1]);
  }

  killAll() {
    for (const [id, p] of this.procs) {
      this.cancelled.add(id);
      if (p.pid !== undefined) killTree(p.pid);
    }
  }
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
