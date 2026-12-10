import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, net, protocol, session, shell, type Session } from 'electron';
import { EXPLORER_URL, IPC, ONION_HOST, type HttpResult, type TorConfig, type TorStatus } from './ipc-contract.js';
import { P2PPipe } from './p2p-pipe.js';
import { checkSocks } from './socks.js';
import { assertStoreName, Store } from './store.js';

const ORIGIN = 'app://taker'; // never change after the first release: the renderer's storage belongs to it
const ROOT = path.join(import.meta.dirname, '..', 'dist');
const DEV_URL = process.env.VITE_DEV_SERVER_URL;
const CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; connect-src 'self' https: wss: ws:; " +
  "object-src 'none'; base-uri 'none'; frame-src 'none'";
const MAKER_TIMEOUT_MS = 90_000;
const MAX_RESPONSE = 1024 * 1024;

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let mainWindow: BrowserWindow | null = null;
let tor: TorConfig = { host: '127.0.0.1', port: 9050 };
let torSession: Session;
const pipe = new P2PPipe(() => tor);

async function serve(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const file = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname)));
  if (url.host !== 'taker' || !file.startsWith(ROOT + path.sep)) return new Response('Not found', { status: 404 });
  try {
    const response = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', CSP);
    return new Response(response.body, { status: response.status, headers });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

async function applyTorProxy() {
  // In memory only: nothing from maker traffic (cookies, cache) is written to disk.
  await torSession.setProxy({ proxyRules: `socks5://${tor.host}:${tor.port}`, proxyBypassRules: '<-loopback>' });
  await torSession.closeAllConnections();
}

async function makerPost(endpoint: unknown, body: unknown): Promise<HttpResult> {
  if (typeof endpoint !== 'string' || !ONION_HOST.test(endpoint)) throw new Error('Makers must be onion services');
  if (typeof body !== 'string' || body.length > 32 * 1024) throw new Error('Invalid request body');
  const response = await torSession.fetch(`http://${endpoint}/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body,
    signal: AbortSignal.timeout(MAKER_TIMEOUT_MS),
    credentials: 'omit',
    cache: 'no-store',
  });
  const text = await response.text();
  if (text.length > MAX_RESPONSE) throw new Error('Response too large');
  return { status: response.status, text };
}

function registerIpc(store: Store) {
  ipcMain.handle(IPC.torConfigure, async (_event, config: unknown) => {
    const { host, port } = (config ?? {}) as Partial<TorConfig>;
    if (typeof host !== 'string' || !/^[a-zA-Z0-9.\-:[\]]{1,253}$/.test(host)) throw new Error('Invalid Tor host');
    if (!Number.isInteger(port) || port! < 1 || port! > 65535) throw new Error('Invalid Tor port');
    tor = { host, port: port! };
    await applyTorProxy();
  });
  ipcMain.handle(IPC.torCheck, async (): Promise<TorStatus> => {
    try {
      await checkSocks(tor);
      return { reachable: true };
    } catch (error) {
      return { reachable: false, error: (error as Error).message };
    }
  });
  ipcMain.handle(IPC.makerPost, (_event, endpoint: unknown, body: unknown) => makerPost(endpoint, body));
  ipcMain.handle(IPC.p2pOpen, (event, endpoint: unknown) => {
    if (typeof endpoint !== 'string') throw new Error('Invalid endpoint');
    return pipe.open(event.sender, endpoint);
  });
  ipcMain.handle(IPC.p2pSend, (_event, id: unknown, line: unknown) => {
    if (typeof id !== 'number' || typeof line !== 'string') throw new Error('Invalid P2P message');
    pipe.send(id, line);
  });
  ipcMain.handle(IPC.p2pClose, (_event, id: unknown) => {
    if (typeof id === 'number') pipe.close(id);
  });
  ipcMain.handle(IPC.storeRead, (_event, name: unknown) => {
    assertStoreName(name);
    return store.read(name);
  });
  ipcMain.handle(IPC.storeWrite, (_event, name: unknown, data: unknown) => {
    assertStoreName(name);
    if (typeof data !== 'string') throw new Error('Invalid data');
    return store.write(name, data);
  });
  ipcMain.handle(IPC.storeExport, async (event, name: unknown, suggestedName: unknown) => {
    assertStoreName(name);
    const owner = BrowserWindow.fromWebContents(event.sender);
    const options = {
      defaultPath: typeof suggestedName === 'string' ? path.basename(suggestedName) : `${name}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    };
    const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    await store.exportTo(name, result.filePath);
    return result.filePath;
  });
  ipcMain.handle(IPC.openExplorer, async (_event, url: unknown) => {
    if (typeof url !== 'string' || !EXPLORER_URL.test(url)) throw new Error('Not an explorer link');
    await shell.openExternal(url);
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 640,
    autoHideMenuBar: true,
    title: 'KaspaSwap Taker',
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      devTools: !app.isPackaged,
    },
  });
  const contents = mainWindow.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => {
    const allowed = DEV_URL ? url.startsWith(DEV_URL) : url.startsWith(`${ORIGIN}/`);
    if (!allowed) event.preventDefault();
  });
  contents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) pipe.closeOwnedBy(contents);
  });
  contents.on('destroyed', () => pipe.closeOwnedBy(contents));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  void mainWindow.loadURL(DEV_URL ?? `${ORIGIN}/index.html`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(async () => {
    protocol.handle('app', serve);
    session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
      callback(permission === 'clipboard-sanitized-write');
    });
    torSession = session.fromPartition('tor-makers');
    torSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    await applyTorProxy();
    registerIpc(new Store(app.getPath('userData')));
    createWindow();
  });
}
