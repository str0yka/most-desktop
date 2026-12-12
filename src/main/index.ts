import { app, BrowserWindow, ipcMain, protocol } from 'electron';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Snapshot, VpnEvent } from '../shared/vpn';
import { serveAsset, windowURL } from './assets';
import { execute } from './commands';
import { Worker } from './worker';

const appDirectory = app.getAppPath();
const tunnelDirectory = app.isPackaged ? join(process.resourcesPath, 'tunnel') : join(appDirectory, 'dist');
let window: BrowserWindow | undefined;
let worker: Worker | undefined;
let quitting = false;
let rendererReady = false;
const pendingRefreshFailures: Snapshot[] = [];
let terminal: Snapshot | undefined;

function publish(event: VpnEvent) {
  // A reload cannot recover from getState after the worker has exited.
  // Keep the terminal state for every page, but deliver each toast only once.
  if ('state' in event && event.workerUnavailable) {
    terminal = { revision: event.revision, state: event.state, workerUnavailable: true };
  }
  if (rendererReady) {
    window?.webContents.send('vpn:state', event);
  } else if ('state' in event && event.subscriptionRefresh?.error) {
    pendingRefreshFailures.push(event);
  }
}

function trusted(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) {
  return window && event.sender === window.webContents && event.senderFrame === event.sender.mainFrame &&
    event.senderFrame?.url === windowURL;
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
    if (isMainFrame && !isSameDocument) {
      rendererReady = false;
      worker?.detachRenderer();
    }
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
    const vpn = new Worker(join(tunnelDirectory, 'tunnel.exe'), join(app.getPath('userData'), 'profiles.bin'), publish);
    worker = vpn;
    ipcMain.on('vpn:state-ready', event => {
      if (!trusted(event) || rendererReady) return;
      rendererReady = true;
      const failures = pendingRefreshFailures.splice(0);
      for (const failure of failures) event.sender.send('vpn:state', failure);
      if (terminal && terminal.revision !== failures.at(-1)?.revision) {
        event.sender.send('vpn:state', terminal);
      }
    });
    ipcMain.handle('vpn:request', (event, method: unknown, value: unknown, detail: unknown) => {
      if (!trusted(event)) return { error: 'Unknown VPN command.' };
      return execute(vpn, method, value, detail);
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
