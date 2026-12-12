const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { readFileSync } = require('node:fs');
const { resolve, dirname } = require('node:path');
const vm = require('node:vm');

async function launch(filename = resolve('app/out/main.cjs'), timers = { setTimeout, clearTimeout }) {
  const lifecycle = [];
  const app = Object.assign(new EventEmitter(), {
    getAppPath: () => process.cwd(),
    getPath: () => 'synthetic',
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    quit: () => lifecycle.push('quit'),
  });
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill() {
      lifecycle.push('kill');
      child.emit('close');
    },
  });
  const requests = [];
  child.stdin.on('data', chunk => requests.push(JSON.parse(chunk.toString())));
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: { url: 'tunnel://app/index.html' },
    setWindowOpenHandler() {},
    send: (channel, snapshot) => events.push({ channel, snapshot }),
  });
  const events = [];
  const handlers = {};
  const ipcMain = { on: register, handle: register };
  function register(channel, handler) { handlers[channel] = handler; }
  const protocol = { registerSchemesAsPrivileged() {}, handle: register };
  class BrowserWindow extends EventEmitter {
    webContents = contents;
    loadURL() {}
  }
  const opened = [];
  const copied = [];
  const electron = {
    app, BrowserWindow, ipcMain, protocol,
    shell: { openExternal: async url => { opened.push(url); } },
    clipboard: { writeText: text => { copied.push(text); } },
  };
  const load = name => {
    if (name === 'electron') return electron;
    if (name === 'node:child_process') return { spawn: () => child };
    return require(name);
  };
  load.resolve = require('node:module').createRequire(filename).resolve;
  const entry = vm.compileFunction(readFileSync(filename, 'utf8'),
    ['require', 'process', '__dirname', 'module', 'exports', 'setTimeout', 'clearTimeout']);
  const mod = { exports: {} };
  entry(load, { platform: 'test' }, dirname(filename), mod, mod.exports, timers.setTimeout, timers.clearTimeout);
  await Promise.resolve();
  const sender = { sender: contents, senderFrame: contents.mainFrame };
  return {
    child, contents, events, handlers, electron, sender, requests, opened, copied, lifecycle,
    ready: () => handlers['vpn:state-ready'](sender),
    request: (...args) => handlers['vpn:request'](sender, ...args),
    receive: message => child.stdout.write(JSON.stringify(message) + '\n'),
  };
}

module.exports = { launch };
