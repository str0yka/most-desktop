const assert = require('node:assert/strict');
const test = require('node:test');
const { chromium } = require('@playwright/test');
const { buildSync } = require('esbuild');

test('StrictMode keeps one power animation, observer and clock, then releases all three', async (t) => {
  const bundle = buildSync({
    stdin: {
      resolveDir: process.cwd(), loader: 'tsx',
      contents: `
        import { StrictMode } from 'react';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import { ConnectionPanel, connectionView } from './src/renderer/power/ConnectionPanel';
        const root = createRoot(document.querySelector('.app-frame'));
        window.render = (status) => {
          const state = { status, selectedId: 'demo:de', connectedAt: new Date(Date.now() - 65000).toISOString() };
          const view = connectionView(state, true, '');
          flushSync(() => root.render(<StrictMode>
            <main id="app" className="variant-d most-app" data-status={view.appearance} data-connection-status={status}>
              <ConnectionPanel loaded state={state} busy={false} unavailable={false} error="" onPower={() => {}} />
            </main>
          </StrictMode>));
        };
        window.dispose = () => root.unmount();
      `,
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    jsx: 'automatic', bundle: true, write: false,
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 960, height: 620 } });
  await page.setContent('<body data-layout="glass" data-accent="pink"><header></header><div class="app-frame"></div></body>');
  for (const style of ['theme/base', 'theme/variant-d', 'theme/power-signals', 'theme/ascii-field', 'theme/glass-layout', 'styles']) {
    await page.addStyleTag({ path: `src/renderer/${style}.css` });
  }
  await page.clock.setFixedTime(new Date('2026-03-01T10:00:00Z'));
  await page.evaluate(() => {
    const observers = new Set();
    const frames = new Set();
    const timers = new Set();
    let mounts = 0;
    window.ResizeObserver = class extends ResizeObserver {
      constructor(callback) { super(callback); observers.add(this); mounts++; }
      disconnect() { super.disconnect(); observers.delete(this); }
    };
    const request = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => {
      const id = request((now) => { frames.delete(id); callback(now); });
      frames.add(id);
      return id;
    };
    window.cancelAnimationFrame = (id) => { frames.delete(id); cancel(id); };
    const start = window.setInterval.bind(window);
    const stop = window.clearInterval.bind(window);
    window.setInterval = (...args) => { const id = start(...args); timers.add(id); return id; };
    window.clearInterval = (id) => { timers.delete(id); stop(id); };
    window.resources = () => ({ mounts, observers: observers.size, frames: frames.size, timers: timers.size });
    window.hide = (hidden) => {
      Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    window.coverage = () => {
      const canvas = document.querySelector('canvas');
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      let alpha = 0;
      for (let i = 3; i < pixels.length; i += 4) alpha += pixels[i];
      return alpha;
    };
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const resources = () => page.evaluate(() => window.resources());
  await page.evaluate(() => window.render('connected'));
  assert.deepEqual(await resources(), { mounts: 2, observers: 1, frames: 1, timers: 1 });
  assert.equal(await page.textContent('#elapsed'), '00:01:05');
  await page.focus('#connection-button');
  await page.evaluate(() => window.render('stoppingForSwitch'));
  assert.equal(await page.evaluate(() => document.activeElement.id), 'connection');
  assert.equal((await resources()).timers, 0);
  await page.evaluate(() => window.render('disconnected'));
  assert.equal(await page.evaluate(() => document.activeElement.id), 'connection-button');

  await page.evaluate(() => window.hide(true));
  assert.equal((await resources()).frames, 0);
  await page.evaluate(() => window.hide(false));
  assert.equal((await resources()).frames, 1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(() => window.resources().frames === 0, null, { polling: 20 });
  const idle = await page.evaluate(() => window.coverage());
  assert.ok(idle > 0);
  await page.evaluate(() => window.render('connected'));
  assert.ok(await page.evaluate(() => window.coverage()) > idle);
  const oldWidth = await page.evaluate(() => document.querySelector('canvas').width);
  await page.setViewportSize({ width: 420, height: 520 });
  await page.waitForFunction((width) => document.querySelector('canvas').width < width, oldWidth);
  await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' });
  await page.waitForFunction(() => window.resources().frames === 1, null, { polling: 20 });
  assert.equal(await page.isVisible('#connection-button'), true);
  await page.evaluate(() => { window.dispose(); window.hide(false); });
  assert.deepEqual(await resources(), { mounts: 2, observers: 0, frames: 0, timers: 0 });
});
