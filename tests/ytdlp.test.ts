import { describe, expect, it } from 'vitest';
import type { MediaInfo } from '../src/shared/types';
import {
  analyzeArgs, buildArgs, clipLabel, clipSection, extractUrls, filenameTemplate, formatTime, friendlyError,
  isLikelyVideoUrl, isNewerVersion, parseInfo, parseLine, parseTime, qualityOptions, resolveFormat, sanitizeName,
  validateClip,
} from '../src/main/ytdlp';

const info = (p: Partial<MediaInfo> = {}): MediaInfo => ({
  title: 'Video', thumbnail: '', duration: 600, uploader: 'Chan', extractor: 'youtube',
  heights: [1080, 720, 360], isPlaylist: false, playlistTitle: '', entryCount: 0, ...p,
});

const base = { url: 'https://youtu.be/abc', outputDir: 'C:\\Out', ffmpegDir: 'C:\\bin', cookies: 'none' as const, playlist: false };
const valueAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

describe('time parsing', () => {
  it.each([
    ['80', 80], ['1:20', 80], ['01:20', 80], ['1:02:03', 3723], ['1:20.5', 80.5], ['0', 0],
  ])('parses %s', (s, n) => expect(parseTime(s)).toBe(n));

  it.each(['', 'abc', '1:60', '1:2:3:4', '-5', '1::2'])('rejects %j', (s) => expect(parseTime(s)).toBeNaN());

  it('formats seconds', () => {
    expect(formatTime(80)).toBe('1:20');
    expect(formatTime(3723)).toBe('1:02:03');
    expect(formatTime(-1)).toBe('');
  });
});

describe('clips', () => {
  it('accepts empty, start-only, end-only and ranges', () => {
    expect(validateClip('', '')).toBe('');
    expect(validateClip('1:00', '')).toBe('');
    expect(validateClip('', '0:30')).toBe('');
    expect(validateClip('0:10', '0:20', 600)).toBe('');
  });
  it('rejects bad ranges', () => {
    expect(validateClip('0:20', '0:10')).toMatch(/after/);
    expect(validateClip('x', '')).toMatch(/Start/);
    expect(validateClip('', 'y')).toMatch(/End/);
    expect(validateClip('11:00', '', 600)).toMatch(/past the end/);
  });
  it('builds yt-dlp sections', () => {
    expect(clipSection('', '')).toBe('');
    expect(clipSection('1:20', '2:05')).toBe('*80-125');
    expect(clipSection('30', '')).toBe('*30-inf');
    expect(clipSection('', '45')).toBe('*0-45');
  });
  it('labels clips without colons', () => {
    expect(clipLabel('1:20', '2:05')).toBe('(clip 1.20-2.05)');
    expect(clipLabel('', '')).toBe('(clip 0.00-end)');
  });
});

describe('filenames', () => {
  it('smart preset leaves the id out for direct links', () => {
    expect(filenameTemplate('smart', '', 'generic')).toBe('%(title).150B.%(ext)s');
    expect(filenameTemplate('smart', '', 'youtube')).toBe('%(title).150B [%(id)s].%(ext)s');
  });
  it('custom templates cannot escape the folder', () => {
    expect(filenameTemplate('custom', '%(uploader)s - %(title)s', 'youtube')).toBe('%(uploader)s - %(title)s.%(ext)s');
    expect(filenameTemplate('custom', '../../evil', 'youtube')).toContain('[%(id)s]');
    expect(filenameTemplate('custom', 'a/b', 'youtube')).toContain('[%(id)s]');
  });
  it('sanitizes Windows names', () => {
    expect(sanitizeName('My: "Best" <Mix>?')).toBe('My Best Mix');
    expect(sanitizeName('CON')).toBe('Download');
    expect(sanitizeName('trailing dots...')).toBe('trailing dots');
    expect(sanitizeName('')).toBe('Download');
  });
});

