const { app, BrowserWindow, ipcMain, protocol } = require('electron');
const { spawn, spawnSync } = require('node:child_process');
const { readFile } = require('node:fs/promises');
const { dirname, join } = require('node:path');
const { createInterface } = require('node:readline');

const workerError = 'The VPN process is unavailable. Check the build and restart Most.';
const windowURL = 'tunnel://app/index.html';
const flagDirectory = join(dirname(require.resolve('flag-icons/package.json')), 'flags', '1x1');
const assets = new Map([
  [windowURL, ['index.html', 'text/html; charset=utf-8']],
  ['tunnel://app/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['tunnel://app/renderer.js', ['renderer.js', 'text/javascript; charset=utf-8']],
  ['tunnel://app/prototype/prototype.css', ['prototype/prototype.css', 'text/css; charset=utf-8']],
  ['tunnel://app/prototype/variant-d.css', ['prototype/variant-d.css', 'text/css; charset=utf-8']],
  ['tunnel://app/prototype/power-signals.css', ['prototype/power-signals.css', 'text/css; charset=utf-8']],
  ['tunnel://app/prototype/inline-subscription.css', ['prototype/inline-subscription.css', 'text/css; charset=utf-8']],
  ['tunnel://app/prototype/ascii-field.css', ['prototype/ascii-field.css', 'text/css; charset=utf-8']],
  ['tunnel://app/prototype/glass-layout.css', ['prototype/glass-layout.css', 'text/css; charset=utf-8']],
  ['tunnel://app/prototype/ascii-field.js', ['prototype/ascii-field.js', 'text/javascript; charset=utf-8']],
  ['tunnel://app/prototype/most-logo.svg', ['prototype/most-logo.svg', 'image/svg+xml']],
  ['tunnel://app/prototype/author-logo.svg', ['prototype/author-logo.svg', 'image/svg+xml']],
  ['tunnel://app/prototype/fonts/inter.ttf', ['prototype/fonts/inter.ttf', 'font/ttf']],
]);
const methods = new Set(['getState', 'importSubscription', 'selectServer', 'switchServer', 'connect', 'disconnect', 'checkLatency']);
let window;
let worker;
let quitting = false;

async function serveAsset({ url, method }) {
  if (method !== 'GET') return new Response(null, { status: 404 });
  const asset = assets.get(url);
  const flag = /^tunnel:\/\/app\/flags\/([a-z]{2})\.svg$/.exec(url);
  if (!asset && !flag) return new Response(null, { status: 404 });

  const path = asset ? join(__dirname, 'renderer', asset[0]) : join(flagDirectory, `${flag[1]}.svg`);
  const contentType = asset ? asset[1] : 'image/svg+xml';
  try {
    const content = await readFile(path);
    return new Response(content, { headers: { 'Content-Type': contentType, 'X-Content-Type-Options': 'nosniff' } });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return new Response(null, { status: 404 });
  }
}

class Worker {
  constructor(onState) {
    this.child = spawn(join(app.getAppPath(), 'dist', 'tunnel.exe'), [join(app.getPath('userData'), 'profiles.bin')], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    this.pending = new Map();
    this.requestId = 0;
    this.revision = 0;
    this.state = { status: 'disconnected', servers: [], selectedId: '' };
    this.unavailable = false;
    this.ended = new Promise((resolve) => this.child.once('close', resolve));

    const fail = () => {
      if (this.unavailable || quitting) return;
      this.unavailable = true;
      for (const complete of this.pending.values()) complete({ error: workerError });
      this.pending.clear();
      this.state = {
        ...this.state,
        status: 'error',
        connectedAt: undefined,
        error: workerError,
        latency: this.state.latency?.running ? undefined : this.state.latency,
      };
      onState({ revision: ++this.revision, state: this.state, workerUnavailable: true });
    };
    this.child.on('error', fail);
    this.child.on('close', fail);
    this.child.stdin.on('error', fail);
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      if (this.unavailable) return;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        fail();
        return;
      }
      let snapshot;
      if (message.state) {
        this.state = message.state;
        snapshot = { revision: ++this.revision, state: this.state, reply: Boolean(message.id) };
        onState(snapshot);
      } else if (message.latencyUpdate) {
        onState({ revision: ++this.revision, latencyUpdate: message.latencyUpdate });
      }
      if (message.id) {
        this.pending.get(message.id)?.({ snapshot, error: message.error });
        this.pending.delete(message.id);
      }
    });
  }

  request(method, value) {
    if (this.unavailable || quitting) return Promise.resolve({ error: workerError });
    const id = ++this.requestId;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.child.stdin.write(`${JSON.stringify({ id, method, value })}\n`);
    });
  }

  async shutdown() {
    this.child.stdin.end();
    const timeout = setTimeout(() => this.child.kill(), 15_000);
    try {
      await this.ended;
    } finally {
      clearTimeout(timeout);
    }
  }
}

function showWindow() {
  window = new BrowserWindow({
    title: 'Most',
    icon: join(__dirname, 'assets', 'most.ico'),
    backgroundColor: '#121212',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#121212', symbolColor: '#d6d6d6', height: 30 },
    width: 780,
    height: 540,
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
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.once('ready-to-show', () => window?.show());
  window.on('closed', () => { window = undefined; });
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

    Start-Process -FilePath $env:MOST_EXECUTABLE -WorkingDirectory $env:MOST_APP_DIRECTORY -ArgumentList '.' -Verb RunAs
    exit 2
  `;
  const result = spawnSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
    env: { ...process.env, MOST_EXECUTABLE: process.execPath, MOST_APP_DIRECTORY: app.getAppPath() },
    stdio: ['ignore', 'ignore', 'inherit'],
    windowsHide: true,
  });
  if (result.status === 0) return 'ready';
  if (result.status === 2) return 'relaunched';
  return 'failed';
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
    worker = new Worker((snapshot) => window?.webContents.send('vpn:state', snapshot));
    ipcMain.handle('vpn:request', (event, method, value) => {
      if (event.sender !== window?.webContents || event.senderFrame?.url !== windowURL ||
          !methods.has(method) || (method === 'checkLatency' && value !== undefined)) {
        return { error: 'Unknown VPN command.' };
      }
      if (value !== undefined && (typeof value !== 'string' || value.length > 8192)) {
        return { error: 'Check the subscription URL or choose a server from the list.' };
      }
      return worker.request(method, value);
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
