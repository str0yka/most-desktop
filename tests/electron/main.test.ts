import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import type { CommandReply, VpnEvent, VpnState } from '../../src/shared/vpn';

const windowURL = 'tunnel://app/index.html';
const disconnected: VpnState = { status: 'disconnected', subscriptions: [], selectedId: '' };
const failure = { subscriptionId: 'sample', name: 'Sample', error: 'Refresh failed' };

async function launch() {
  const events: VpnEvent[] = [];
  const commands: unknown[] = [];
  const copied: string[] = [];
  const opened: string[] = [];
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stdin: new PassThrough(), kill() { child.emit('close'); },
  });
  child.stdin.on('data', line => commands.push(JSON.parse(line.toString())));
  const app = Object.assign(new EventEmitter(), {
    isPackaged: false, getAppPath: () => '.', getPath: () => '.',
    requestSingleInstanceLock: () => true, whenReady: () => Promise.resolve(),
    quit: () => app.emit('quit'),
  });
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: { url: windowURL }, setWindowOpenHandler() {},
    send(channel: string, value: VpnEvent) {
      assert.equal(channel, 'vpn:state');
      events.push(structuredClone(value));
    },
  });
  const source = { sender, senderFrame: sender.mainFrame };
  let request!: (from: unknown, ...args: unknown[]) => Promise<CommandReply> | CommandReply;
  let serve!: (request: { url: string; method: string }) => Promise<Response>;
  const ipcMain = Object.assign(new EventEmitter(), {
    handle(channel: string, handler: typeof request) {
      assert.equal(channel, 'vpn:request');
      request = handler;
    },
  });
  const electron = {
    app, ipcMain, protocol: {
      registerSchemesAsPrivileged() {},
      handle(scheme: string, handler: typeof serve) {
        assert.equal(scheme, 'tunnel');
        serve = handler;
      },
    },
    BrowserWindow: class extends EventEmitter {
      webContents = sender;
      loadURL(url: string) { assert.equal(url, windowURL); }
    },
    clipboard: { writeText: (text: string) => copied.push(text) },
    shell: { openExternal: (url: string) => opened.push(url) },
  };
  const requireMock = Object.assign((name: string) => {
    if (name === 'electron') return electron;
    if (name === 'node:child_process') return { spawn: () => child, spawnSync: () => ({ status: 0 }) };
    return require(name);
  }, { resolve: require.resolve });
  const directory = resolve('app/out');
  runInNewContext(readFileSync(resolve(directory, 'main.cjs'), 'utf8'), {
    require: requireMock, __dirname: directory, setTimeout, clearTimeout, process, URL, Response, Error,
  });
  await Promise.resolve();
  return {
    events, commands, copied, opened, child, app, source, request, serve,
    invoke: (...args: unknown[]) => request(source, ...args),
    ready: (from: unknown = source) => ipcMain.emit('vpn:state-ready', from),
    reload: () => sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }),
    receive: (message: unknown) => child.stdout.write(JSON.stringify(message) + '\n'),
  };
}

test('an early refresh failure and a subsequent worker crash both survive the ready handshake', async () => {
  const vpn = await launch();
  vpn.receive({ state: disconnected, subscriptionRefresh: failure });
  vpn.child.emit('error', new Error('test'));
  vpn.child.emit('close');
  assert.equal(vpn.events.length, 0);
  vpn.ready();
  vpn.ready();
  assert.equal((await vpn.invoke('getState')).error, 'The VPN process is unavailable. Check the build and restart Most.');
  assert.equal(vpn.events.length, 2);
  assert.deepEqual(vpn.events[0], { revision: 1, reply: false, state: disconnected, subscriptionRefresh: failure });
  const terminal = vpn.events[1];
  assert.ok('state' in terminal && terminal.workerUnavailable && terminal.state.status === 'error');
  vpn.reload();
  vpn.ready();
  assert.deepEqual(vpn.events.slice(2), [terminal]);
});

