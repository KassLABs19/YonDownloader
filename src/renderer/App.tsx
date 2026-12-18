import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppState, CookieBrowser, FilenamePreset, Job, RateLimit, Settings, YonApi } from '../shared/types';
import { formatTime, qualityOptions, validateClip } from '../main/ytdlp';

declare global {
  interface Window { yon: YonApi }
}
const yon = window.yon;

const DEFAULT_FORMATS = qualityOptions(null);

const COOKIES: { value: CookieBrowser; label: string }[] = [
  { value: 'none', label: 'No login' },
  { value: 'firefox', label: 'Firefox (most reliable)' },
  { value: 'chrome', label: 'Chrome' },
  { value: 'edge', label: 'Edge' },
  { value: 'brave', label: 'Brave' },
  { value: 'opera', label: 'Opera' },
  { value: 'vivaldi', label: 'Vivaldi' },
];

const RATES: { value: RateLimit; label: string }[] = [
  { value: '', label: 'Unlimited' },
  { value: '500K', label: '0.5 MB/s' },
  { value: '1M', label: '1 MB/s' },
  { value: '2M', label: '2 MB/s' },
  { value: '5M', label: '5 MB/s' },
  { value: '10M', label: '10 MB/s' },
];

const NAMES: { value: FilenamePreset; label: string; example: string }[] = [
  { value: 'smart', label: 'Smart', example: 'Title [id].mp4 — just Title.mp4 for direct links' },
  { value: 'title', label: 'Title', example: 'Title.mp4 (same-named videos are skipped)' },
  { value: 'title_id', label: 'Title [id]', example: 'Title [dQw4w9WgXcQ].mp4' },
  { value: 'uploader_title', label: 'Uploader - Title', example: 'Channel - Title.mp4' },
  { value: 'date_title', label: 'Date - Title', example: '2026-12-18 - Title.mp4' },
  { value: 'custom', label: 'Custom…', example: 'yt-dlp output template' },
];

