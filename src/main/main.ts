// YonDownloader — Electron main process.
// Owns settings, history, the download queue, the tray icon, the Ctrl+Alt+D hotkey,
// the clipboard watcher and update checks.

import {
  app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage,
  Notification, shell, Tray,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { AppState, Job, JobPatch, Settings, ToolsState } from '../shared/types';
import { DownloadQueue } from './queue';
import * as tools from './tools';
import { checkForAppUpdate, installNow, updateState } from './updater';
import { extractUrls, isLikelyVideoUrl } from './ytdlp';

const APP_NAME = 'YonDownloader';
const HOTKEY = 'CommandOrControl+Alt+D';
const DAY = 24 * 60 * 60 * 1000;

app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId('com.yonathan.yondownloader');

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

// ---------- settings & history ----------
const userFile = (name: string) => path.join(app.getPath('userData'), name);

function defaultSettings(): Settings {
  return {
    outputDir: path.join(app.getPath('downloads'), APP_NAME),
    format: 'best',
    playlist: false,
    cookies: 'none',
    concurrency: 2,
    closeToTray: true,
    reviewBeforeDownload: true,
    watchClipboard: false,
    embedSubs: false,
    subLangs: 'en.*',
    embedThumbnail: true,
    embedMetadata: false,
    preciseClips: false,
    rateLimit: '',
    filenamePreset: 'smart',
    customTemplate: '%(uploader)s - %(title)s',
    autoUpdateYtdlp: true,
    lastYtdlpCheck: 0,
  };
}

let settings: Settings = defaultSettings();

function readJson<T>(name: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(userFile(name), 'utf8')) as T;
  } catch {
    return null;
  }
}

function writeJson(name: string, data: unknown) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    const tmp = userFile(name + '.tmp');
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, userFile(name)); // atomic-ish so a crash can't leave half a file
  } catch (e) {
    console.error('could not save', name, e);
  }
}

const saveSettings = () => writeJson('settings.json', settings);

let saveTimer: NodeJS.Timeout | null = null;
function saveHistorySoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    writeJson('history.json', queue.serialize());
  }, 1500);
}

// ---------- state ----------
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let trayHintShown = false;

const toolsState: ToolsState = { phase: 'checking', message: 'Checking tools…', percent: -1, ytdlpVersion: '', hotkeyOk: false };

const queue = new DownloadQueue({
  ytdlp: tools.ytdlpPath,
  ffmpegDir: tools.binDir,
  settings: () => settings,
  stagingDir: () => path.join(app.getPath('userData'), 'staging'),
});

function state(): AppState {
  return { appVersion: app.getVersion(), settings, jobs: queue.jobs, tools: toolsState, update: updateState };
}

let pushPending = false;
function push() {
  if (pushPending) return;
  pushPending = true;
  setImmediate(() => {
    pushPending = false;
    if (win && !win.isDestroyed()) win.webContents.send('state', state());
    updateTrayTooltip();
  });
}

const notified = new Set<string>();
queue.on('change', () => {
  push();
  saveHistorySoon();
  for (const j of queue.jobs) {
    if ((j.status === 'done' || j.status === 'error') && !notified.has(j.id)) {
      notified.add(j.id);
      if (win && win.isVisible() && win.isFocused()) continue;
      notify(j.status === 'done' ? 'Download finished' : 'Download failed', j.title);
    }
  }
});

function notify(title: string, body: string, onClick?: () => void) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: iconPath() });
  if (onClick) n.on('click', onClick);
  n.show();
}

