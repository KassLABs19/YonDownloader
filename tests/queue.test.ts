// Queue lifecycle tests against a fake yt-dlp (a small Node script), so no network is needed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Job, Settings } from '../src/shared/types';
import { DownloadQueue, moveIntoPlace } from '../src/main/queue';

const isWin = process.platform === 'win32';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yon-q-'));
const out = path.join(root, 'out');
const fake = path.join(root, 'yt-dlp');

const FAKE = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2);
const url = a[a.length - 1];
if (url.includes('fail')) { console.error('ERROR: [generic] Unsupported URL: ' + url); process.exit(1); }
if (a.includes('-J')) {
  console.log(JSON.stringify({ title: 'Clip ' + url.split('/').pop(), extractor_key: 'Fake', duration: 30,
    formats: [{ height: 1080, vcodec: 'avc1' }, { height: 480, vcodec: 'avc1' }] }));
  process.exit(0);
}
const dir = a[a.indexOf('-P') + 1];
const ext = a.includes('-x') ? 'mp3' : 'mp4';
const name = 'Clip ' + url.split('/').pop() + '.' + ext;
const slow = url.includes('slow');
console.log('YONS|0|0|137+140|Clip');
// video stream, then audio stream, like YouTube
for (const p of [25, 50, 100, 100]) console.log('YONP|' + p + '|100|NA|1000|1|NA|NA');
for (const p of [50, 100]) console.log('YONP|' + p + '|100|NA|1000|1|NA|NA');
// "ffmpeg processing" takes a while for slow links
setTimeout(() => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), 'data');
  console.log('YONF|' + path.join(dir, name));
}, slow ? 1500 : 0);
`;

const settings: Settings = {
  outputDir: out, format: '720', playlist: false, cookies: 'none', concurrency: 2, closeToTray: true,
  reviewBeforeDownload: true, watchClipboard: false, embedSubs: false, subLangs: 'en.*', embedThumbnail: false,
  embedMetadata: false, preciseClips: false,
  rateLimit: '', filenamePreset: 'smart', customTemplate: '', autoUpdateYtdlp: false, lastYtdlpCheck: 0,
};

function makeQueue() {
  return new DownloadQueue({ ytdlp: () => fake, ffmpegDir: () => root, settings: () => settings, stagingDir: () => path.join(root, 'staging') });
}

function waitFor(q: DownloadQueue, pred: (jobs: Job[]) => boolean, ms = 8000): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout: ' + JSON.stringify(q.jobs.map((j) => [j.status, j.error])))), ms);
    const check = () => { if (pred(q.jobs)) { clearTimeout(t); q.off('change', check); resolve(); } };
    q.on('change', check);
    check();
  });
}

beforeAll(() => {
  fs.writeFileSync(fake, FAKE, { mode: 0o755 });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe.skipIf(isWin)('DownloadQueue', () => {
  it('analyses, waits for review, then downloads at the closest quality', async () => {
    const q = makeQueue();
    q.setReady(true);
    q.add(['https://example.com/a']);
    await waitFor(q, (j) => j[0].status === 'review');
    const job = q.jobs[0];
    expect(job.title).toBe('Clip a');
    expect(job.format).toBe('480'); // 720 wanted, 480 is the best available at or below it
    expect(q.edit(job.id, { clipStart: '0:40' })).toMatch(/past the end/);
    expect(q.startReviewed(job.id)).not.toBe('');
    q.edit(job.id, { clipStart: '0:05', clipEnd: '0:10' });
    expect(q.startReviewed(job.id)).toBe('');
    await waitFor(q, (j) => j[0].status === 'done');
    expect(fs.existsSync(path.join(out, 'Clip a.mp4'))).toBe(true);
  });

  it('a video being processed frees its slot so the next download starts', async () => {
    const before = settings.concurrency;
    settings.concurrency = 1;
    const q = makeQueue();
    const seen: string[] = [];
    q.on('change', () => {
      const [a, b] = q.jobs;
      if (a?.status === 'downloading') seen.push(`a:${a.streamIndex}/${a.streams}`);
      if (a?.status === 'processing' && b && ['starting', 'downloading'].includes(b.status)) seen.push('overlap');
    });
    q.setReady(true);
    q.add(['https://example.com/slow1', 'https://example.com/slow2'], true);
    await waitFor(q, (j) => j.every((x) => x.status === 'done'), 10000);
    settings.concurrency = before;
    expect(seen).toContain('overlap');
    expect(seen.some((x) => x.startsWith('a:1/2'))).toBe(true); // second stream (audio) was reported
  });

  it('quick adds skip review', async () => {
    const q = makeQueue();
    q.setReady(true);
    q.add(['https://example.com/b'], true);
    await waitFor(q, (j) => j[0].status === 'done');
  });

  it('mp3 jobs never touch an existing video with the same name', async () => {
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'Clip c.mp4'), 'my video');
    fs.writeFileSync(path.join(out, 'Clip c.mp3'), 'older mp3');
    const q = makeQueue();
    q.setReady(true);
    settings.format = 'mp3';
    q.add(['https://example.com/c'], true);
    settings.format = '720';
    await waitFor(q, (j) => j[0].status === 'done');
    expect(fs.readFileSync(path.join(out, 'Clip c.mp4'), 'utf8')).toBe('my video');
    expect(fs.readFileSync(path.join(out, 'Clip c.mp3'), 'utf8')).toBe('older mp3');
    expect(q.jobs[0].files[0]).toBe(path.join(out, 'Clip c (2).mp3'));
  });

  it('reports errors in plain language and can retry', async () => {
    const q = makeQueue();
    q.setReady(true);
    q.add(['https://example.com/fail'], true);
    await waitFor(q, (j) => j[0].status === 'error');
    expect(q.jobs[0].error).toMatch(/isn't supported/);
    q.retry(q.jobs[0].id);
    expect(q.jobs[0].status).toBe('analyzing');
    await waitFor(q, (j) => j[0].status === 'error');
  });

  it('history: clear finished archives, redownload re-queues, serialize/load restores', async () => {
    const q = makeQueue();
    q.setReady(true);
    q.add(['https://example.com/d'], true);
    await waitFor(q, (j) => j[0].status === 'done');
    q.clearFinished();
    expect(q.jobs[0].archived).toBe(true);
    q.redownload(q.jobs[0].id);
    await waitFor(q, (j) => j.length === 2 && j[1].status === 'done');

    const saved = JSON.parse(JSON.stringify(q.serialize())) as Job[];
    saved[1].status = 'downloading'; // pretend the app closed mid-download
    const q2 = makeQueue();
    q2.load(saved);
    expect(q2.jobs[1].status).toBe('queued');
    q2.clearHistory();
    expect(q2.jobs.map((j) => j.status)).toEqual(['queued']); // only finished jobs are history
  });
});

describe('moveIntoPlace', () => {
  it('keeps playlist subfolders and avoids overwriting', () => {
    const stage = path.join(root, 'stage2');
    const dest = path.join(root, 'dest2');
    fs.mkdirSync(path.join(stage, 'List'), { recursive: true });
    fs.mkdirSync(path.join(dest, 'List'), { recursive: true });
    fs.writeFileSync(path.join(stage, 'List', '001 - a.mp3'), 'new');
    fs.writeFileSync(path.join(dest, 'List', '001 - a.mp3'), 'old');
    const moved = moveIntoPlace(stage, path.join(stage, 'List', '001 - a.mp3'), dest);
    expect(moved).toBe(path.join(dest, 'List', '001 - a (2).mp3'));
    expect(fs.readFileSync(path.join(dest, 'List', '001 - a.mp3'), 'utf8')).toBe('old');
  });
});
