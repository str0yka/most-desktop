const { test: base, expect } = require('@playwright/test');
const { dirname, join } = require('node:path');

const renderer = join(__dirname, '../../app/out/renderer');
const flags = join(dirname(require.resolve('flag-icons/package.json')), 'flags/1x1');
const now = Date.parse('2026-03-01T10:00:00Z');

const alpha = {
  id: 'a', name: 'Alpha', lastUpdatedAt: '2026-02-28T22:59:14Z',
  updateIntervalHours: '12', usedBytes: '9007199254740993', totalBytes: '0',
  expiresAt: String(now / 1000 + 1), description: 'Scheduled maintenance on Friday',
  hasWebsiteURL: true, hasSupportURL: true,
  servers: ['🇳🇱 Amsterdam', '🇫🇮 Helsinki', 'London', '', 'A very long server name '.repeat(5)].map((name, i) => ({
    id: 'a:' + i, name, protocol: 'vless', transport: 'raw', security: 'tls',
  })),
};
const beta = {
  id: 'b', name: 'A very long provider name '.repeat(5), needsURL: true,
  servers: [{ id: 'b:0', name: 'Oslo', protocol: 'vmess', transport: '', security: '' }],
};
const connected = { status: 'connected', connectedAt: new Date(now - 3723000).toISOString() };
const failure = { subscriptionId: 'a', name: 'Alpha', error: 'Refresh failed.' };

function snapshot(revision, state = {}, fields = {}) {
  return {
    revision,
    state: { status: 'disconnected', subscriptions: [alpha, beta], selectedId: 'a:0', ...state },
    ...fields,
  };
}

// Runs before any renderer code. No IPC, system clipboard or external browser.
function installBridge() {
  const commands = [];
  const pending = new Map();
  const listeners = new Set();
  window.control = {
    commands,
    emit: event => listeners.forEach(callback => callback(event)),
    settle(method, response, error) {
      const request = pending.get(method);
      pending.delete(method);
      if (error) request.reject(new Error(error));
      else request.resolve(response);
    },
    count: () => listeners.size,
  };
  window.vpn = {
    onState(callback) {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
  };
  for (const method of [
    'getState', 'connect', 'disconnect', 'selectServer', 'switchServer',
    'checkLatency', 'checkAllLatency', 'copySubscriptionURL', 'openSubscriptionLink',
    'importSubscription', 'refreshSubscription', 'removeSubscription',
  ]) {
    window.vpn[method] = (...args) => new Promise((resolve, reject) => {
      commands.push([method, ...args]);
      pending.set(method, { resolve, reject });
    });
  }
}

const test = base.extend({
  vpn: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.route('**/*', route => {
      const { origin, pathname } = new URL(route.request().url());
      if (origin !== 'http://most.test' || !/^\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.[a-z]+$/i.test(pathname)) {
        errors.push('Unexpected request');
        return route.abort();
      }
      const path = pathname.startsWith('/flags/') ? join(flags, pathname.slice(7)) : join(renderer, pathname);
      return route.fulfill({ path, headers: { 'X-Content-Type-Options': 'nosniff' } });
    });
    await page.clock.install({ time: new Date(now - 10000) });
    await page.clock.pauseAt(new Date(now));
    await page.addInitScript(installBridge);
    await page.goto('http://most.test/index.html');

    async function calls(...expected) {
      await expect.poll(() => page.evaluate(() => control.commands)).toEqual(expected);
      await page.evaluate(() => control.commands.length = 0);
    }
    await calls(['getState']);
    expect(await page.evaluate(() => control.count())).toBe(1);
    await use({
      calls,
      emit: event => page.evaluate(data => control.emit(data), event),
      reply: (method, data) => page.evaluate(args => control.settle(...args), [method, data]),
      reject: (method, message) => page.evaluate(args => control.settle(...args), [method, null, message]),
      async photo(name) {
        await page.evaluate(async () => {
          await document.fonts.ready;
          if (![...document.fonts].some(font => font.family.includes('Inter') && font.status === 'loaded')) {
            throw new Error('Inter not loaded');
          }
          await Promise.all([...document.images].map(image => image.decode()));
        });
        await expect(page).toHaveScreenshot(name + '.png');
      },
    });
    await calls();
    expect(errors).toEqual([]);
  },
});

module.exports = { test, expect, now, alpha, beta, connected, failure, snapshot };