test('a crash during background refresh is one notification, even when the page reloads', async () => {
  const vpn = await launch();
  vpn.receive({ state: { ...disconnected, refreshingSubscriptionId: 'sample' } });
  vpn.child.emit('close');
  vpn.ready();
  assert.equal(vpn.events.length, 1);
  const event = vpn.events[0];
  assert.ok('state' in event && event.workerUnavailable && event.subscriptionRefresh?.error);
  assert.equal(event.subscriptionRefresh.subscriptionId, 'sample');
  vpn.reload();
  vpn.ready();
  assert.equal(vpn.events.length, 2);
  assert.deepEqual(vpn.events[1], { revision: event.revision, workerUnavailable: true, state: event.state });
});

test('worker failure settles all requests and manual refresh errors are not sent twice', async () => {
  const vpn = await launch();
  vpn.ready();
  const refresh = vpn.invoke('refreshSubscription', 'sample', 'https://example.org/%zz');
  const select = vpn.invoke('selectServer', 'sample:row');
  assert.deepEqual(vpn.commands, [
    { id: 1, method: 'refreshSubscription', value: 'sample', url: 'https://example.org/%zz' },
    { id: 2, method: 'selectServer', value: 'sample:row' },
  ]);
  vpn.receive({ state: { ...disconnected, refreshingSubscriptionId: 'sample' } });
  vpn.child.stdin.emit('error', new Error('test'));
  vpn.child.emit('close');
  assert.match((await refresh).error ?? '', /unavailable/);
  assert.match((await select).error ?? '', /unavailable/);
  assert.equal(vpn.events.length, 2);
  const terminal = vpn.events[1];
  assert.ok('state' in terminal && terminal.workerUnavailable && !terminal.subscriptionRefresh);
});

test('requests use IDs, events and replies share revisions, ping updates are separate', async () => {
  const vpn = await launch();
  vpn.ready();
  const first = vpn.invoke('getState');
  const second = vpn.invoke('removeSubscription', 'sample', false);
  assert.deepEqual(vpn.commands[1], { id: 2, method: 'removeSubscription', value: 'sample', allowDisconnect: false });
  vpn.receive({ id: 2, state: disconnected, error: 'failed' });
  const latencyUpdate = { serverId: 'sample:row', result: { status: 'success', milliseconds: 42 } };
  vpn.receive({ latencyUpdate });
  vpn.receive({ id: 1, state: disconnected });
  assert.equal((await second).error, 'failed');
  assert.equal((await first).snapshot?.revision, 3);
  assert.deepEqual(vpn.events, [
    { revision: 1, state: disconnected, reply: true },
    { revision: 2, latencyUpdate },
    { revision: 3, state: disconnected, reply: true },
  ]);
});

test('both channels require the active top frame and the app URL', async () => {
  const vpn = await launch();
  vpn.receive({ state: disconnected, subscriptionRefresh: failure });
  const { sender, senderFrame } = vpn.source;
  for (const from of [{ sender: { mainFrame: senderFrame }, senderFrame }, { sender, senderFrame: { ...senderFrame } }]) {
    vpn.ready(from);
    assert.ok((await vpn.request(from, 'getState')).error);
  }
  senderFrame.url = 'tunnel://app/another.html';
  vpn.ready();
  assert.ok((await vpn.invoke('getState')).error);
  assert.equal(vpn.events.length, 0);
  assert.equal(vpn.commands.length, 0);
  senderFrame.url = windowURL;
  vpn.ready();
  assert.equal(vpn.events.length, 1);
});

test('unknown commands and invalid IPC arguments do not reach the worker', async () => {
  const vpn = await launch();
  const tooLong = 'x'.repeat(8193);
  for (const args of [
    ['getSubscriptionURL', 'sample'], ['getSubscriptionLink', 'sample'], ['constructor'], [null],
    ['getState', 'x'], ['connect', undefined, true], ['importSubscription', tooLong], ['checkLatency', 1],
    ['refreshSubscription', 'sample', tooLong], ['removeSubscription', 'sample', 1],
    ['openSubscriptionLink', 'sample', 'unknown'], ['copySubscriptionURL', 'sample', true],
  ]) assert.ok((await vpn.invoke(...args)).error);
  assert.equal(vpn.commands.length, 0);
  const accepted = vpn.invoke('importSubscription', tooLong.slice(1));
  assert.equal(vpn.commands.length, 1);
  vpn.receive({ id: 1, state: disconnected });
  assert.ok((await accepted).snapshot);
});

