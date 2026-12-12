const { test: base, expect } = require('@playwright/test');
const { dirname, join } = require('node:path');

const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await use(page);
    expect(errors).toEqual([]);
  },
});

const renderer = process.env.MOST_UI_BASELINE || join(__dirname, '../../app/out/renderer');
const flags = join(dirname(require.resolve('flag-icons/package.json')), 'flags/1x1');

function state(overrides = {}) {
  return {
    revision: 1,
    state: {
      selectedId: 'a:1',
      status: 'disconnected',
      subscriptions: [
        {
          id: 'a', name: 'North', hasWebsiteURL: true, hasSupportURL: true,
          servers: [
            { id: 'a:1', name: '🇫🇮 Helsinki', protocol: 'vless', transport: 'raw', security: 'tls' },
            { id: 'a:2', name: 'Berlin' },
          ],
        },
        { id: 'b', name: 'South', needsURL: true, servers: [{ id: 'b:1', name: 'Paris' }] },
      ],
      ...overrides,
    },
  };
}

function installBridge(initial) {
  const calls = [];
  const listeners = new Set();
  const pending = [];
  const methods = [
    'getState', 'connect', 'disconnect', 'importSubscription', 'refreshSubscription',
    'removeSubscription', 'selectServer', 'switchServer', 'checkLatency', 'checkAllLatency',
    'copySubscriptionURL', 'openSubscriptionLink',
  ];
  window.vpn = Object.fromEntries(methods.map(method => [method, (...args) => {
    calls.push({ method, args });
    if (method === 'getState' && initial) return Promise.resolve(structuredClone(initial));
    return new Promise((resolve, reject) => pending.push({ method, resolve, reject }));
  }]));
  window.vpn.onState = callback => {
    listeners.add(callback);
    return () => listeners.delete(callback);
  };
  window.bridge = {
    calls,
    emit: snapshot => listeners.forEach(callback => callback(snapshot)),
    settle(method, value, error) {
      const index = pending.findIndex(item => item.method === method);
      if (index < 0) throw new Error('No pending ' + method);
      const [request] = pending.splice(index, 1);
      if (error) request.reject(new Error(error));
      else request.resolve(value);
    },
  };
}

async function open(page, snapshot = state()) {
  await page.clock.install({ time: new Date('2026-01-01T11:59:59Z') });
  await page.clock.pauseAt(new Date('2026-01-01T12:00:00Z'));
  await page.route('**/*', route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== 'http://most.test' || !/^\/[\w/-]+\.[a-z]+$/i.test(pathname)) return route.abort();
    const path = pathname.startsWith('/flags/') ? join(flags, pathname.slice(7)) : join(renderer, pathname);
    return route.fulfill({ path });
  });
  await page.addInitScript(installBridge, snapshot);
  await page.goto('http://most.test/index.html');
  await expect.poll(() => calls(page)).toContainEqual({ method: 'getState', args: [] });
  await page.evaluate(() => document.fonts.ready);
}

const emit = (page, snapshot) => page.evaluate(value => window.bridge.emit(value), snapshot);
const calls = page => page.evaluate(() => window.bridge.calls);
const reply = (page, method, value) =>
  page.evaluate(args => window.bridge.settle(...args), [method, value]);
const fail = (page, method, error) =>
  page.evaluate(args => window.bridge.settle(...args), [method, undefined, error]);

module.exports = { test, expect, state, open, emit, calls, reply, fail };
