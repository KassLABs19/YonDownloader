// Pure helpers: build yt-dlp arguments and parse its machine-readable output.
// Kept free of Electron imports so they can be unit-tested with plain Node.

import type { CookieBrowser, FormatChoice } from '../shared/types';

/** Markers we ask yt-dlp to print so we can parse its output reliably. */
export const MARK = {
  progress: 'YONP',
  start: 'YONS',
  file: 'YONF',
} as const;

export interface BuildArgsInput {
  url: string;
  outputDir: string;
  format: FormatChoice;
  playlist: boolean;
  cookies: CookieBrowser;
  ffmpegDir: string;
}

export function buildArgs(o: BuildArgsInput): string[] {
  const args: string[] = [
    '--newline',
    '--progress',
    '--no-colors',
    '--encoding', 'utf-8',
    '--ignore-config',
    '--no-mtime',
    '--windows-filenames',
    '--ffmpeg-location', o.ffmpegDir,
    '-P', o.outputDir,
    '-o', '%(playlist_index&{} - |)s%(title).150B [%(id)s].%(ext)s',
    '--progress-template',
    `download:${MARK.progress}|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress.fragment_index)s|%(progress.fragment_count)s`,
    '--print', `before_dl:${MARK.start}|%(playlist_index|0)s|%(n_entries|0)s|%(title)s`,
    '--print', `after_move:${MARK.file}|%(filepath)s`,
    '--retries', '10',
    '--fragment-retries', '10',
    '--concurrent-fragments', '4',
  ];

  args.push(o.playlist ? '--yes-playlist' : '--no-playlist');
  if (o.playlist) args.push('--ignore-errors'); // one bad item shouldn't kill the whole playlist

  if (o.cookies !== 'none') args.push('--cookies-from-browser', o.cookies);

  if (o.format === 'mp3') {
    args.push('-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0', '--embed-metadata');
  } else {
    // -S sorts formats: highest resolution (capped if chosen), then fps,
    // then prefer mp4/m4a so the result plays everywhere.
    const res = o.format === 'best' ? 'res' : `res:${o.format}`;
    args.push('-f', 'bv*+ba/b', '-S', `${res},fps,vcodec:h264,ext:mp4:m4a`, '--merge-output-format', 'mp4');
  }

  args.push('--', o.url);
  return args;
}

function num(s: string | undefined): number {
  if (!s || s === 'NA' || s === 'None') return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

export type ParsedLine =
  | { kind: 'progress'; downloaded: number; total: number; speed: number; eta: number; percent: number }
  | { kind: 'start'; index: number; count: number; title: string }
  | { kind: 'file'; path: string }
  | { kind: 'postprocess'; text: string }
  | { kind: 'error'; text: string }
  | { kind: 'other'; text: string };

export function parseLine(raw: string): ParsedLine {
  const line = raw.replace(/\r/g, '').trim();

  if (line.startsWith(MARK.progress + '|')) {
    const [, d, t, te, sp, eta, fi, fc] = line.split('|');
    const downloaded = num(d);
    let total = num(t);
    if (!Number.isFinite(total)) total = num(te);
    let percent = NaN;
    if (Number.isFinite(downloaded) && Number.isFinite(total) && total > 0) {
      percent = (downloaded / total) * 100;
    } else {
      const idx = num(fi);
      const cnt = num(fc);
      if (Number.isFinite(idx) && Number.isFinite(cnt) && cnt > 0) percent = (idx / cnt) * 100;
    }
    return {
      kind: 'progress',
      downloaded: Number.isFinite(downloaded) ? downloaded : 0,
      total: Number.isFinite(total) ? total : 0,
      speed: Number.isFinite(num(sp)) ? num(sp) : 0,
      eta: Number.isFinite(num(eta)) ? num(eta) : -1,
      percent: Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : -1,
    };
  }

  if (line.startsWith(MARK.start + '|')) {
    const parts = line.split('|');
    const index = num(parts[1]);
    const count = num(parts[2]);
    return {
      kind: 'start',
      index: Number.isFinite(index) ? index : 0,
      count: Number.isFinite(count) ? count : 0,
      title: parts.slice(3).join('|'),
    };
  }

  if (line.startsWith(MARK.file + '|')) {
    return { kind: 'file', path: line.slice(MARK.file.length + 1) };
  }

  if (/^ERROR:/i.test(line)) return { kind: 'error', text: line.replace(/^ERROR:\s*/i, '') };

  if (/^\[(Merger|ExtractAudio|FixupM3u8|FixupM4a|VideoConvertor|Metadata|MoveFiles|FFmpeg\w*)\]/.test(line)) {
    return { kind: 'postprocess', text: line };
  }

  return { kind: 'other', text: line };
}

/** Pull http(s) links out of arbitrary text (one per line, or mixed in with other text). */
export function extractUrls(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s"'<>]+/gi) ?? [];
  const cleaned = found.map((u) => u.replace(/[),.;\]]+$/, ''));
  return [...new Set(cleaned)];
}

/** Turn yt-dlp's error text into something a non-technical user can act on. */
export function friendlyError(msg: string): string {
  const m = msg.toLowerCase();
  if (m.includes('sign in to confirm') || m.includes('login required') || m.includes('log in') || m.includes('private'))
    return `${msg}\n→ This needs you to be logged in. Pick your browser under "Cookies" and try again (Firefox works best).`;
  if (m.includes('could not copy') && m.includes('cookie'))
    return `${msg}\n→ Close that browser completely and retry, or use Firefox for cookies.`;
  if (m.includes('failed to decrypt') && m.includes('cookie'))
    return `${msg}\n→ Chrome/Edge cookies are often locked on Windows. Use Firefox for cookies instead.`;
  if (m.includes('unsupported url')) return `${msg}\n→ This site isn't supported, or the link isn't a video page.`;
  if (m.includes('drm')) return `${msg}\n→ This video is DRM-protected and can't be downloaded.`;
  if (m.includes('http error 403') || m.includes('unable to extract') || m.includes('nsig'))
    return `${msg}\n→ The site may have changed. Click "Update yt-dlp" at the top, then Retry.`;
  return msg;
}