test('copy and link actions stay in main and do not return URLs to the renderer', async () => {
  const vpn = await launch();
  vpn.ready();
  const copy = vpn.invoke('copySubscriptionURL', 'sample');
  const open = vpn.invoke('openSubscriptionLink', 'sample', 'support');
  assert.deepEqual(vpn.commands, [
    { id: 1, method: 'getSubscriptionURL', value: 'sample' },
    { id: 2, method: 'getSubscriptionLink', value: 'sample', linkKind: 'support' },
  ]);
  const subscriptionURL = 'https://example.org/';
  vpn.receive({ id: 1, subscriptionURL });
  vpn.receive({ id: 2, subscriptionURL });
  assert.deepEqual(Object.keys(await copy), []);
  assert.deepEqual(Object.keys(await open), []);
  assert.deepEqual(vpn.copied, [subscriptionURL]);
  for (const value of ['file:///test', 'https://user:password@example.org', 'invalid']) {
    const invalid = vpn.invoke('openSubscriptionLink', 'sample', 'website');
    vpn.receive({ id: vpn.commands.length, subscriptionURL: value });
    assert.ok((await invalid).error);
  }
  assert.deepEqual(vpn.opened, [subscriptionURL]);
  assert.equal(vpn.events.length, 0);
});

test('shutdown closes stdin, waits 15 seconds, kills a stuck worker, then quits', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const vpn = await launch();
  const kill = t.mock.method(vpn.child, 'kill');
  const quit = once(vpn.app, 'quit');
  let prevented = false;
  vpn.app.emit('before-quit', { preventDefault() { prevented = true; } });
  assert.ok(prevented && vpn.child.stdin.writableEnded);
  t.mock.timers.tick(14_999);
  assert.equal(kill.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(kill.mock.callCount(), 1);
  await quit;
});

test('the tunnel protocol serves only named assets with the intended MIME types', async () => {
  const vpn = await launch();
  const get = (url: string, method = 'GET') => vpn.serve({ url, method });
  const index = await get(windowURL);
  assert.match(index.headers.get('Content-Type') ?? '', /^text\/html/);
  const html = await index.text();
  assert.match(html, /default-src 'none'; script-src 'self'/);
  const paths = [...html.matchAll(/(?:src|href)="([^"]+\.(?:css|js|svg))"/g)].map(match => match[1]);
  assert.ok(paths.includes('renderer.js') && paths.includes('styles.css'));
  for (const path of [...paths, 'flags/de.svg', 'theme/fonts/inter.ttf', 'theme/author-logo.svg']) {
    const response = await get(new URL(path, windowURL).href);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
    const mime = path.endsWith('.css') ? 'text/css' : path.endsWith('.js') ? 'text/javascript'
      : path.endsWith('.ttf') ? 'font/ttf' : 'image/svg+xml';
    assert.ok(response.headers.get('Content-Type')?.startsWith(mime), path);
  }
  assert.equal((await get(windowURL, 'POST')).status, 404);
  for (const url of ['other/index.html', 'app/preload.cjs', 'app/../main.cjs', 'app/flags/abc.svg', 'app/index.html?x', 'app/dev-vpn.js']) {
    assert.equal((await get('tunnel://' + url)).status, 404);
  }
});

test('C11: a manual refresh orphaned by navigation reports worker failure to the new page once', async () => {
  const vpn = await launch();
  vpn.ready();
  const refresh = vpn.invoke('refreshSubscription', 'sample');
  vpn.receive({ state: { ...disconnected, refreshingSubscriptionId: 'sample' } });
  vpn.reload();
  vpn.child.emit('close');
  assert.match((await refresh).error ?? '', /unavailable/);
  vpn.ready();
  const terminal = vpn.events[1];
  assert.ok(terminal && 'state' in terminal && terminal.workerUnavailable && terminal.subscriptionRefresh?.error);
  assert.equal(terminal.subscriptionRefresh.subscriptionId, 'sample');
  vpn.reload();
  vpn.ready();
  assert.deepEqual(vpn.events[2], { revision: terminal.revision, state: terminal.state, workerUnavailable: true });
});
