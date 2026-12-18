// Downloads and updates the yt-dlp and ffmpeg binaries the app depends on.
// They live in %APPDATA%\YonDownloader\bin so the app folder can stay read-only.

import { app, net } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const isWin = process.platform === 'win32';

const URLS = {
  ytdlp: isWin
    ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'
    : 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp',
  ffmpegZip: 'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
};

export function binDir(): string {
  // YON_BIN_DIR lets tests point at fake/local binaries.
  return process.env.YON_BIN_DIR || path.join(app.getPath('userData'), 'bin');
}

export function ytdlpPath(): string {
  return path.join(binDir(), isWin ? 'yt-dlp.exe' : 'yt-dlp');
}

export function ffmpegPath(): string {
  return path.join(binDir(), isWin ? 'ffmpeg.exe' : 'ffmpeg');
}

export function toolsPresent(): { ytdlp: boolean; ffmpeg: boolean } {
  return { ytdlp: fs.existsSync(ytdlpPath()), ffmpeg: fs.existsSync(ffmpegPath()) };
}

type Progress = (percent: number, receivedMB: number) => void;

async function downloadFile(url: string, dest: string, onProgress: Progress): Promise<void> {
  const res = await net.fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${url}`);
  const total = Number(res.headers.get('content-length') || 0);
  const tmp = dest + '.part';
  const out = fs.createWriteStream(tmp);
  const reader = res.body.getReader();
  let received = 0;
  let lastEmit = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (!out.write(Buffer.from(value))) await new Promise<void>((r) => out.once('drain', () => r()));
      const now = Date.now();
      if (now - lastEmit > 200) {
        lastEmit = now;
        onProgress(total ? (received / total) * 100 : -1, received / 1048576);
      }
    }
  } finally {
    await new Promise<void>((r) => out.end(() => r()));
  }
  if (total && received < total) throw new Error('Download was interrupted. Check your connection and retry.');
  fs.renameSync(tmp, dest);
}

function run(cmd: string, args: string[], timeoutMs = 0): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    let out = '';
    const p = spawn(cmd, args, { windowsHide: true });
    const timer = timeoutMs ? setTimeout(() => { out += '\nTimed out'; p.kill(); }, timeoutMs) : null;
    p.on('close', () => timer && clearTimeout(timer));
    p.stdout.on('data', (d) => (out += d.toString()));
    p.stderr.on('data', (d) => (out += d.toString()));
    p.on('error', (e) => resolve({ code: -1, out: String(e) }));
    p.on('close', (code) => resolve({ code: code ?? -1, out }));
  });
}

/** Windows 10+ ships tar.exe which unpacks zip files; PowerShell is the fallback. */
async function unzip(zip: string, destDir: string): Promise<void> {
  fs.mkdirSync(destDir, { recursive: true });
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  if (fs.existsSync(tar)) {
    const r = await run(tar, ['-xf', zip, '-C', destDir]);
    if (r.code === 0) return;
  }
  const ps = await run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`,
  ]);
  if (ps.code !== 0) throw new Error('Could not unpack ffmpeg: ' + ps.out.slice(0, 300));
}

function findFile(dir: string, name: string): string | null {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = findFile(p, name);
      if (hit) return hit;
    } else if (entry.name.toLowerCase() === name) return p;
  }
  return null;
}

export async function installYtdlp(onProgress: Progress): Promise<void> {
  fs.mkdirSync(binDir(), { recursive: true });
  await downloadFile(URLS.ytdlp, ytdlpPath(), onProgress);
  if (!isWin) fs.chmodSync(ytdlpPath(), 0o755);
}

export async function installFfmpeg(onProgress: Progress): Promise<void> {
  if (!isWin) throw new Error('Automatic ffmpeg install is only supported on Windows. Install ffmpeg yourself and put it in ' + binDir());
  fs.mkdirSync(binDir(), { recursive: true });
  const zip = path.join(app.getPath('temp'), `yon-ffmpeg-${Date.now()}.zip`);
  const tmpDir = path.join(app.getPath('temp'), `yon-ffmpeg-${Date.now()}`);
  try {
    await downloadFile(URLS.ffmpegZip, zip, onProgress);
    onProgress(-1, 0);
    await unzip(zip, tmpDir);
    for (const exe of ['ffmpeg.exe', 'ffprobe.exe']) {
      const found = findFile(tmpDir, exe);
      if (!found) throw new Error(`${exe} not found in the ffmpeg download`);
      fs.copyFileSync(found, path.join(binDir(), exe));
    }
  } finally {
    fs.rmSync(zip, { force: true });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function ytdlpVersion(): Promise<string> {
  const r = await run(ytdlpPath(), ['--version'], 30_000);
  return r.code === 0 ? r.out.trim().split(/\r?\n/)[0] : '';
}

/** Self-update via yt-dlp's own updater; returns its output. */
export async function updateYtdlp(): Promise<string> {
  // pip-installed or packaged yt-dlp builds can't self-update; that's not an error worth showing
  if (!fs.existsSync(ytdlpPath())) throw new Error('yt-dlp is not installed');
  const r = await run(ytdlpPath(), ['-U'], 120_000);
  if (r.code !== 0) throw new Error(r.out.trim().split(/\r?\n/).pop() || 'Update failed');
  return r.out;
}
