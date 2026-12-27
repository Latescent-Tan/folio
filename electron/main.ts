import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  net,
  protocol,
  shell,
  type MenuItemConstructorOptions,
} from 'electron';
import { join, resolve } from 'node:path';
import { netRequest, webUrl } from './network';
import { APP_ENTRY, APP_SCHEME, createAppProtocolHandler } from './protocol';

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

const devServer = !app.isPackaged && webUrl(process.env.FOLIO_DEV_URL);
const devUrl = devServer && /^http:\/\/127\.0\.0\.1:\d+\/$/.test(devServer.href)
  ? devServer.href : undefined;
const distDir = resolve(app.getAppPath(), app.isPackaged ? '.' : '../..', 'dist');
const entry = devUrl ?? APP_ENTRY;
let mainWindow: BrowserWindow | null = null;

function isEntry(url: string) {
  return url.split('#', 1)[0] === entry;
}

function openExternal(raw: string) {
  const url = webUrl(raw);
  if (url) void shell.openExternal(url.href).catch(() => console.warn('ERR_OPEN_EXTERNAL'));
}

function installMacMenu() {
  if (process.platform !== 'darwin') return;
  const viewSubmenu: MenuItemConstructorOptions[] = [
    { role: 'reload' },
    { role: 'forceReload' },
    ...(!app.isPackaged ? [{ role: 'toggleDevTools' as const }] : []),
    { type: 'separator' },
    { role: 'resetZoom' },
    { role: 'zoomIn' },
    { role: 'zoomOut' },
    { type: 'separator' },
    { role: 'togglefullscreen' },
  ];
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'Folio',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'delete' },
        { type: 'separator' },
        { role: 'selectAll' },
      ],
    },
    { label: 'View', submenu: viewSubmenu },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'front' },
        { role: 'close' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const win = new BrowserWindow({
    title: 'Folio',
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    center: true,
    // Retain the native macOS traffic lights without overlaying the Web UI.
    titleBarStyle: 'default',
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = win;
  win.on('closed', () => { if (mainWindow === win) mainWindow = null; });
  win.on('page-title-updated', event => event.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', event => {
    if (isEntry(event.url)) return;
    event.preventDefault();
    openExternal(event.url);
  });
  win.webContents.on('will-redirect', event => {
    if (event.isMainFrame && !isEntry(event.url)) event.preventDefault();
  });

  const loading = win.loadURL(entry);
  void loading.catch((error: NodeJS.ErrnoException) => {
    // An intercepted link can abort loadURL while the page is still loading fonts.
    if (win.isDestroyed() || error.code === 'ERR_ABORTED') return;
    console.error('ERR_LOAD_FOLIO');
    if (!isEntry(win.webContents.getURL())) win.close();
  });
}

app.whenReady().then(() => {
  if (!devUrl) {
    protocol.handle(APP_SCHEME, createAppProtocolHandler(distDir, url => net.fetch(url)));
  }
  installMacMenu();
  ipcMain.handle('folio:net-request', (event, request: unknown) => {
    const frame = event.senderFrame;
    if (!frame || event.sender !== mainWindow?.webContents ||
        frame !== event.sender.mainFrame || !isEntry(frame.url)) {
      return { error: 'ERR_SENDER' };
    }
    return netRequest(request);
  });
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
