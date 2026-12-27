import { contextBridge, ipcRenderer } from 'electron';
import type { NetRequest, netRequest } from './network';

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('folio', {
    netRequest: (request: NetRequest): ReturnType<typeof netRequest> =>
      ipcRenderer.invoke('folio:net-request', { url: request?.url }),
  });
}
