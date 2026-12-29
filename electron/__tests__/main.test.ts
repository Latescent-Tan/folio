import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { APP_ENTRY, APP_SCHEME } from '../protocol';

const devUrl = 'http://127.0.0.1:5173/';
const windows: WindowStub[] = [];

class WindowStub extends EventEmitter {
  static getAllWindows = () => windows;
  webContents = Object.assign(new EventEmitter(), {
    mainFrame: { url: '' }, setWindowOpenHandler: vi.fn(), toggleDevTools: vi.fn(),
    getURL: (): string => this.webContents.mainFrame.url,
  });
  close = vi.fn();
  isMinimized = vi.fn(() => false);
  restore = vi.fn();
  show = vi.fn();
  focus = vi.fn();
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

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.doUnmock('electron');
  windows.length = 0;
});

async function boot({ isPackaged = true, lock = true, url = devUrl } = {}) {
  vi.resetModules();
  vi.stubEnv('FOLIO_DEV_URL', url);
  const app = Object.assign(new EventEmitter(), {
    isPackaged, getAppPath: () => resolve('electron/app'),
    requestSingleInstanceLock: vi.fn(() => lock),
    whenReady: vi.fn(async () => {}), quit: vi.fn(),
  });
  const handle = vi.fn();
  const openExternal = vi.fn(async () => {});
  const registerSchemesAsPrivileged = vi.fn();
  const protocolHandle = vi.fn();
  const setApplicationMenu = vi.fn();
  const send = vi.fn(async () => new Response(new Uint8Array([0, 255])));
  vi.stubGlobal('fetch', send);
  vi.doMock('electron', () => ({
    app,
    BrowserWindow: WindowStub,
    ipcMain: { handle },
    Menu: { buildFromTemplate: (template: unknown) => template, setApplicationMenu },
    net: { fetch: vi.fn() },
    protocol: { registerSchemesAsPrivileged, handle: protocolHandle },
    shell: { openExternal },
  }));
  await import('../main');
  const ipc = new Map(handle.mock.calls.map(([channel, fn]) => [channel, fn]));
  return { app, handle, ipc, openExternal, send, registerSchemesAsPrivileged, protocolHandle, setApplicationMenu };
}

it('quits a second launch before creating any windows or IPC handlers', async () => {
  const { app, handle } = await boot({ lock: false });
  expect(app.quit).toHaveBeenCalledOnce();
  expect(app.whenReady).not.toHaveBeenCalled();
  expect(handle).not.toHaveBeenCalled();
  expect(windows).toHaveLength(0);
});

it('ignores the development URL in production and only loads the sandboxed bundled renderer', async () => {
  const { app, registerSchemesAsPrivileged, protocolHandle } = await boot();
  expect(app.requestSingleInstanceLock).toHaveBeenCalledOnce();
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
    autoHideMenuBar: true,
    webPreferences: {
      preload: expect.stringMatching(/[\\/]preload\.js$/),
      contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: false,
    },
  });
  expect(win.loadURL).toHaveBeenCalledWith(APP_ENTRY);
  expect(win.close).not.toHaveBeenCalled();
  const preventDefault = vi.fn();
  win.emit('page-title-updated', { preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
});

it('loads the loopback development server and toggles DevTools once per F12 press', async () => {
  const { protocolHandle } = await boot({ isPackaged: false });
  const [win] = windows;
  expect(win.loadURL).toHaveBeenCalledWith(devUrl);
  expect(protocolHandle).not.toHaveBeenCalled();
  const preventDefault = vi.fn();
  for (const isAutoRepeat of [false, true]) {
    win.webContents.emit('before-input-event', { preventDefault }, { type: 'keyDown', key: 'F12', isAutoRepeat });
  }
  expect(preventDefault).toHaveBeenCalled();
  expect(win.webContents.toggleDevTools).toHaveBeenCalledOnce();
});

it('ignores remote servers even in development', async () => {
  await boot({ isPackaged: false, url: 'http://127.0.0.1.example.org:5173/' });
  expect(windows[0].loadURL).toHaveBeenCalledWith(APP_ENTRY);
});

it('restores and focuses the same window when a second instance starts', async () => {
  const { app } = await boot();
  const [win] = windows;
  win.isMinimized.mockReturnValueOnce(true);
  app.emit('second-instance');
  expect(win.restore).toHaveBeenCalledOnce();
  expect(win.show).toHaveBeenCalledOnce();
  expect(win.focus).toHaveBeenCalledOnce();
  expect(windows).toHaveLength(1);
});