function fmtBytes(n: number): string {
  if (!n || n <= 0) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i >= 2 ? 1 : 0)} ${u[i]}`;
}

function shortPath(p: string, max = 52): string {
  return p.length <= max ? p : '…' + p.slice(p.length - max + 1);
}

function fmtDate(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

function fmtLabel(f: string): string {
  return f === 'mp3' ? 'MP3' : f === 'best' ? 'Best' : `${f}p`;
}

const STATUS_LABEL: Record<Job['status'], string> = {
  analyzing: 'Checking link…',
  review: 'Ready',
  queued: 'Waiting',
  starting: 'Starting…',
  downloading: 'Downloading',
  processing: 'Processing…',
  done: 'Done',
  error: 'Failed',
  cancelled: 'Cancelled',
};

const ACTIVE = ['starting', 'downloading', 'processing'];

/** "Downloading video" → "Downloading audio" → "Processing…" instead of a bar that seems to restart. */
const isClip = (j: Job) => !!(j.clipStart || j.clipEnd) && !j.info?.isPlaylist;

function stageLabel(j: Job): string {
  // clip downloads are handled by ffmpeg, which doesn't report a percentage
  if (j.status === 'downloading' && isClip(j) && j.percent === 0) return 'Downloading clip…';
  if (j.status === 'downloading' && j.streams > 1) {
    if (j.streams === 2) return j.streamIndex === 0 ? 'Downloading video' : 'Downloading audio';
    return `Downloading part ${Math.min(j.streamIndex + 1, j.streams)}/${j.streams}`;
  }
  if (j.status === 'processing') return j.format === 'mp3' ? 'Converting to MP3…' : 'Processing…';
  return STATUS_LABEL[j.status];
}
const FINISHED = ['done', 'error', 'cancelled'];

export function App() {
  const [s, setS] = useState<AppState | null>(null);
  const [text, setText] = useState('');
  const [flash, setFlash] = useState('');
  const [tab, setTab] = useState<'queue' | 'history'>('queue');
  const [showSettings, setShowSettings] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    yon.getState().then(setS);
    return yon.onState(setS);
  }, []);

  const groups = useMemo(() => {
    const jobs = s?.jobs ?? [];
    return {
      review: jobs.filter((j) => j.status === 'review' || (j.status === 'analyzing' && !j.skipReview)),
      queue: jobs.filter((j) => !j.archived && !(j.status === 'review' || (j.status === 'analyzing' && !j.skipReview))).reverse(),
      history: jobs.filter((j) => FINISHED.includes(j.status)).sort((a, b) => b.finishedAt - a.finishedAt),
      active: jobs.filter((j) => ACTIVE.includes(j.status)).length,
      waiting: jobs.filter((j) => j.status === 'queued').length,
    };
  }, [s]);

  if (!s) return <div className="boot">Loading…</div>;
  const { settings, tools, update } = s;
  const set = (patch: Partial<Settings>) => yon.updateSettings(patch);

  const add = async () => {
    const n = await yon.addUrls(text);
    if (n > 0) {
      setText('');
      setFlash(`Added ${n} link${n > 1 ? 's' : ''}`);
    } else setFlash('No links found. Paste a full URL starting with http.');
    setTimeout(() => setFlash(''), 2500);
    taRef.current?.focus();
  };

  const paste = async () => {
    const clip = await yon.pasteFromClipboard();
    setText((t) => (t.trim() ? t.trimEnd() + '\n' : '') + clip.trim());
    taRef.current?.focus();
  };

  const readyToStart = groups.review.filter((j) => j.status === 'review').length;

  return (
    <div className="app">
      <header>
        <div className="brand">
          <span className="logo">▼</span> YonDownloader <span className="ver">v{s.appVersion}</span>
        </div>
        <div className="tools">
          {tools.phase === 'ready' && <span className="muted">yt-dlp {tools.ytdlpVersion}</span>}
          {tools.phase === 'updating' && <span className="muted">{tools.message}</span>}
          <button className="ghost" disabled={tools.phase !== 'ready'} onClick={() => yon.updateYtdlp()}
            title="Sites change often. If downloads start failing, update first.">
            Update yt-dlp
          </button>
          <button className={showSettings ? '' : 'ghost'} onClick={() => setShowSettings((v) => !v)} aria-expanded={showSettings}>
            ⚙ Settings
          </button>
        </div>
      </header>

      {update.phase !== 'none' && update.phase !== 'error' && (
        <div className="banner">
          {update.phase === 'downloading' && <span>Downloading YonDownloader {update.version}… {update.percent}%</span>}
          {update.phase === 'ready' && (
            <>
              <span>YonDownloader {update.version} is ready to install.</span>
              <button className="primary" onClick={() => yon.installAppUpdate()}>Restart and update</button>
            </>
          )}
          {update.phase === 'available' && (
            <>
              <span>YonDownloader {update.version} is available.</span>
              <button onClick={() => yon.openUrl(update.url)}>Download from GitHub</button>
            </>
          )}
        </div>
      )}

      {(tools.phase === 'downloading' || tools.phase === 'checking' || tools.phase === 'error') && (
        <div className={`setup ${tools.phase === 'error' ? 'err' : ''}`}>
          <div>{tools.phase === 'error' ? `Setup failed: ${tools.message}` : tools.message}</div>
          {tools.phase !== 'error' && (
            <div className="bar"><div className={tools.percent < 0 ? 'indeterminate' : ''} style={{ width: tools.percent < 0 ? '30%' : `${tools.percent}%` }} /></div>
          )}
          {tools.phase === 'error' && <button onClick={() => yon.retrySetup()}>Retry setup</button>}
        </div>
      )}

      {showSettings && <SettingsPanel settings={settings} />}

      <section className="input">
        <textarea
          ref={taRef}
          value={text}
          placeholder={'Paste one or more video links here, one per line\nhttps://www.youtube.com/watch?v=…\nhttps://www.tiktok.com/@user/video/…'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); add(); } }}
          spellCheck={false}
        />
        <div className="input-actions">
          <button className="ghost" onClick={paste}>Paste</button>
          <button className="primary" onClick={add} disabled={!text.trim()}>
            {settings.reviewBeforeDownload ? 'Add' : 'Download'}
          </button>
          <span className="flash">{flash}</span>
          <span className="hint">
            Ctrl+Enter to add · {tools.hotkeyOk ? 'Ctrl+Alt+D downloads a copied link from anywhere' : 'Ctrl+Alt+D is taken by another app; use the tray menu'}
          </span>
        </div>
      </section>

      <section className="options">
        <label>
          <span>Default quality</span>
          <select value={settings.format} onChange={(e) => set({ format: e.target.value })}>
            {DEFAULT_FORMATS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
        </label>
        <label title="Use when a site needs you to be logged in (private, age-restricted, Instagram, X). Uses the login already in that browser.">
          <span>Cookies</span>
          <select value={settings.cookies} onChange={(e) => set({ cookies: e.target.value as CookieBrowser })}>
            {COOKIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </label>
        <label>
          <span>At once</span>
          <select value={settings.concurrency} onChange={(e) => set({ concurrency: Number(e.target.value) })}>
            {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label className="check" title="If a link is a playlist (or a video inside one), download every video into its own folder">
          <input type="checkbox" checked={settings.playlist} onChange={(e) => set({ playlist: e.target.checked })} />
          <span>Whole playlist</span>
        </label>
        <label className="check" title="Show a preview card with real qualities and clip times before each download starts">
          <input type="checkbox" checked={settings.reviewBeforeDownload} onChange={(e) => set({ reviewBeforeDownload: e.target.checked })} />
          <span>Review first</span>
        </label>
        <div className="folder">
          <span className="path" title={settings.outputDir}>{shortPath(settings.outputDir)}</span>
          <button className="ghost" onClick={() => yon.chooseFolder()}>Change…</button>
          <button className="ghost" onClick={() => yon.openFolder()}>Open</button>
        </div>
      </section>

      {groups.review.length > 0 && (
        <section className="review">
          <div className="section-head">
            <div>Review <span className="muted">· pick quality or a clip, then download</span></div>
            <button className="primary" disabled={!readyToStart} onClick={() => yon.startAllReview()}>
              Download all ({readyToStart})
            </button>
          </div>
          {groups.review.map((j) => <ReviewCard key={j.id} j={j} />)}
        </section>
      )}

      <nav className="tabs">
        <button className={tab === 'queue' ? 'on' : ''} onClick={() => setTab('queue')}>
          Queue <span className="muted">{groups.active} downloading · {groups.waiting} waiting</span>
        </button>
        <button className={tab === 'history' ? 'on' : ''} onClick={() => setTab('history')}>
          History <span className="muted">{groups.history.length}</span>
        </button>
        <div className="spacer" />
        {tab === 'queue' ? (
          <button className="ghost" onClick={() => yon.clearFinished()} disabled={!groups.queue.some((j) => FINISHED.includes(j.status))}>
            Clear finished
          </button>
        ) : (
          <button className="ghost" onClick={() => { if (confirm('Clear all download history? Your files are not deleted.')) yon.clearHistory(); }} disabled={!groups.history.length}>
            Clear history
          </button>
        )}
      </nav>

      <section className="list">
        {tab === 'queue' && groups.queue.length === 0 && (
          <div className="empty">
            Nothing here yet. Paste a link above, or copy a link anywhere and press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>D</kbd>.
          </div>
        )}
        {tab === 'queue' && groups.queue.map((j) => <JobRow key={j.id} j={j} />)}
        {tab === 'history' && groups.history.length === 0 && <div className="empty">Finished downloads will be listed here.</div>}
        {tab === 'history' && groups.history.map((j) => <HistoryRow key={j.id} j={j} />)}
      </section>
    </div>
  );
}

function Thumb({ j, small }: { j: Job; small?: boolean }) {
  const [broken, setBroken] = useState(false);
  const src = j.info?.thumbnail;
  return (
    <div className={`thumb ${small ? 'small' : ''}`}>
      {src && !broken ? <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} /> : <span>{j.format === 'mp3' ? '♪' : '▶'}</span>}
      {j.info?.duration ? <em>{formatTime(j.info.duration)}</em> : null}
    </div>
  );
}

function ReviewCard({ j }: { j: Job }) {
  const [problem, setProblem] = useState('');
  const analyzing = j.status === 'analyzing';
  const isPl = !!j.info?.isPlaylist;
  const opts = qualityOptions(j.info);
  const edit = async (patch: Parameters<YonApi['editJob']>[1]) => setProblem(await yon.editJob(j.id, patch));
  const clipProblem = problem || validateClip(j.clipStart, j.clipEnd, j.info?.duration ?? 0);

  return (
    <div className="card">
      <Thumb j={j} />
      <div className="card-main">
        <div className="job-title" title={j.url}>{analyzing ? j.url : j.title}</div>
        <div className="job-meta">
          {analyzing ? <span className="pill analyzing">Checking link…</span> : (
            <>
              {j.info?.uploader && <span className="muted">{j.info.uploader}</span>}
              {j.info?.extractor && !/generic|html5/.test(j.info.extractor) && <span className="pill fmt">{j.info.extractor}</span>}
              {isPl && <span className="pill fmt">Playlist · {j.info!.entryCount} videos</span>}
              {!isPl && j.info && !j.info.heights.length && <span className="muted">quality list not available, Best will be used</span>}
            </>
          )}
        </div>
        {!analyzing && (
          <div className="card-controls">
            <label>
              <span>Quality</span>
              <select value={j.format} onChange={(e) => edit({ format: e.target.value })}>
                {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
            <label title={isPl ? 'Clips are for single videos' : 'Leave empty to download the whole video. Examples: 1:20, 0:01:20, 80'}>
              <span>Clip</span>
              <input className="time" placeholder="start" value={j.clipStart} disabled={isPl}
                onChange={(e) => edit({ clipStart: e.target.value })} />
              <span className="muted">to</span>
              <input className="time" placeholder={j.info?.duration ? formatTime(j.info.duration) : 'end'} value={j.clipEnd} disabled={isPl}
                onChange={(e) => edit({ clipEnd: e.target.value })} />
            </label>
            {clipProblem && <span className="warn">{clipProblem}</span>}
            {!clipProblem && !isPl && (j.clipStart || j.clipEnd) && <ClipHint />}
          </div>
        )}
      </div>
      <div className="job-actions">
        {!analyzing && <button className="primary" disabled={!!clipProblem} onClick={async () => setProblem(await yon.startJob(j.id))}>Download</button>}
        <button className="ghost x" title="Remove" onClick={() => yon.remove(j.id)}>✕</button>
      </div>
    </div>
  );
}

function ClipHint() {
  const [precise, setPrecise] = useState<boolean | null>(null);
  useEffect(() => { yon.getState().then((st) => setPrecise(st.settings.preciseClips)); }, []);
  if (precise === null) return null;
  return <span className="muted small">{precise ? 'precise cut (slower)' : 'fast cut: may start a few seconds early'}</span>;
}

function JobRow({ j }: { j: Job }) {
  const active = ACTIVE.includes(j.status);
  const details: string[] = [];
  if (j.playlistCount > 1) details.push(`Item ${j.playlistIndex}/${j.playlistCount} · ${j.completedItems} saved`);
  if (j.clipStart || j.clipEnd) details.push(`Clip ${j.clipStart || '0:00'}–${j.clipEnd || 'end'}`);
  if (j.status === 'downloading') {
    if (j.percent >= 0) details.push(`${j.percent.toFixed(1)}%`);
    const size = j.totalBytes ? `${fmtBytes(j.downloadedBytes)} / ${fmtBytes(j.totalBytes)}` : fmtBytes(j.downloadedBytes);
    if (size) details.push(size);
    if (j.speed) details.push(`${fmtBytes(j.speed)}/s`);
    const eta = j.eta >= 0 ? formatTime(j.eta) : '';
    if (eta) details.push(`${eta} left`);
  }
  if (j.status === 'done' && j.files.length > 1) details.push(`${j.files.length} files`);

  return (
    <div className={`job ${j.status}`}>
      <Thumb j={j} small />
      <div className="job-main">
        <div className="job-title" title={j.url}>{j.title}</div>
        <div className="job-meta">
          <span className={`pill ${j.status}`}>{stageLabel(j)}</span>
          <span className="pill fmt">{fmtLabel(j.format)}</span>
          {j.playlist && <span className="pill fmt">Playlist</span>}
          <span className="muted">{details.join(' · ')}</span>
        </div>
        {(active || j.status === 'analyzing') && (
          <div className="bar">
            {(() => {
              const unknown = j.status !== 'downloading' || (isClip(j) && j.percent === 0);
              return <div className={unknown ? 'indeterminate' : ''} style={{ width: unknown ? '30%' : `${Math.max(0, j.percent)}%` }} />;
            })()}
          </div>
        )}
        {j.error && <pre className="job-error">{j.error}</pre>}
      </div>
      <div className="job-actions">
        {(active || j.status === 'queued' || j.status === 'analyzing') && <button className="ghost" onClick={() => yon.cancel(j.id)}>Cancel</button>}
        {j.status === 'done' && <button onClick={() => yon.showFile(j.id)}>Show file</button>}
        {(j.status === 'error' || j.status === 'cancelled') && <button onClick={() => yon.retry(j.id)}>Retry</button>}
        {FINISHED.includes(j.status) && <button className="ghost x" title="Remove from list" onClick={() => yon.remove(j.id)}>✕</button>}
      </div>
    </div>
  );
}

function HistoryRow({ j }: { j: Job }) {
  return (
    <div className={`job ${j.status}`}>
      <Thumb j={j} small />
      <div className="job-main">
        <div className="job-title" title={j.url}>{j.title}</div>
        <div className="job-meta">
          <span className={`pill ${j.status}`}>{STATUS_LABEL[j.status]}</span>
          <span className="pill fmt">{fmtLabel(j.format)}</span>
          <span className="muted">{fmtDate(j.finishedAt || j.addedAt)}{j.files.length > 1 ? ` · ${j.files.length} files` : ''}</span>
        </div>
      </div>
      <div className="job-actions">
        {j.status === 'done' && <button onClick={() => yon.showFile(j.id)}>Show file</button>}
        <button onClick={() => yon.redownload(j.id)}>Download again</button>
        <button className="ghost x" title="Remove from history" onClick={() => yon.remove(j.id)}>✕</button>
      </div>
    </div>
  );
}

function SettingsPanel({ settings }: { settings: Settings }) {
  const set = (patch: Partial<Settings>) => yon.updateSettings(patch);
  const [subLangs, setSubLangs] = useState(settings.subLangs);
  const [custom, setCustom] = useState(settings.customTemplate);
  const preset = NAMES.find((n) => n.value === settings.filenamePreset);

  return (
    <section className="settings">
      <div className="settings-grid">
        <label className="check">
          <input type="checkbox" checked={settings.embedSubs} onChange={(e) => set({ embedSubs: e.target.checked })} />
          <span>Embed subtitles</span>
        </label>
        <label title="Comma-separated language codes. en.* = all English variants. Example: en.*,am">
          <span>Languages</span>
          <input className="text" value={subLangs} disabled={!settings.embedSubs}
            onChange={(e) => setSubLangs(e.target.value)} onBlur={() => set({ subLangs })} />
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.embedThumbnail} onChange={(e) => set({ embedThumbnail: e.target.checked })} />
          <span>Embed thumbnail (cover art)</span>
        </label>
        <label className="check" title="Writes title, channel and date into video files. This copies the whole file once more, so big videos take noticeably longer to finish. MP3s always get these tags.">
          <input type="checkbox" checked={settings.embedMetadata} onChange={(e) => set({ embedMetadata: e.target.checked })} />
          <span>Video tags: title, channel, date <span className="muted small">(slower)</span></span>
        </label>
        <label className="check" title="Off: clips are cut instantly at the nearest keyframe and may start a few seconds early. On: clips start exactly on time but are re-encoded, which is much slower.">
          <input type="checkbox" checked={settings.preciseClips} onChange={(e) => set({ preciseClips: e.target.checked })} />
          <span>Precise clip cuts <span className="muted small">(slower)</span></span>
        </label>

        <label title="Cap download speed so streaming and games stay smooth">
          <span>Speed limit</span>
          <select value={settings.rateLimit} onChange={(e) => set({ rateLimit: e.target.value as RateLimit })}>
            {RATES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
        </label>
        <label>
          <span>File names</span>
          <select value={settings.filenamePreset} onChange={(e) => set({ filenamePreset: e.target.value as FilenamePreset })}>
            {NAMES.map((n) => <option key={n.value} value={n.value}>{n.label}</option>)}
          </select>
          <span className="muted small">{preset?.example}</span>
        </label>
        {settings.filenamePreset === 'custom' && (
          <label title="yt-dlp output template, e.g. %(uploader)s - %(title)s. No folders.">
            <span>Template</span>
            <input className="text wide" value={custom} onChange={(e) => setCustom(e.target.value)} onBlur={() => set({ customTemplate: custom })} />
          </label>
        )}

        <label className="check" title="When you copy a video link anywhere, show a notification you can click to download it">
          <input type="checkbox" checked={settings.watchClipboard} onChange={(e) => set({ watchClipboard: e.target.checked })} />
          <span>Watch clipboard for video links</span>
        </label>
        <label className="check" title="Closing the window keeps YonDownloader in the tray so Ctrl+Alt+D keeps working">
          <input type="checkbox" checked={settings.closeToTray} onChange={(e) => set({ closeToTray: e.target.checked })} />
          <span>Close to tray</span>
        </label>
        <label className="check" title="Check for a newer yt-dlp once a day at launch">
          <input type="checkbox" checked={settings.autoUpdateYtdlp} onChange={(e) => set({ autoUpdateYtdlp: e.target.checked })} />
          <span>Update yt-dlp daily</span>
        </label>
      </div>
    </section>
  );
}