// ---------- tools setup ----------
async function setupTools() {
  const set = (p: Partial<ToolsState>) => { Object.assign(toolsState, p); push(); };
  queue.setReady(false);
  try {
    set({ phase: 'checking', message: 'Checking tools…', percent: -1 });
    const have = tools.toolsPresent();
    if (!have.ytdlp) {
      set({ phase: 'downloading', message: 'First-time setup: downloading yt-dlp…', percent: 0 });
      await tools.installYtdlp((pct, mb) => set({ percent: pct, message: `First-time setup: downloading yt-dlp… ${mb.toFixed(1)} MB` }));
      settings.lastYtdlpCheck = Date.now();
      saveSettings();
    }
    if (!have.ffmpeg) {
      set({ phase: 'downloading', message: 'First-time setup: downloading ffmpeg (about 200 MB, one time only)…', percent: 0 });
      await tools.installFfmpeg((pct, mb) =>
        set({
          percent: pct,
          message: pct < 0 && mb === 0 ? 'First-time setup: unpacking ffmpeg…' : `First-time setup: downloading ffmpeg… ${mb.toFixed(0)} MB`,
        }),
      );
    }
    // Daily automatic update: sites change often and an old yt-dlp is the #1 cause of failures.
    if (settings.autoUpdateYtdlp && Date.now() - settings.lastYtdlpCheck > DAY) {
      set({ phase: 'updating', message: 'Checking for a newer yt-dlp…', percent: -1 });
      try {
        await tools.updateYtdlp();
      } catch { /* offline: keep the current version */ }
      settings.lastYtdlpCheck = Date.now();
      saveSettings();
    }
    const v = await tools.ytdlpVersion();
    if (!v) throw new Error('yt-dlp is installed but would not start. Your antivirus may have blocked it.');
    set({ phase: 'ready', message: 'Ready', percent: -1, ytdlpVersion: v });
    queue.setReady(true);
  } catch (e) {
    set({ phase: 'error', message: e instanceof Error ? e.message : String(e), percent: -1 });
  }
}

async function manualYtdlpUpdate() {
  if (toolsState.phase !== 'ready') return;
  if (queue.hasActive()) {
    notify('yt-dlp', 'Wait for the current downloads to finish, then update.');
    return;
  }
  Object.assign(toolsState, { phase: 'updating', message: 'Updating yt-dlp…' });
  queue.setReady(false);
  push();
  try {
    await tools.updateYtdlp();
    toolsState.ytdlpVersion = await tools.ytdlpVersion();
    settings.lastYtdlpCheck = Date.now();
    saveSettings();
    notify('yt-dlp', `Up to date (${toolsState.ytdlpVersion})`);
  } catch (e) {
    notify('yt-dlp update failed', e instanceof Error ? e.message : String(e));
  }
  Object.assign(toolsState, { phase: 'ready', message: 'Ready' });
  queue.setReady(true);
  push();
}

// ---------- window / tray ----------
const assetsDir = () => path.join(__dirname, '..', 'assets');
const iconPath = () => path.join(assetsDir(), 'icon.png');

function createWindow() {
  win = new BrowserWindow({
    width: 1040,
    height: 860,
    minWidth: 780,
    minHeight: 560,
    title: APP_NAME,
    backgroundColor: '#000000',
    icon: iconPath(),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.setMenu(null);
  win.loadFile(path.join(__dirname, 'index.html'));
  win.once('ready-to-show', () => {
    if (!process.argv.includes('--hidden')) win?.show();
  });

  // Links never open inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  win.on('close', (e) => {
    if (!quitting && settings.closeToTray && tray) {
      e.preventDefault();
      win?.hide();
      if (!trayHintShown) {
        trayHintShown = true;
        notify(APP_NAME, 'Still running in the tray. Right-click the tray icon → Quit to exit.');
      }
    }
  });
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function formatLabel() {
  return settings.format === 'mp3' ? 'MP3' : settings.format === 'best' ? 'best quality' : `${settings.format}p`;
}

async function downloadCopiedLink() {
  const urls = extractUrls(await clipboard.readText());
  if (!urls.length) {
    notify(APP_NAME, 'No link found in your clipboard. Copy a video link first.');
    return;
  }
  queue.add(urls, true);
  notify('Added to queue', urls.length === 1 ? `${urls[0]}\n(${formatLabel()})` : `${urls.length} links (${formatLabel()})`);
}

function createTray() {
  const img = nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip(APP_NAME);
  rebuildTrayMenu();
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
}

function rebuildTrayMenu() {
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Download copied link', accelerator: 'Ctrl+Alt+D', click: downloadCopiedLink },
      {
        label: 'Watch clipboard for video links',
        type: 'checkbox',
        checked: settings.watchClipboard,
        click: (item) => { settings.watchClipboard = item.checked; saveSettings(); push(); },
      },
      { type: 'separator' },
      { label: `Show ${APP_NAME}`, click: showWindow },
      { label: 'Open download folder', click: () => openOutputDir() },
      { type: 'separator' },
      { label: 'Quit', click: () => { quitting = true; app.quit(); } },
    ]),
  );
}