describe('buildArgs', () => {
  it('caps resolution and prefers mp4', () => {
    const a = buildArgs({ ...base, format: '720' });
    expect(valueAfter(a, '-S')).toBe('res:720,fps,vcodec:h264,ext:mp4:m4a');
    expect(a).toContain('--no-playlist');
    expect(a.slice(-2)).toEqual(['--', 'https://youtu.be/abc']);
  });
  it('mp3 extracts audio and skips subtitles', () => {
    const a = buildArgs({ ...base, format: 'mp3', embedSubs: true });
    expect(a).toContain('-x');
    expect(valueAfter(a, '--audio-format')).toBe('mp3');
    expect(a).not.toContain('--embed-subs');
  });
  it('adds extras', () => {
    const a = buildArgs({ ...base, format: 'best', embedSubs: true, subLangs: 'en.*, am', embedThumbnail: true, rateLimit: '2M', cookies: 'firefox' });
    expect(valueAfter(a, '--sub-langs')).toBe('en.*,am');
    expect(a).toContain('--embed-thumbnail');
    expect(valueAfter(a, '-r')).toBe('2M');
    expect(valueAfter(a, '--concurrent-fragments')).toBe('1'); // limit is per thread in yt-dlp
    expect(valueAfter(buildArgs({ ...base, format: 'best' }), '--concurrent-fragments')).toBe('4');
    expect(valueAfter(a, '--cookies-from-browser')).toBe('firefox');
  });
  it('video tags are opt-in (extra full-file pass); MP3 always gets them', () => {
    expect(buildArgs({ ...base, format: 'best' })).not.toContain('--embed-metadata');
    expect(buildArgs({ ...base, format: 'best', embedMetadata: true })).toContain('--embed-metadata');
    expect(buildArgs({ ...base, format: 'mp3' })).toContain('--embed-metadata');
  });
  it('clips cut fast unless precise is on', () => {
    const fast = buildArgs({ ...base, format: 'best', clipStart: '5', clipEnd: '12' });
    expect(fast).not.toContain('--force-keyframes-at-cuts');
    const precise = buildArgs({ ...base, format: 'best', clipStart: '5', clipEnd: '12', preciseClips: true });
    expect(precise).toContain('--force-keyframes-at-cuts');
  });
  it('clips get a section and their own file name', () => {
    const a = buildArgs({ ...base, format: 'best', clipStart: '0:05', clipEnd: '0:12', info: info() });
    expect(valueAfter(a, '--download-sections')).toBe('*5-12');
    expect(valueAfter(a, '-o')).toBe('%(title).150B [%(id)s] (clip 0.05-0.12).%(ext)s');
  });
  it('playlists go into their own folder, numbered, never clipped', () => {
    const a = buildArgs({
      ...base, format: 'best', playlist: true, clipStart: '1:00',
      info: info({ isPlaylist: true, playlistTitle: 'Arsenal: Best Goals?' }),
    });
    expect(valueAfter(a, '-o')).toBe('Arsenal Best Goals/%(playlist_index)03d - %(title).150B [%(id)s].%(ext)s');
    expect(a).toContain('--yes-playlist');
    expect(a).not.toContain('--download-sections');
  });
  it('uses a temp folder when given', () => {
    const a = buildArgs({ ...base, format: 'best', tempDir: 'C:\\tmp' });
    expect(a).toContain('temp:C:\\tmp');
  });
});

