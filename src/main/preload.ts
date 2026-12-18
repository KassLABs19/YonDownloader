// Exposes a small, safe API to the React UI. The UI never gets direct Node/Electron access.
import { contextBridge, ipcRenderer } from 'electron';
import type { AppState, YonApi } from '../shared/types';

const call = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

const api: YonApi = {
  getState: call('getState') as YonApi['getState'],
  onState: (cb) => {
    const h = (_e: unknown, s: AppState) => cb(s);
    ipcRenderer.on('state', h);
    return () => ipcRenderer.removeListener('state', h);
  },
  addUrls: call('addUrls') as YonApi['addUrls'],
  updateSettings: call('updateSettings') as YonApi['updateSettings'],
  chooseFolder: call('chooseFolder') as YonApi['chooseFolder'],
  openFolder: call('openFolder') as YonApi['openFolder'],
  editJob: call('editJob') as YonApi['editJob'],
  startJob: call('startJob') as YonApi['startJob'],
  startAllReview: call('startAllReview') as YonApi['startAllReview'],
  cancel: call('cancel') as YonApi['cancel'],
  retry: call('retry') as YonApi['retry'],
  redownload: call('redownload') as YonApi['redownload'],
  remove: call('remove') as YonApi['remove'],
  clearFinished: call('clearFinished') as YonApi['clearFinished'],
  clearHistory: call('clearHistory') as YonApi['clearHistory'],
  showFile: call('showFile') as YonApi['showFile'],
  updateYtdlp: call('updateYtdlp') as YonApi['updateYtdlp'],
  retrySetup: call('retrySetup') as YonApi['retrySetup'],
  pasteFromClipboard: call('pasteFromClipboard') as YonApi['pasteFromClipboard'],
  installAppUpdate: call('installAppUpdate') as YonApi['installAppUpdate'],
  openUrl: call('openUrl') as YonApi['openUrl'],
};

contextBridge.exposeInMainWorld('yon', api);
