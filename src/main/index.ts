import { app, BrowserWindow, clipboard, ipcMain, protocol, shell } from 'electron';
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { LinkKind, Snapshot, VpnCommand, VpnEvent } from '../shared/vpn';
import { Worker } from './worker';

const appDirectory = app.getAppPath();
const tunnelDirectory = app.isPackaged ? join(process.resourcesPath, 'tunnel') : join(appDirectory, 'dist');
const windowURL = 'tunnel://app/index.html';
const flagDirectory = join(dirname(require.resolve('flag-icons/package.json')), 'flags', '1x1');
const assets = new Map<string, [string, string]>([
  [windowURL, ['index.html', 'text/html; charset=utf-8']],
  ['tunnel://app/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['tunnel://app/renderer.js', ['renderer.js', 'text/javascript; charset=utf-8']],
  ['tunnel://app/base.css', ['base.css', 'text/css; charset=utf-8']],
  ['tunnel://app/variant-d.css', ['variant-d.css', 'text/css; charset=utf-8']],
  ['tunnel://app/power-signals.css', ['power-signals.css', 'text/css; charset=utf-8']],
  ['tunnel://app/inline-subscription.css', ['inline-subscription.css', 'text/css; charset=utf-8']],
  ['tunnel://app/ascii-field.css', ['ascii-field.css', 'text/css; charset=utf-8']],
  ['tunnel://app/glass-layout.css', ['glass-layout.css', 'text/css; charset=utf-8']],
  ['tunnel://app/most-logo.svg', ['most-logo.svg', 'image/svg+xml']],
  ['tunnel://app/author-logo.svg', ['author-logo.svg', 'image/svg+xml']],
  ['tunnel://app/fonts/inter.ttf', ['fonts/inter.ttf', 'font/ttf']],
]);
const methods = {
  getState: false, connect: false, disconnect: false, checkAllLatency: false,
  importSubscription: true, refreshSubscription: true, removeSubscription: true,
  copySubscriptionURL: true, selectServer: true, switchServer: true, checkLatency: true,
  openSubscriptionLink: true,
} satisfies Record<VpnCommand, boolean>;

function isCommand(method: unknown): method is VpnCommand {
  return typeof method === 'string' && Object.hasOwn(methods, method);
}

function isWindow(event: IpcMainEvent | IpcMainInvokeEvent) {
  return event.sender === window?.webContents && event.senderFrame === event.sender.mainFrame &&
    event.senderFrame?.url === windowURL;
}

let window: BrowserWindow | undefined;
let worker: Worker;
let quitting = false;
let rendererReady = false;
const pendingRefreshFailures: Snapshot[] = [];
let terminal: Snapshot | undefined;

function publishSnapshot(snapshot: VpnEvent) {
  if ('state' in snapshot && snapshot.workerUnavailable) {
    // Every new document needs the final state. A refresh notice belongs to one document only.
    terminal = { ...snapshot, subscriptionRefresh: undefined };
  }
  if (rendererReady) {
    window?.webContents.send('vpn:state', snapshot);
  } else if ('state' in snapshot && snapshot.subscriptionRefresh?.error) {
    pendingRefreshFailures.push(snapshot);
  }
}

async function serveAsset({ url, method }: Request) {
  if (method !== 'GET') return new Response(null, { status: 404 });
  const asset = assets.get(url);
  const flag = /^tunnel:\/\/app\/flags\/([a-z]{2})\.svg$/.exec(url);
  if (!asset && !flag) return new Response(null, { status: 404 });

  const path = asset ? join(__dirname, 'renderer', asset[0]) : join(flagDirectory, `${flag![1]}.svg`);
  const contentType = asset ? asset[1] : 'image/svg+xml';
  try {
    const content = await readFile(path);
    return new Response(content, { headers: { 'Content-Type': contentType, 'X-Content-Type-Options': 'nosniff' } });
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    return new Response(null, { status: 404 });
  }
}

async function copySubscriptionURL(id: string) {
  const { subscriptionURL, error } = await worker.request('getSubscriptionURL', id);
  if (error) return { error };
  if (typeof subscriptionURL !== 'string' || !subscriptionURL) {
    return { error: 'The subscription URL is unavailable.' };
  }
  try {
    await clipboard.writeText(subscriptionURL);
    return {};
  } catch {
    return { error: 'Could not copy the subscription URL.' };
  }
}

async function openSubscriptionLink(id: string, kind: LinkKind) {
  const { subscriptionURL, error } = await worker.request('getSubscriptionLink', id, { linkKind: kind });
  if (error) return { error };
  const address = typeof subscriptionURL === 'string' ? URL.parse(subscriptionURL) : null;
  if (typeof subscriptionURL !== 'string' || !address?.hostname || !/^https?:\/\//i.test(subscriptionURL) || address.username || address.password) {
    return { error: 'The subscription link is unavailable.' };
  }
  try {
    await shell.openExternal(address.href);
    return {};
  } catch {
    return { error: 'Could not open the subscription link.' };
  }
}

function showWindow() {
  window = new BrowserWindow({
    title: 'Most',
    icon: join(__dirname, '..', 'assets', 'most.ico'),
    backgroundColor: '#121212',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#121212', symbolColor: '#d6d6d6', height: 30 },
    width: 960,
    height: 620,
    minWidth: 420,
    minHeight: 520,
    maxWidth: 1080,
    maxHeight: 680,
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  window.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) rendererReady = false;
  });
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.once('ready-to-show', () => window?.show());
  window.on('closed', () => {
    rendererReady = false;
    window = undefined;
  });
  window.loadURL(windowURL);
}

