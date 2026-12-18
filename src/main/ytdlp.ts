// Pure helpers: build yt-dlp arguments and parse its output.
// Kept free of Electron imports so they can be unit-tested with plain Node (see tests/).

import type { CookieBrowser, FilenamePreset, FormatChoice, MediaInfo, RateLimit } from '../shared/types';

/** Markers we ask yt-dlp to print so we can parse its output reliably. */
export const MARK = {
  progress: 'YONP',
  start: 'YONS',
  file: 'YONF',
} as const;

// ---------------------------------------------------------------- time / clips

/** "83", "1:23", "01:02:03", "1:23.5" → seconds. Returns NaN when invalid. Empty → NaN. */
export function parseTime(input: string): number {
  const s = input.trim();
  if (!s) return NaN;
  if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(s)) return NaN;
  const parts = s.split(':');
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    const n = Number(parts[i]);
    if (i > 0 && n >= 60) return NaN;
    total = total * 60 + n;
  }
  return total;
}

export function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Validates a clip range. Returns '' when the clip is fine (or empty = whole video),
 * otherwise a message to show the user.
 */
export function validateClip(start: string, end: string, duration = 0): string {
  const hasStart = start.trim() !== '';
  const hasEnd = end.trim() !== '';
  if (!hasStart && !hasEnd) return '';
  const a = hasStart ? parseTime(start) : 0;
  const b = hasEnd ? parseTime(end) : Infinity;
  if (hasStart && Number.isNaN(a)) return 'Start time should look like 1:20 or 0:01:20';
  if (hasEnd && Number.isNaN(b)) return 'End time should look like 2:05 or 0:02:05';
  if (b <= a) return 'End time must be after the start time';
  if (duration > 0 && a >= duration) return `Start is past the end of the video (${formatTime(duration)})`;
  return '';
}

/** yt-dlp --download-sections value, or '' for the whole video. */
export function clipSection(start: string, end: string): string {
  if (!start.trim() && !end.trim()) return '';
  const a = start.trim() ? parseTime(start) : 0;
  const b = end.trim() ? parseTime(end) : NaN;
  return `*${a}-${Number.isNaN(b) ? 'inf' : b}`;
}

/** "(clip 1.20-2.05)" — Windows doesn't allow ':' in file names. */
export function clipLabel(start: string, end: string): string {
  const a = start.trim() ? formatTime(parseTime(start)) : '0:00';
  const b = end.trim() ? formatTime(parseTime(end)) : 'end';
  return `(clip ${a}-${b})`.replace(/:/g, '.');
}

// ---------------------------------------------------------------- filenames

/** Make a string safe as a single Windows folder/file name. */
export function sanitizeName(name: string, max = 80): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  const short = cleaned.slice(0, max).trim();
  const reserved = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
  return !short || reserved.test(short) ? 'Download' : short;
}

/** yt-dlp output template for one item (no folder). */
export function filenameTemplate(preset: FilenamePreset, custom: string, extractor: string): string {
  const title = '%(title).150B';
  switch (preset) {
    case 'title':
      return `${title}.%(ext)s`;
    case 'title_id':
      return `${title} [%(id)s].%(ext)s`;
    case 'uploader_title':
      return `%(uploader,channel|Unknown).60B - ${title}.%(ext)s`;
    case 'date_title':
      return `%(upload_date>%Y-%m-%d - |)s${title}.%(ext)s`;
    case 'custom': {
      const t = custom.trim();
      if (t && !t.includes('/') && !t.includes('\\') && !t.includes('..')) return t.includes('%(ext)s') ? t : `${t}.%(ext)s`;
      return `${title} [%(id)s].%(ext)s`;
    }
    case 'smart':
    default:
      // Direct file links use the file name as both title and id, so leave the id out there.
      return extractor === '' || /generic|html5/.test(extractor) ? `${title}.%(ext)s` : `${title} [%(id)s].%(ext)s`;
  }
}

// ---------------------------------------------------------------- args

export interface CommonOpts {
  cookies: CookieBrowser;
  playlist: boolean;
}

export function analyzeArgs(url: string, o: CommonOpts): string[] {
  const args = ['-J', '--flat-playlist', '--no-warnings', '--ignore-config', '--encoding', 'utf-8', o.playlist ? '--yes-playlist' : '--no-playlist'];
  if (o.cookies !== 'none') args.push('--cookies-from-browser', o.cookies);
  args.push('--', url);
  return args;
}

