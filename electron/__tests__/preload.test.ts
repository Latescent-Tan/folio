import { afterEach, expect, it, vi } from 'vitest';
import type { FolioDesktopAPI, FolioNetRequestOptions, FolioNetResponse } from '../../src/types/folioDesktop';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('electron');
});

async function preload(isMainFrame: boolean) {
  vi.resetModules();
  vi.stubGlobal('process', Object.assign(Object.create(process), { isMainFrame }));
  const exposeInMainWorld = vi.fn<(name: string, api: FolioDesktopAPI) => void>();
  const invoke = vi.fn();
  vi.doMock('electron', () => ({
    contextBridge: { exposeInMainWorld },
    ipcRenderer: { invoke },
  }));
  await import('../preload');
  return { exposeInMainWorld, invoke };
}

it('does not expose the desktop bridge to subframes', async () => {
  const { exposeInMainWorld } = await preload(false);
  expect(exposeInMainWorld).not.toHaveBeenCalled();
});

it('exposes only the typed Folio bridge and uses fixed IPC channels', async () => {
  const { exposeInMainWorld, invoke } = await preload(true);
  expect(exposeInMainWorld).toHaveBeenCalledOnce();
  const [name, api] = exposeInMainWorld.mock.calls[0];
  expect(name).toBe('folioDesktop');
  expect(api).toStrictEqual({
    isElectron: true, platform: process.platform,
    openExternal: expect.any(Function), netRequest: expect.any(Function),
  });

  const url = 'https://example.org/sync';
  const options: FolioNetRequestOptions = {
    url, method: 'PUT', timeoutMs: 3000, headers: { 'Content-Type': 'application/octet-stream' },
    body: new Uint8Array([0, 255]),
  };
  const response: FolioNetResponse = {
    ok: true, status: 200, statusText: 'OK', headers: {}, body: new Uint8Array([1, 254]).buffer,
  };
  invoke.mockResolvedValueOnce(response).mockResolvedValueOnce(undefined);
  await expect(api.netRequest(options)).resolves.toEqual(response);
  await expect(api.openExternal(url)).resolves.toBeUndefined();
  expect(invoke.mock.calls).toEqual([
    ['folio:net-request', options],
    ['folio:open-external', url],
  ]);
});