it('denies popups, routes web links externally and blocks redirects', async () => {
  const { openExternal } = await boot();
  const { webContents } = windows[0];
  const popup = webContents.setWindowOpenHandler.mock.calls[0][0];
  expect(popup({ url: 'file:///tmp/test' })).toEqual({ action: 'deny' });
  expect(popup({ url: 'https://example.org/' })).toEqual({ action: 'deny' });
  const preventDefault = vi.fn();
  webContents.emit('will-navigate', { preventDefault, url: APP_ENTRY + '#notes' });
  expect(preventDefault).not.toHaveBeenCalled();
  webContents.emit('will-navigate', { preventDefault, url: 'http://example.org/' });
  webContents.emit('will-navigate', { preventDefault, url: 'javascript:void(0)' });
  webContents.emit('will-redirect', { preventDefault, isMainFrame: true, url: 'https://example.org/next' });
  expect(preventDefault).toHaveBeenCalledTimes(3);
  expect(openExternal.mock.calls).toEqual([['https://example.org/'], ['http://example.org/']]);
});

it('allows both IPC methods only from the current Folio main frame', async () => {
  const { ipc, openExternal, send } = await boot();
  expect([...ipc.keys()].sort()).toEqual(['folio:net-request', 'folio:open-external']);
  const sender = windows[0].webContents;
  const frame = sender.mainFrame;
  const url = 'https://example.org/';
  for (const [channel, invoke] of ipc) {
    const input = channel === 'folio:net-request' ? { url } : url;
    for (const event of [
      { sender, senderFrame: null },
      { sender, senderFrame: { url: APP_ENTRY } },
      { sender: { mainFrame: frame }, senderFrame: frame },
    ]) {
      await expect(invoke(event, input)).rejects.toThrow('ERR_SENDER');
    }
    frame.url = 'folio://app/other.html';
    await expect(invoke({ sender, senderFrame: frame }, input)).rejects.toThrow('ERR_SENDER');
    frame.url = APP_ENTRY;
  }
  expect(send).not.toHaveBeenCalled();
  expect(openExternal).not.toHaveBeenCalled();
});

it('returns native bytes and opens validated links from the trusted renderer', async () => {
  const { ipc, openExternal } = await boot();
  const sender = windows[0].webContents;
  sender.mainFrame.url += '#studio';
  const event = { sender, senderFrame: sender.mainFrame };
  const url = 'https://example.org/';
  const request = ipc.get('folio:net-request');
  const open = ipc.get('folio:open-external');
  await expect(request(event, null)).rejects.toThrow('ERR_URL');
  const result = await request(event, { url });
  expect(result.body).toBeInstanceOf(ArrayBuffer);
  expect(new Uint8Array(result.body)).toEqual(new Uint8Array([0, 255]));
  await expect(open(event, 'file:///tmp/test')).rejects.toThrow('ERR_URL');
  expect(openExternal).not.toHaveBeenCalled();
  await expect(open(event, url)).resolves.toBeUndefined();
  expect(openExternal).toHaveBeenCalledWith(url);
  openExternal.mockRejectedValueOnce(new Error('private request details'));
  await expect(open(event, url)).rejects.toThrow(/^ERR_OPEN_EXTERNAL$/);
});

it('quits after closing the last window on Windows', async () => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }));
  const { app } = await boot();
  windows.pop()!.emit('closed');
  app.emit('window-all-closed');
  expect(app.quit).toHaveBeenCalledOnce();
});

it('recreates the macOS window and rejects the previous renderer without duplicating IPC', async () => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
  const { app, handle, ipc, setApplicationMenu } = await boot();
  expect(setApplicationMenu).toHaveBeenCalledOnce();
  app.emit('activate');
  expect(windows).toHaveLength(1);
  const oldWindow = windows.pop()!;
  oldWindow.emit('closed');
  app.emit('window-all-closed');
  expect(app.quit).not.toHaveBeenCalled();
  app.emit('activate');
  expect(windows).toHaveLength(1);
  expect(handle).toHaveBeenCalledTimes(2);
  const sender = oldWindow.webContents;
  const open = ipc.get('folio:open-external');
  await expect(open({ sender, senderFrame: sender.mainFrame }, 'https://example.org/')).rejects.toThrow('ERR_SENDER');
});