export interface BuildArgsInput extends CommonOpts {
  url: string;
  outputDir: string;
  format: FormatChoice;
  ffmpegDir: string;
  /** where yt-dlp keeps partial/intermediate files; keeps them from colliding with finished files */
  tempDir?: string;
  clipStart?: string;
  clipEnd?: string;
  info?: MediaInfo | null;
  embedSubs?: boolean;
  subLangs?: string;
  embedThumbnail?: boolean;
  rateLimit?: RateLimit;
  /** write title/channel/date tags into videos: costs a full extra rewrite of the file */
  embedMetadata?: boolean;
  /** re-encode around clip cut points for frame-exact clips (slow) */
  preciseClips?: boolean;
  filenamePreset?: FilenamePreset;
  customTemplate?: string;
}

export function buildArgs(o: BuildArgsInput): string[] {
  const info = o.info ?? null;
  const isPlaylist = !!(o.playlist && info?.isPlaylist);
  const section = isPlaylist ? '' : clipSection(o.clipStart ?? '', o.clipEnd ?? '');
  let file = filenameTemplate(o.filenamePreset ?? 'smart', o.customTemplate ?? '', info?.extractor ?? '');
  // Give clips their own name so they never collide with (or get skipped because of) the full video.
  if (section) file = file.replace(/\.%\(ext\)s$/, ` ${clipLabel(o.clipStart ?? '', o.clipEnd ?? '')}.%(ext)s`);
  const output = isPlaylist
    ? `${sanitizeName(info!.playlistTitle || 'Playlist')}/%(playlist_index)03d - ${file}`
    : file;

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
    ...(o.tempDir ? ['-P', `temp:${o.tempDir}`] : []),
    '-o', output,
    '--progress-template',
    `download:${MARK.progress}|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress.fragment_index)s|%(progress.fragment_count)s`,
    '--print', `before_dl:${MARK.start}|%(playlist_index|0)s|%(n_entries|0)s|%(format_id|)s|%(title)s`,
    '--print', `after_move:${MARK.file}|%(filepath)s`,
    '--retries', '10',
    '--fragment-retries', '10',
    // yt-dlp applies the speed limit to each fragment thread, so 4 threads at "2 MB/s" really used 8 MB/s.
    // With a limit set, one thread keeps the cap honest.
    '--concurrent-fragments', o.rateLimit ? '1' : '4',
  ];

  args.push(o.playlist ? '--yes-playlist' : '--no-playlist');
  if (o.playlist) args.push('--ignore-errors'); // one bad item shouldn't stop the whole playlist

  if (o.cookies !== 'none') args.push('--cookies-from-browser', o.cookies);
  if (o.rateLimit) args.push('-r', o.rateLimit);

  const audioOnly = o.format === 'mp3';
  if (audioOnly) {
    args.push('-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0', '--embed-metadata');
  } else {
    // -S sorts formats: highest resolution (capped if chosen), then fps, then h264/mp4 for compatibility.
    const capped = /^\d+$/.test(o.format) ? `res:${o.format}` : 'res';
    args.push('-f', 'bv*+ba/b', '-S', `${capped},fps,vcodec:h264,ext:mp4:m4a`, '--merge-output-format', 'mp4');
    // Tags are written by a separate ffmpeg pass that copies the whole file again,
    // which was the slowest part of processing in testing. MP3s are small, so they always get tags.
    if (o.embedMetadata) args.push('--embed-metadata');
    if (o.embedSubs) {
      args.push('--embed-subs', '--sub-langs', (o.subLangs || 'en.*').replace(/\s+/g, ''));
    }
  }
  if (o.embedThumbnail) args.push('--embed-thumbnail');

  if (section) {
    args.push('--download-sections', section);
    // Fast cuts start at the nearest keyframe (can be a few seconds early) without re-encoding.
    if (o.preciseClips) args.push('--force-keyframes-at-cuts');
  }

  args.push('--', o.url);
  return args;
}

// ---------------------------------------------------------------- parsing

