import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { beforeAll, expect, it, vi } from 'vitest';
import { APP_ENTRY, APP_SCHEME } from '../protocol';

// A packaged app must ignore even a well-formed development URL.
const app = Object.assign(new EventEmitter(), {
  isPackaged: true, getAppPath: () => resolve('electron/app'),
  whenReady: async () => {}, quit: vi.fn(),
});
const handle = vi.fn();
const openExternal = vi.fn(async () => {});
const registerSchemesAsPrivileged = vi.fn();
const protocolHandle = vi.fn();
const netFetch = vi.fn(async () => new Response('ok'));
const buildFromTemplate = vi.fn((template: unknown) => template);
const setApplicationMenu = vi.fn();
const windows: WindowStub[] = [];

class WindowStub extends EventEmitter {
  static getAllWindows = () => windows;
  webContents = Object.assign(new EventEmitter(), {
    mainFrame: { url: '' }, setWindowOpenHandler: vi.fn(), getURL: () => this.webContents.mainFrame.url,
  });
  close = vi.fn();
  isDestroyed = () => false;
  loadURL = vi.fn(async (url: string) => {
    this.webContents.mainFrame.url = url;
    throw Object.assign(new Error('intercepted navigation'), { code: 'ERR_ABORTED' });
  });
  constructor(readonly options: object) {
    super();
    windows.push(this);
  }
}

beforeAll(async () => {
  vi.stubEnv('FOLIO_DEV_URL', 'http://127.0.0.1:5173/');
  vi.doMock('electron', () => ({
    app,
    BrowserWindow: WindowStub,
    ipcMain: { handle },
    Menu: { buildFromTemplate, setApplicationMenu },
    net: { fetch: netFetch },
    protocol: { registerSchemesAsPrivileged, handle: protocolHandle },
    shell: { openExternal },
  }));
  await import('../main');
  vi.unstubAllEnvs();
});

it('registers privileged folio:// scheme and loads only the bundled renderer with sandbox and isolation', () => {
  expect(registerSchemesAsPrivileged).toHaveBeenCalledWith([
    expect.objectContaining({
      scheme: APP_SCHEME,
      privileges: expect.objectContaining({
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
      }),
    }),
  ]);
  expect(protocolHandle).toHaveBeenCalledWith(APP_SCHEME, expect.any(Function));

  const [win] = windows;
  expect(win.options).toMatchObject({
    title: 'Folio', width: 1280, height: 800, minWidth: 960, minHeight: 640, center: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  expect(win.loadURL).toHaveBeenCalledWith(APP_ENTRY);
  expect(win.close).not.toHaveBeenCalled();
});

it('denies popups, routes web links externally and blocks redirects', () => {
  const { webContents } = windows[0];
  const popup = webContents.setWindowOpenHandler.mock.calls[0][0];
  expect(popup({ url: 'file:///tmp/test' })).toEqual({ action: 'deny' });
  expect(popup({ url: 'https://example.org/' })).toEqual({ action: 'deny' });
  const preventDefault = vi.fn();
  webContents.emit('will-navigate', { preventDefault, url: 'http://example.org/' });
  webContents.emit('will-redirect', { preventDefault, isMainFrame: true, url: 'https://example.org/next' });
  expect(preventDefault).toHaveBeenCalledTimes(2);
  expect(openExternal.mock.calls).toEqual([['https://example.org/'], ['http://example.org/']]);
});

it('accepts IPC only from the original top-level Folio document', async () => {
  expect(handle).toHaveBeenCalledTimes(1);
  const [channel, invoke] = handle.mock.calls[0];
  expect(channel).toBe('folio:net-request');
  const sender = windows[0].webContents;
  const frame = sender.mainFrame;
  const url = frame.url;
  expect(await invoke({ sender, senderFrame: frame }, null)).toEqual({ error: 'ERR_URL' });
  expect(await invoke({ sender, senderFrame: { url } }, null)).toEqual({ error: 'ERR_SENDER' });
  expect(await invoke({ sender: { mainFrame: frame }, senderFrame: frame }, null))
    .toEqual({ error: 'ERR_SENDER' });
  frame.url = 'folio://app/other.html';
  expect(await invoke({ sender, senderFrame: frame }, null)).toEqual({ error: 'ERR_SENDER' });
  frame.url = url;
});

it('recreates a closed window on activation without duplicating IPC handlers', () => {
  app.emit('activate');
  expect(windows).toHaveLength(1);
  windows.pop()!.emit('closed');
  app.emit('window-all-closed');
  expect(app.quit).toHaveBeenCalledTimes(process.platform === 'darwin' ? 0 : 1);
  app.emit('activate');
  expect(windows).toHaveLength(1);
  expect(handle).toHaveBeenCalledTimes(1);
});
