// Exposes a small, safe API to the React UI. The UI never gets direct Node/Electron access.
import { contextBridge, ipcRenderer } from 'electron';
import type { AppState, YonApi } from '../shared/types';

const api: YonApi = {
  getState: () => ipcRenderer.invoke('getState'),
  onState: (cb) => {
    const h = (_e: unknown, s: AppState) => cb(s);
    ipcRenderer.on('state', h);
    return () => ipcRenderer.removeListener('state', h);
  },
  addUrls: (text) => ipcRenderer.invoke('addUrls', text),
  updateSettings: (patch) => ipcRenderer.invoke('updateSettings', patch),
  chooseFolder: () => ipcRenderer.invoke('chooseFolder'),
  openFolder: () => ipcRenderer.invoke('openFolder'),
  cancel: (id) => ipcRenderer.invoke('cancel', id),
  retry: (id) => ipcRenderer.invoke('retry', id),
  remove: (id) => ipcRenderer.invoke('remove', id),
  clearFinished: () => ipcRenderer.invoke('clearFinished'),
  showFile: (id) => ipcRenderer.invoke('showFile', id),
  updateYtdlp: () => ipcRenderer.invoke('updateYtdlp'),
  retrySetup: () => ipcRenderer.invoke('retrySetup'),
  pasteFromClipboard: () => ipcRenderer.invoke('pasteFromClipboard'),
};

contextBridge.exposeInMainWorld('yon', api);