function updateTrayTooltip() {
  if (!tray) return;
  const active = queue.jobs.filter((j) => ['starting', 'downloading', 'processing'].includes(j.status)).length;
  const queued = queue.jobs.filter((j) => j.status === 'queued').length;
  tray.setToolTip(active || queued ? `${APP_NAME} — ${active} downloading, ${queued} waiting` : APP_NAME);
}

function openOutputDir() {
  fs.mkdirSync(settings.outputDir, { recursive: true });
  shell.openPath(settings.outputDir);
}

// ---------- clipboard watcher ----------
let lastClip = '';
let clipBusy = false;
async function pollClipboard() {
  if (!settings.watchClipboard || clipBusy) return;
  clipBusy = true;
  try {
    const text = (await clipboard.readText()).slice(0, 5000);
    if (text === lastClip) return;
    const first = lastClip === '' && text !== '';
    lastClip = text;
    if (first) return; // don't react to whatever was already copied when watching started
    if (win?.isFocused()) return; // the user is pasting into the app itself
    const recent = new Set(queue.jobs.filter((j) => Date.now() - j.addedAt < 10 * 60 * 1000).map((j) => j.url));
    const urls = extractUrls(text).filter((u) => isLikelyVideoUrl(u) && !recent.has(u));
    if (!urls.length) return;
    notify(
      'Video link copied',
      `Click to download (${formatLabel()})\n${urls[0]}${urls.length > 1 ? ` + ${urls.length - 1} more` : ''}`,
      () => {
        queue.add(urls, !settings.reviewBeforeDownload);
        if (settings.reviewBeforeDownload) showWindow();
      },
    );
  } catch {
    /* clipboard busy in another app; try next tick */
  } finally {
    clipBusy = false;
  }
}

// ---------- IPC ----------
const SETTABLE: (keyof Settings)[] = [
  'format', 'playlist', 'cookies', 'concurrency', 'closeToTray', 'reviewBeforeDownload', 'watchClipboard',
  'embedSubs', 'subLangs', 'embedThumbnail', 'embedMetadata', 'preciseClips', 'rateLimit', 'filenamePreset', 'customTemplate', 'autoUpdateYtdlp',
];