describe('analysis', () => {
  it('reads a video', () => {
    const i = parseInfo(JSON.stringify({
      title: 'Hi', extractor_key: 'Youtube', duration: 212, uploader: 'Yon', thumbnail: 'https://i.ytimg.com/x.jpg',
      formats: [{ height: 1080, vcodec: 'avc1' }, { height: 720, vcodec: 'vp9' }, { height: 1080, vcodec: 'av01' }, { vcodec: 'none', acodec: 'opus' }, { height: 90, vcodec: 'avc1' }],
    }));
    expect(i).toMatchObject({ title: 'Hi', extractor: 'youtube', duration: 212, heights: [1080, 720], isPlaylist: false });
  });
  it('reads a flat playlist', () => {
    const i = parseInfo(JSON.stringify({ _type: 'playlist', title: 'Mix', entries: [{ id: 1 }, { id: 2 }, { id: 3 }] }));
    expect(i).toMatchObject({ isPlaylist: true, playlistTitle: 'Mix', entryCount: 3 });
  });
  it('ignores non-http thumbnails', () => {
    expect(parseInfo(JSON.stringify({ title: 'x', thumbnail: 'file:///etc/passwd' })).thumbnail).toBe('');
  });
  it('offers only real qualities', () => {
    expect(qualityOptions(info()).map((o) => o.value)).toEqual(['best', '1080', '720', '360', 'mp3']);
    expect(qualityOptions(info({ heights: [] })).map((o) => o.value)).toEqual(['best', 'mp3']);
    expect(qualityOptions(null).length).toBe(7);
  });
  it('picks the closest available quality', () => {
    expect(resolveFormat('1440', info())).toBe('1080');
    expect(resolveFormat('480', info())).toBe('360');
    expect(resolveFormat('240', info())).toBe('360');
    expect(resolveFormat('mp3', info())).toBe('mp3');
  });
  it('analysis args respect playlist + cookies', () => {
    const a = analyzeArgs('https://x.com/a', { cookies: 'edge', playlist: true });
    expect(a).toEqual(expect.arrayContaining(['-J', '--flat-playlist', '--yes-playlist', '--cookies-from-browser', 'edge']));
  });
});

describe('progress parsing', () => {
  it('parses byte progress', () => {
    expect(parseLine('YONP|500|1000|NA|250.5|2|NA|NA')).toMatchObject({ kind: 'progress', percent: 50, speed: 250.5, eta: 2 });
  });
  it('falls back to estimate, then fragments', () => {
    expect(parseLine('YONP|500|NA|2000|NA|NA|NA|NA')).toMatchObject({ percent: 25, eta: -1 });
    expect(parseLine('YONP|NA|NA|NA|NA|NA|3|12')).toMatchObject({ percent: 25 });
  });
  it('parses start, file, error, postprocess', () => {
    expect(parseLine('YONS|3|20|137+140|A | B')).toEqual({ kind: 'start', index: 3, count: 20, streams: 2, title: 'A | B' });
    expect(parseLine('YONS|0|0|18|One')).toMatchObject({ streams: 1, title: 'One' });
    expect(parseLine('YONS|0|0|NA|One')).toMatchObject({ streams: 1 });
    expect(parseLine('YONF|C:\\Out\\a.mp4\r')).toEqual({ kind: 'file', path: 'C:\\Out\\a.mp4' });
    expect(parseLine('ERROR: [youtube] x: Video unavailable')).toMatchObject({ kind: 'error' });
    expect(parseLine('[Merger] Merging formats into "a.mp4"').kind).toBe('postprocess');
  });
});

describe('links', () => {
  it('extracts and de-duplicates', () => {
    expect(extractUrls('see https://youtu.be/a, (https://x.com/u/status/1). https://youtu.be/a')).toEqual(['https://youtu.be/a', 'https://x.com/u/status/1']);
  });
  it('recognises likely video links', () => {
    expect(isLikelyVideoUrl('https://www.youtube.com/watch?v=1')).toBe(true);
    expect(isLikelyVideoUrl('https://vm.tiktok.com/abc')).toBe(true);
    expect(isLikelyVideoUrl('https://cdn.example.com/a/b.MP4')).toBe(true);
    expect(isLikelyVideoUrl('https://github.com/KassLABs19')).toBe(false);
    expect(isLikelyVideoUrl('not a url')).toBe(false);
  });
  it('explains common errors', () => {
    expect(friendlyError('Sign in to confirm your age')).toMatch(/Cookies/);
    expect(friendlyError('HTTP Error 403: Forbidden')).toMatch(/Update yt-dlp/);
  });
  it('compares versions', () => {
    expect(isNewerVersion('v1.2.10', '1.2.9')).toBe(true);
    expect(isNewerVersion('1.1.0', '1.1.0')).toBe(false);
    expect(isNewerVersion('1.0.9', '1.1.0')).toBe(false);
  });
});