/** Turn `yt-dlp -J --flat-playlist` JSON into what the UI needs. */
export function parseInfo(json: string): MediaInfo {
  const d = JSON.parse(json);
  const isPlaylist = d._type === 'playlist' || d._type === 'multi_video';
  const heights = new Set<number>();
  for (const f of Array.isArray(d.formats) ? d.formats : []) {
    const h = Number(f?.height);
    const hasVideo = f?.vcodec !== 'none' && (f?.vcodec || f?.height);
    if (hasVideo && Number.isFinite(h) && h >= 144) heights.add(h);
  }
  let thumb: string = typeof d.thumbnail === 'string' ? d.thumbnail : '';
  if (!thumb && Array.isArray(d.thumbnails) && d.thumbnails.length) {
    const last = d.thumbnails[d.thumbnails.length - 1];
    thumb = typeof last?.url === 'string' ? last.url : '';
  }
  if (!thumb && isPlaylist && Array.isArray(d.entries)) {
    const e = d.entries.find((x: any) => x?.thumbnails?.length || x?.thumbnail);
    thumb = e?.thumbnail || e?.thumbnails?.[e.thumbnails.length - 1]?.url || '';
  }
  const entries = Array.isArray(d.entries) ? d.entries.length : 0;
  return {
    title: String(d.title || d.fulltitle || d.id || ''),
    thumbnail: /^https?:\/\//.test(thumb) ? thumb : '',
    duration: Number.isFinite(Number(d.duration)) ? Number(d.duration) : 0,
    uploader: String(d.uploader || d.channel || ''),
    extractor: String(d.extractor_key || d.extractor || '').toLowerCase(),
    heights: [...heights].sort((a, b) => b - a),
    isPlaylist,
    playlistTitle: isPlaylist ? String(d.title || '') : '',
    entryCount: isPlaylist ? Number(d.playlist_count) || entries : 0,
  };
}

/** Quality choices offered for one link: Best, each real height, MP3. */
export function qualityOptions(info: MediaInfo | null): { value: FormatChoice; label: string }[] {
  const opts: { value: FormatChoice; label: string }[] = [{ value: 'best', label: 'Best quality (MP4)' }];
  const heights = info && info.heights.length ? info.heights : info?.isPlaylist || !info ? [2160, 1440, 1080, 720, 480] : [];
  for (const h of heights) opts.push({ value: String(h), label: `${h >= 2160 ? '4K / ' : ''}${h}p (MP4)` });
  opts.push({ value: 'mp3', label: 'Audio only (MP3)' });
  return opts;
}

/** Pick the closest available quality to the user's default choice. */
export function resolveFormat(wanted: FormatChoice, info: MediaInfo | null): FormatChoice {
  if (wanted === 'best' || wanted === 'mp3' || !info || !info.heights.length) return wanted;
  const w = Number(wanted);
  const fit = info.heights.find((h) => h <= w);
  return String(fit ?? info.heights[info.heights.length - 1]);
}

function num(s: string | undefined): number {
  if (!s || s === 'NA' || s === 'None') return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

export type ParsedLine =
  | { kind: 'progress'; downloaded: number; total: number; speed: number; eta: number; percent: number }
  | { kind: 'start'; index: number; count: number; streams: number; title: string }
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
    const formatId = parts[3] ?? '';
    return {
      kind: 'start',
      index: Number.isFinite(index) ? index : 0,
      count: Number.isFinite(count) ? count : 0,
      // "137+140" = separate video and audio streams, downloaded one after the other
      streams: formatId && formatId !== 'NA' ? formatId.split('+').length : 1,
      title: parts.slice(4).join('|'),
    };
  }

  if (line.startsWith(MARK.file + '|')) return { kind: 'file', path: line.slice(MARK.file.length + 1) };

  if (/^ERROR:/i.test(line)) return { kind: 'error', text: line.replace(/^ERROR:\s*/i, '') };

  if (/^\[(Merger|ExtractAudio|FixupM3u8|FixupM4a|VideoConvertor|Metadata|MoveFiles|EmbedSubtitle|EmbedThumbnail|FFmpeg\w*)\]/.test(line)) {
    return { kind: 'postprocess', text: line };
  }

  return { kind: 'other', text: line };
}

// ---------------------------------------------------------------- links

/** Pull http(s) links out of arbitrary text. */
export function extractUrls(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s"'<>]+/gi) ?? [];
  const cleaned = found.map((u) => u.replace(/[),.;\]]+$/, ''));
  return [...new Set(cleaned)];
}

const VIDEO_HOSTS = [
  'youtube.com', 'youtu.be', 'tiktok.com', 'instagram.com', 'x.com', 'twitter.com', 'facebook.com', 'fb.watch',
  'vimeo.com', 'twitch.tv', 'reddit.com', 'v.redd.it', 'dailymotion.com', 'soundcloud.com', 'bilibili.com',
  'kick.com', 'rumble.com', 'streamable.com', 'threads.net', 'pinterest.com', 'bandcamp.com',
];

/** Used by the clipboard watcher so it only reacts to links that are probably videos. */
export function isLikelyVideoUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');
  if (VIDEO_HOSTS.some((h) => host === h || host.endsWith('.' + h))) return true;
  return /\.(mp4|webm|mkv|mov|m4v|m3u8|mpd|mp3|m4a)$/i.test(u.pathname);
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

/** "1.2.10" > "1.2.9" */
export function isNewerVersion(remote: string, local: string): boolean {
  const a = remote.replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0);
  const b = local.replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}
