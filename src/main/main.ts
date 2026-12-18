// YonDownloader — Electron main process.
// Owns settings, the download queue, the tray icon and the Ctrl+Alt+D hotkey.

import {
  app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage,
  Notification, shell, Tray,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { AppState, Settings, ToolsState } from '../shared/types';
import { DownloadQueue } from './queue';
import * as tools from './tools';
import { extractUrls } from './ytdlp';

const APP_NAME = 'YonDownloader';
const HOTKEY = 'CommandOrControl+Alt+D';

app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId('com.yonathan.yondownloader');

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

// ---------- settings ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function defaultSettings(): Settings {
  return {
    outputDir: path.join(app.getPath('downloads'), APP_NAME),
    format: 'best',
    playlist: false,
    cookies: 'none',
    concurrency: 2,
    closeToTray: true,
  };
}

let settings: Settings;
function loadSettings() {
  settings = defaultSettings();
  try {
    Object.assign(settings, JSON.parse(fs.readFileSync(settingsFile(), 'utf8')));
  } catch { /* first run */ }
}
function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
  } catch (e) {
    console.error('could not save settings', e);
  }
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
});

function state(): AppState {
  return { settings, jobs: queue.jobs, tools: toolsState };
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
queue.on('change', push);

let notifiedDone = new Set<string>();
queue.on('change', () => {
  for (const j of queue.jobs) {
    if ((j.status === 'done' || j.status === 'error') && !notifiedDone.has(j.id)) {
      notifiedDone.add(j.id);
      if (win && win.isVisible() && win.isFocused()) continue;
      notify(j.status === 'done' ? 'Download finished' : 'Download failed', j.title);
    }
  }
});

function notify(title: string, body: string) {
  if (Notification.isSupported()) new Notification({ title, body, icon: iconPath() }).show();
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
    const v = await tools.ytdlpVersion();
    if (!v) throw new Error('yt-dlp is installed but would not start. Your antivirus may have blocked it.');
    set({ phase: 'ready', message: 'Ready', percent: -1, ytdlpVersion: v });
    queue.setReady(true);
  } catch (e) {
    set({ phase: 'error', message: e instanceof Error ? e.message : String(e), percent: -1 });
  }
}

async function doUpdate() {
  if (toolsState.phase !== 'ready') return;
  Object.assign(toolsState, { phase: 'updating', message: 'Updating yt-dlp…' });
  queue.setReady(false);
  push();
  try {
    await tools.updateYtdlp();
    toolsState.ytdlpVersion = await tools.ytdlpVersion();
    notify('yt-dlp', `Up to date (${toolsState.ytdlpVersion})`);
  } catch (e) {
    notify('yt-dlp update failed', e instanceof Error ? e.message : String(e));
  }
  Object.assign(toolsState, { phase: 'ready', message: 'Ready' });
  queue.setReady(true);
  push();
}

// ---------- window / tray ----------
function assetsDir() {
  return path.join(__dirname, '..', 'assets');
}
function iconPath() {
  return path.join(assetsDir(), 'icon.png');
}

function createWindow() {
  win = new BrowserWindow({
    width: 980,
    height: 720,
    minWidth: 760,
    minHeight: 520,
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

  // Links clicked inside the UI open in the user's normal browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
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

async function downloadCopiedLink() {
  const urls = extractUrls(await clipboard.readText());
  if (!urls.length) {
    notify(APP_NAME, 'No link found in your clipboard. Copy a video link first.');
    return;
  }
  queue.add(urls);
  const fmt = settings.format === 'mp3' ? 'MP3' : settings.format === 'best' ? 'best quality' : `${settings.format}p`;
  notify('Added to queue', urls.length === 1 ? `${urls[0]}\n(${fmt})` : `${urls.length} links (${fmt})`);
}

function createTray() {
  const img = nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip(APP_NAME);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Download copied link', accelerator: 'Ctrl+Alt+D', click: downloadCopiedLink },
      { type: 'separator' },
      { label: `Show ${APP_NAME}`, click: showWindow },
      { label: 'Open download folder', click: () => openOutputDir() },
      { type: 'separator' },
      { label: 'Quit', click: () => { quitting = true; app.quit(); } },
    ]),
  );
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
}

function updateTrayTooltip() {
  if (!tray) return;
  const active = queue.jobs.filter((j) => ['starting', 'downloading', 'processing'].includes(j.status));
  const queued = queue.jobs.filter((j) => j.status === 'queued').length;
  tray.setToolTip(active.length || queued ? `${APP_NAME} — ${active.length} downloading, ${queued} waiting` : APP_NAME);
}

function openOutputDir() {
  fs.mkdirSync(settings.outputDir, { recursive: true });
  shell.openPath(settings.outputDir);
}

// ---------- IPC ----------
function registerIpc() {
  ipcMain.handle('getState', () => state());
  ipcMain.handle('addUrls', (_e, text: string) => queue.add(extractUrls(String(text))));
  ipcMain.handle('updateSettings', (_e, patch: Partial<Settings>) => {
    const allowed: (keyof Settings)[] = ['format', 'playlist', 'cookies', 'concurrency', 'closeToTray'];
    for (const k of allowed) if (k in patch) (settings as any)[k] = (patch as any)[k];
    settings.concurrency = Math.max(1, Math.min(4, Number(settings.concurrency) || 2));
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
  ipcMain.handle('cancel', (_e, id: string) => queue.cancel(id));
  ipcMain.handle('retry', (_e, id: string) => queue.retry(id));
  ipcMain.handle('remove', (_e, id: string) => queue.remove(id));
  ipcMain.handle('clearFinished', () => queue.clearFinished());
  ipcMain.handle('showFile', (_e, id: string) => {
    const f = queue.firstFile(id);
    if (f && fs.existsSync(f)) shell.showItemInFolder(f);
    else openOutputDir();
  });
  ipcMain.handle('updateYtdlp', () => doUpdate());
  ipcMain.handle('retrySetup', () => setupTools());
  ipcMain.handle('pasteFromClipboard', () => clipboard.readText());
}

// ---------- lifecycle ----------
app.on('second-instance', showWindow);

app.whenReady().then(() => {
  loadSettings();
  fs.mkdirSync(settings.outputDir, { recursive: true });
  registerIpc();
  createWindow();
  createTray();
  toolsState.hotkeyOk = globalShortcut.register(HOTKEY, downloadCopiedLink);
  push();
  setupTools();

  // Test hook: YON_SCREENSHOT=<file.png> captures the window and exits (used to check the UI during development).
  const shot = process.env.YON_SCREENSHOT;
  if (shot && win) {
    if (process.env.YON_TEST_URLS) setTimeout(() => queue.add(extractUrls(process.env.YON_TEST_URLS!)), 1500);
    setTimeout(async () => {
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
});

app.on('will-quit', () => globalShortcut.unregisterAll());

app.on('window-all-closed', () => {
  if (!settings?.closeToTray || !tray) app.quit();
});
