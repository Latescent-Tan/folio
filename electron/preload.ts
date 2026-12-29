import { contextBridge, ipcRenderer } from 'electron';
import type { FolioDesktopAPI } from '../src/types/folioDesktop';

if (process.isMainFrame) {
  const desktop: FolioDesktopAPI = {
    isElectron: true,
    platform: process.platform,
    openExternal: url => ipcRenderer.invoke('folio:open-external', url),
    netRequest: options => ipcRenderer.invoke('folio:net-request', options),
  };
  contextBridge.exposeInMainWorld('folioDesktop', desktop);
}