function registerIpc() {
  ipcMain.handle('getState', () => state());
  ipcMain.handle('addUrls', (_e, text: string) => queue.add(extractUrls(String(text))));
  ipcMain.handle('updateSettings', (_e, patch: Partial<Settings>) => {
    for (const k of SETTABLE) if (k in patch) (settings as any)[k] = (patch as any)[k];
    settings.concurrency = Math.max(1, Math.min(4, Number(settings.concurrency) || 2));
    settings.subLangs = String(settings.subLangs || 'en.*').slice(0, 60);
    settings.customTemplate = String(settings.customTemplate || '').slice(0, 200);
    if ('watchClipboard' in patch) {
      lastClip = '';
      rebuildTrayMenu();
    }
    saveSettings();
    queue.pump();
    push();
  });
  ipcMain.handle('chooseFolder', async () => {
    if (!win) return;
    const r = await dialog.showOpenDialog(win, {
      title: 'Choose download folder',
      defaultPath: settings.outputDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (!r.canceled && r.filePaths[0]) {
      settings.outputDir = r.filePaths[0];
      saveSettings();
      push();
    }
  });
  ipcMain.handle('openFolder', () => openOutputDir());
  ipcMain.handle('editJob', (_e, id: string, patch: JobPatch) => queue.edit(id, patch));
  ipcMain.handle('startJob', (_e, id: string) => queue.startReviewed(id));
  ipcMain.handle('startAllReview', () => queue.startAllReviewed());
  ipcMain.handle('cancel', (_e, id: string) => queue.cancel(id));
  ipcMain.handle('retry', (_e, id: string) => queue.retry(id));
  ipcMain.handle('redownload', (_e, id: string) => queue.redownload(id));
  ipcMain.handle('remove', (_e, id: string) => queue.remove(id));
  ipcMain.handle('clearFinished', () => queue.clearFinished());
  ipcMain.handle('clearHistory', () => queue.clearHistory());
  ipcMain.handle('showFile', (_e, id: string) => {
    const f = queue.lastFile(id);
    if (f && fs.existsSync(f)) shell.showItemInFolder(f);
    else openOutputDir();
  });
  ipcMain.handle('updateYtdlp', () => manualYtdlpUpdate());
  ipcMain.handle('retrySetup', () => setupTools());
  ipcMain.handle('pasteFromClipboard', () => clipboard.readText());
  ipcMain.handle('installAppUpdate', () => {
    if (installNow()) quitting = true;
  });
  ipcMain.handle('openUrl', (_e, url: string) => {
    if (typeof url === 'string' && url.startsWith('https://github.com/KassLABs19/YonDownloader')) shell.openExternal(url);
  });
}

// ---------- lifecycle ----------
app.on('second-instance', showWindow);

app.whenReady().then(() => {
  const saved = readJson<Partial<Settings>>('settings.json');
  if (saved) Object.assign(settings, saved);
  fs.mkdirSync(settings.outputDir, { recursive: true });
  const history = readJson<Job[]>('history.json');
  if (Array.isArray(history)) queue.load(history);

  registerIpc();
  createWindow();
  createTray();
  toolsState.hotkeyOk = globalShortcut.register(HOTKEY, downloadCopiedLink);
  push();

  // Smoke test used by CI on a real Windows machine: open the window, confirm the UI rendered, exit.
  const smoke = process.env.YON_SMOKE_TEST;
  if (smoke) {
    win!.webContents.once('did-finish-load', async () => {
      await new Promise((r) => setTimeout(r, 1500));
      const ok = await win!.webContents.executeJavaScript(`!!document.querySelector('.app header')`);
      fs.writeFileSync(smoke, ok ? `ok ${app.getVersion()}` : 'ui-missing');
      quitting = true;
      app.quit();
    });
    return;
  }

  setupTools();
  setInterval(pollClipboard, 1200);
  setTimeout(() => checkForAppUpdate(push), 5000);

  // Dev hook: YON_SCREENSHOT=<file.png> captures the window and exits (used for README screenshots).
  const shot = process.env.YON_SCREENSHOT;
  if (shot && win) {
    if (process.env.YON_TEST_URLS) setTimeout(() => queue.add(extractUrls(process.env.YON_TEST_URLS!)), 1500);
    if (process.env.YON_TEST_QUICK) setTimeout(() => queue.add(extractUrls(process.env.YON_TEST_QUICK!), true), 1500);
    setTimeout(async () => {
      if (process.env.YON_TEST_JS) await win!.webContents.executeJavaScript(process.env.YON_TEST_JS).catch(() => {});
      await new Promise((r) => setTimeout(r, 600));
      const img = await win!.webContents.capturePage();
      fs.writeFileSync(shot, img.toPNG());
      quitting = true;
      app.quit();
    }, Number(process.env.YON_SCREENSHOT_DELAY || 4000));
  }
});

app.on('before-quit', () => {
  quitting = true;
  queue.killAll();
  writeJson('history.json', queue.serialize());
});

app.on('will-quit', () => globalShortcut.unregisterAll());

app.on('window-all-closed', () => {
  if (!settings.closeToTray || !tray) app.quit();
});
