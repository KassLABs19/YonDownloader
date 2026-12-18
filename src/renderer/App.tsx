import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppState, CookieBrowser, FormatChoice, Job, YonApi } from '../shared/types';

declare global {
  interface Window { yon: YonApi }
}
const yon = window.yon;

const FORMATS: { value: FormatChoice; label: string }[] = [
  { value: 'best', label: 'Best quality (MP4)' },
  { value: '2160', label: '4K / 2160p (MP4)' },
  { value: '1440', label: '1440p (MP4)' },
  { value: '1080', label: '1080p (MP4)' },
  { value: '720', label: '720p (MP4)' },
  { value: '480', label: '480p (MP4)' },
  { value: 'mp3', label: 'Audio only (MP3)' },
];

const COOKIES: { value: CookieBrowser; label: string }[] = [
  { value: 'none', label: 'No login' },
  { value: 'firefox', label: 'Firefox (most reliable)' },
  { value: 'chrome', label: 'Chrome' },
  { value: 'edge', label: 'Edge' },
  { value: 'brave', label: 'Brave' },
  { value: 'opera', label: 'Opera' },
  { value: 'vivaldi', label: 'Vivaldi' },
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

function fmtEta(s: number): string {
  if (s < 0 || !Number.isFinite(s)) return '';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

const STATUS_LABEL: Record<Job['status'], string> = {
  queued: 'Waiting',
  starting: 'Starting…',
  downloading: 'Downloading',
  processing: 'Processing…',
  done: 'Done',
  error: 'Failed',
  cancelled: 'Cancelled',
};

export function App() {
  const [s, setS] = useState<AppState | null>(null);
  const [text, setText] = useState('');
  const [flash, setFlash] = useState('');
  const taRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    yon.getState().then(setS);
    return yon.onState(setS);
  }, []);

  const counts = useMemo(() => {
    const c = { active: 0, waiting: 0, done: 0, failed: 0 };
    for (const j of s?.jobs ?? []) {
      if (['starting', 'downloading', 'processing'].includes(j.status)) c.active++;
      else if (j.status === 'queued') c.waiting++;
      else if (j.status === 'done') c.done++;
      else if (j.status === 'error') c.failed++;
    }
    return c;
  }, [s]);

  if (!s) return <div className="boot">Loading…</div>;
  const { settings, tools } = s;
  const busyTools = tools.phase !== 'ready';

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

  return (
    <div className="app">
      <header>
        <div className="brand">
          <span className="logo">▼</span> YonDownloader
        </div>
        <div className="tools">
          {tools.phase === 'ready' && <span className="muted">yt-dlp {tools.ytdlpVersion}</span>}
          {tools.phase === 'updating' && <span className="muted">Updating yt-dlp…</span>}
          <button className="ghost" disabled={tools.phase !== 'ready'} onClick={() => yon.updateYtdlp()}
            title="Sites change often. If downloads start failing, update first.">
            Update yt-dlp
          </button>
        </div>
      </header>

      {(tools.phase === 'downloading' || tools.phase === 'checking' || tools.phase === 'error') && (
        <div className={`setup ${tools.phase === 'error' ? 'err' : ''}`}>
          <div>{tools.phase === 'error' ? `Setup failed: ${tools.message}` : tools.message}</div>
          {tools.phase !== 'error' && (
            <div className="bar"><div className={tools.percent < 0 ? 'indeterminate' : ''} style={{ width: tools.percent < 0 ? '30%' : `${tools.percent}%` }} /></div>
          )}
          {tools.phase === 'error' && <button onClick={() => yon.retrySetup()}>Retry setup</button>}
        </div>
      )}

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
            Download {busyTools && text.trim() ? '(after setup)' : ''}
          </button>
          <span className="flash">{flash}</span>
          <span className="hint">Ctrl+Enter to add · {tools.hotkeyOk ? 'Ctrl+Alt+D downloads a copied link from anywhere' : 'Ctrl+Alt+D is used by another app; use the tray icon menu'}</span>
        </div>
      </section>

      <section className="options">
        <label>
          <span>Format</span>
          <select value={settings.format} onChange={(e) => yon.updateSettings({ format: e.target.value as FormatChoice })}>
            {FORMATS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
        </label>
        <label title="Use when a site needs you to be logged in (private, age-restricted, Instagram, X). Uses the login already in that browser.">
          <span>Cookies</span>
          <select value={settings.cookies} onChange={(e) => yon.updateSettings({ cookies: e.target.value as CookieBrowser })}>
            {COOKIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </label>
        <label>
          <span>At once</span>
          <select value={settings.concurrency} onChange={(e) => yon.updateSettings({ concurrency: Number(e.target.value) })}>
            {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label className="check" title="If a link is a playlist (or a video inside one), download every video in it">
          <input type="checkbox" checked={settings.playlist} onChange={(e) => yon.updateSettings({ playlist: e.target.checked })} />
          <span>Whole playlist</span>
        </label>
        <label className="check" title="Closing the window keeps YonDownloader running in the tray so Ctrl+Alt+D keeps working">
          <input type="checkbox" checked={settings.closeToTray} onChange={(e) => yon.updateSettings({ closeToTray: e.target.checked })} />
          <span>Close to tray</span>
        </label>
        <div className="folder">
          <span className="path" title={settings.outputDir}>{shortPath(settings.outputDir)}</span>
          <button className="ghost" onClick={() => yon.chooseFolder()}>Change…</button>
          <button className="ghost" onClick={() => yon.openFolder()}>Open</button>
        </div>
      </section>

      <section className="queue-head">
        <div>
          Queue
          <span className="muted"> · {counts.active} downloading · {counts.waiting} waiting · {counts.done} done{counts.failed ? ` · ${counts.failed} failed` : ''}</span>
        </div>
        <button className="ghost" onClick={() => yon.clearFinished()} disabled={!s.jobs.some((j) => ['done', 'error', 'cancelled'].includes(j.status))}>
          Clear finished
        </button>
      </section>

      <section className="queue">
        {s.jobs.length === 0 && (
          <div className="empty">
            Nothing here yet. Paste a link above, or copy a link anywhere and press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>D</kbd>.
          </div>
        )}
        {[...s.jobs].reverse().map((j) => <JobRow key={j.id} j={j} />)}
      </section>
    </div>
  );
}

function JobRow({ j }: { j: Job }) {
  const active = ['starting', 'downloading', 'processing'].includes(j.status);
  const fmt = j.format === 'mp3' ? 'MP3' : j.format === 'best' ? 'Best' : `${j.format}p`;
  const details: string[] = [];
  if (j.playlistCount > 1) details.push(`Item ${j.playlistIndex}/${j.playlistCount} · ${j.completedItems} saved`);
  if (j.status === 'downloading') {
    if (j.percent >= 0) details.push(`${j.percent.toFixed(1)}%`);
    const size = j.totalBytes ? `${fmtBytes(j.downloadedBytes)} / ${fmtBytes(j.totalBytes)}` : fmtBytes(j.downloadedBytes);
    if (size) details.push(size);
    if (j.speed) details.push(`${fmtBytes(j.speed)}/s`);
    const eta = fmtEta(j.eta);
    if (eta) details.push(`${eta} left`);
  }
  if (j.status === 'done' && j.files.length > 1) details.push(`${j.files.length} files`);

  return (
    <div className={`job ${j.status}`}>
      <div className="job-main">
        <div className="job-title" title={j.url}>{j.title}</div>
        <div className="job-meta">
          <span className={`pill ${j.status}`}>{STATUS_LABEL[j.status]}</span>
          <span className="pill fmt">{fmt}</span>
          {j.playlist && <span className="pill fmt">Playlist</span>}
          <span className="muted">{details.join(' · ')}</span>
        </div>
        {active && (
          <div className="bar">
            <div className={j.status === 'processing' || j.status === 'starting' ? 'indeterminate' : ''}
              style={{ width: j.status === 'processing' || j.status === 'starting' ? '30%' : `${Math.max(0, j.percent)}%` }} />
          </div>
        )}
        {j.error && <pre className="job-error">{j.error}</pre>}
      </div>
      <div className="job-actions">
        {(active || j.status === 'queued') && <button className="ghost" onClick={() => yon.cancel(j.id)}>Cancel</button>}
        {j.status === 'done' && <button onClick={() => yon.showFile(j.id)}>Show file</button>}
        {(j.status === 'error' || j.status === 'cancelled') && <button onClick={() => yon.retry(j.id)}>Retry</button>}
        {!active && j.status !== 'queued' && <button className="ghost x" title="Remove from list" onClick={() => yon.remove(j.id)}>✕</button>}
      </div>
    </div>
  );
}
