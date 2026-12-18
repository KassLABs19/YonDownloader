// App self-update.
// - Installed with Setup.exe: electron-updater downloads the new version in the background
//   and installs it on restart.
// - Portable (zip): we can't replace files safely, so we only show a "new version" banner
//   that links to the GitHub release.

import { app, net } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { AppUpdateState } from '../shared/types';
import { isNewerVersion } from './ytdlp';

const REPO = 'KassLABs19/YonDownloader';
const RELEASES = `https://github.com/${REPO}/releases/latest`;

export const updateState: AppUpdateState = {
  phase: 'none',
  version: '',
  percent: 0,
  url: RELEASES,
  installed: false,
};

type Notify = () => void;

export function isInstalledBuild(): boolean {
  // The zip and the installer contain the same files; only an installed copy has the NSIS uninstaller next to it.
  if (!app.isPackaged) return false;
  const dir = path.dirname(process.execPath);
  return fs.existsSync(path.join(dir, 'Uninstall YonDownloader.exe')) && fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'));
}

let updaterRef: any = null;

export async function checkForAppUpdate(onChange: Notify): Promise<void> {
  if (!app.isPackaged || process.env.YON_NO_UPDATE_CHECK) return;
  updateState.installed = isInstalledBuild();
  try {
    if (updateState.installed) {
      // required lazily so dev builds and tests don't need it
      const { autoUpdater } = require('electron-updater');
      updaterRef = autoUpdater;
      autoUpdater.autoDownload = true;
      autoUpdater.autoInstallOnAppQuit = true;
      autoUpdater.on('update-available', (i: any) => {
        Object.assign(updateState, { phase: 'downloading', version: i.version, percent: 0 });
        onChange();
      });
      autoUpdater.on('download-progress', (p: any) => {
        updateState.percent = Math.round(p.percent || 0);
        onChange();
      });
      autoUpdater.on('update-downloaded', (i: any) => {
        Object.assign(updateState, { phase: 'ready', version: i.version, percent: 100 });
        onChange();
      });
      autoUpdater.on('error', () => {
        // stay quiet: a failed background check is not worth interrupting the user for
        if (updateState.phase === 'downloading') {
          updateState.phase = 'available';
          onChange();
        }
      });
      await autoUpdater.checkForUpdates();
    } else {
      const res = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'YonDownloader' },
      });
      if (!res.ok) return;
      const rel: any = await res.json();
      const version = String(rel.tag_name || '').replace(/^v/, '');
      if (version && isNewerVersion(version, app.getVersion())) {
        Object.assign(updateState, { phase: 'available', version, url: rel.html_url || RELEASES });
        onChange();
      }
    }
  } catch {
    /* offline or rate-limited: try again next launch */
  }
}

export function installNow(): boolean {
  if (updateState.phase === 'ready' && updaterRef) {
    updaterRef.quitAndInstall(false, true);
    return true;
  }
  return false;
}