function prepareWindowsLaunch() {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot) return 'failed';

  const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = `
    $ErrorActionPreference = 'Stop'
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 0 }

    $launchOptions = @{
      FilePath = $env:MOST_EXECUTABLE
      WorkingDirectory = $env:MOST_APP_DIRECTORY
      Verb = 'RunAs'
    }
    if ($env:MOST_APP_ARGUMENT) { $launchOptions.ArgumentList = $env:MOST_APP_ARGUMENT }
    Start-Process @launchOptions
    exit 2
  `;
  const result = spawnSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
    env: {
      ...process.env,
      MOST_EXECUTABLE: process.execPath,
      MOST_APP_DIRECTORY: app.isPackaged ? dirname(process.execPath) : appDirectory,
      MOST_APP_ARGUMENT: app.isPackaged ? '' : '.',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
    windowsHide: true,
  });
  if (result.status === 0) return 'ready';
  if (result.status === 2) return 'relaunched';
  return 'failed';
}

if (app.isPackaged) {
  const userData = join(app.getPath('appData'), 'tunnel-vpn');
  mkdirSync(userData, { recursive: true });
  app.setPath('userData', userData);
}

const launch = process.platform === 'win32' ? prepareWindowsLaunch() : 'ready';
if (launch === 'relaunched') {
  app.exit(0);
} else if (launch === 'failed') {
  console.error('Most could not start with administrator privileges.');
  app.exit(1);
} else if (app.requestSingleInstanceLock()) {
  protocol.registerSchemesAsPrivileged([{ scheme: 'tunnel', privileges: { standard: true, secure: true } }]);
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.whenReady().then(() => {
    protocol.handle('tunnel', serveAsset);
    worker = new Worker(tunnelDirectory, join(app.getPath('userData'), 'profiles.bin'), publishSnapshot);
    ipcMain.on('vpn:state-ready', (event) => {
      if (!isWindow(event) || rendererReady) return;
      rendererReady = true;
      const failures = pendingRefreshFailures.splice(0);
      for (const snapshot of failures) window?.webContents.send('vpn:state', snapshot);
      if (terminal && failures.at(-1)?.revision !== terminal.revision) {
        window?.webContents.send('vpn:state', terminal);
      }
    });
    ipcMain.handle('vpn:request', (event, method: unknown, value: unknown, detail: unknown) => {
      if (!isWindow(event) || !isCommand(method)) return { error: 'Unknown VPN command.' };
      if (!methods[method]) {
        if (value !== undefined) return { error: 'Check the subscription URL or choose a server from the list.' };
        if (detail !== undefined) return { error: 'Check the subscription action and try again.' };
        return worker.request(method);
      }
      if (typeof value !== 'string' || value.length > 8192) {
        return { error: 'Check the subscription URL or choose a server from the list.' };
      }
      if (method === 'openSubscriptionLink') {
        if (detail === 'website' || detail === 'support') return openSubscriptionLink(value, detail);
      } else if (detail === undefined) {
        if (method === 'copySubscriptionURL') return copySubscriptionURL(value);
        return worker.request(method, value);
      }
      if (method === 'refreshSubscription' && typeof detail === 'string' && detail.length <= 8192) {
        return worker.request(method, value, { url: detail });
      }
      if (method === 'removeSubscription' && typeof detail === 'boolean') {
        return worker.request(method, value, { allowDisconnect: detail });
      }
      return { error: 'Check the subscription action and try again.' };
    });
    showWindow();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (!worker || quitting) return;
    event.preventDefault();
    quitting = true;
    worker.shutdown().finally(() => app.quit());
  });
} else {
  app.quit();
}
