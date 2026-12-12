const { test, expect, state, open, emit, calls, reply, fail } = require('../fixture.cjs');

const connectedAt = '2026-01-01T12:00:00Z';

function snapshot(revision, overrides) {
  return { ...state(overrides), revision };
}

test('power uses one command per activation, restores focus, and allows cancellation', async ({ page }) => {
  await open(page, state({ selectedId: '' }));
  const power = page.locator('#connection-button');
  const region = page.getByRole('region', { name: 'VPN connection' });
  const status = region.getByRole('status');
  await expect(power).toBeDisabled();
  await expect(status).toHaveText('Disconnected');
  await emit(page, snapshot(2));
  await page.keyboard.press('Tab');
  await expect(power).toBeFocused();
  await power.press('Enter');
  await expect(power).toBeDisabled();
  await expect(region).toBeFocused();
  await reply(page, 'connect', snapshot(3, { status: 'connecting' }));
  await expect(status).toHaveText('Connecting…');
  await expect(power).toHaveAccessibleName('Cancel connection');
  await expect(power).toBeFocused();
  await power.press('Enter');
  await reply(page, 'disconnect', snapshot(4));
  await expect(power).toHaveAccessibleName('Connect VPN');
  await expect(status).toHaveText('Disconnected');

  for (const [index, switching] of ['stoppingForSwitch', 'connectingForSwitch'].entries()) {
    await emit(page, snapshot(index + 5, { status: switching }));
    await expect(power).toBeDisabled();
    await expect(status).toHaveText('Disconnecting…');
  }
  expect(await calls(page)).toEqual([
    { method: 'getState', args: [] },
    { method: 'connect', args: [] },
    { method: 'disconnect', args: [] },
  ]);
});

test('an ordinary error permits retry, the timer starts on confirmation, and worker loss disables power', async ({ page }) => {
  await open(page);
  const region = page.getByRole('region', { name: 'VPN connection' });
  const power = region.locator('#connection-button');
  const timer = region.locator('time');
  await expect(timer).toHaveCSS('opacity', '0');
  await power.click();
  await fail(page, 'connect', 'Could not connect Helsinki.');
  await expect(region.getByRole('alert')).toHaveText('Could not connect Helsinki.');
  await expect(power).toBeEnabled();
  await power.click();
  await emit(page, snapshot(2, { status: 'connecting' }));
  await expect(timer).toHaveCSS('opacity', '0');
  await reply(page, 'connect', snapshot(3, { status: 'connected', connectedAt }));
  await expect(region.getByRole('status')).toHaveText('Connected');
  await expect(timer).toHaveCSS('opacity', '1');
  await expect(timer).toHaveText('00:00:00');
  await page.clock.runFor(2500);
  await expect(timer).toHaveText('00:00:02');

  await emit(page, {
    ...snapshot(4, { status: 'error', error: 'The VPN worker is unavailable.' }),
    workerUnavailable: true,
  });
  await expect(region.getByRole('status')).toHaveText('VPN error');
  await expect(region.getByRole('alert')).toHaveText('The VPN worker is unavailable.');
  await expect(power).toBeDisabled();
  await expect(timer).toHaveCSS('opacity', '0');
  expect(await calls(page)).toEqual([
    { method: 'getState', args: [] },
    { method: 'connect', args: [] },
    { method: 'connect', args: [] },
  ]);
});

async function canvasSignal(canvas) {
  return canvas.evaluate((element) => {
    const data = element.getContext('2d').getImageData(0, 0, element.width, element.height).data;
    let alpha = 0;
    for (let index = 3; index < data.length; index += 4) alpha += data[index];
    return alpha;
  });
}

async function setHidden(page, hidden) {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

test('canvas signal increases when connected and redraws to match a compact viewport with reduced motion', async ({ page }) => {
  await open(page);
  const canvas = page.locator('.next-ascii');
  await expect.poll(() => canvasSignal(canvas)).toBeGreaterThan(0);
  const off = await canvasSignal(canvas);
  await page.clock.runFor(200);
  expect(await canvasSignal(canvas)).toBe(off);
  await emit(page, snapshot(2, { status: 'connected', connectedAt }));
  await expect.poll(() => canvasSignal(canvas)).toBeGreaterThan(off);

  const oldWidth = await canvas.evaluate((element) => element.width);
  await page.setViewportSize({ width: 420, height: 520 });
  await expect.poll(() => canvas.evaluate((element) => element.width)).toBeLessThan(oldWidth);
  const geometry = await canvas.evaluate((element) => ({
    actual: [element.width, element.height],
    expected: [Math.round(element.clientWidth * devicePixelRatio), Math.round(element.clientHeight * devicePixelRatio)],
  }));
  expect(geometry.actual).toEqual(geometry.expected);
  await expect.poll(() => canvasSignal(canvas)).toBeGreaterThan(0);
});

test('forced colors retain the keyboard focus outline under reduced motion', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await open(page);
  const power = page.getByRole('button', { name: 'Connect VPN' });
  await page.keyboard.press('Tab');
  await expect(power).toBeFocused();
  await expect(power).toHaveCSS('outline-style', 'solid');
  await expect(power).toHaveCSS('outline-width', '2px');
  await power.press('Space');
  await reply(page, 'connect', snapshot(2, { status: 'connecting' }));
  await expect(power).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cancel connection' })).toBeFocused();
});

test('canvas pauses while hidden, resumes when visible and releases animation resources on pagehide', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.addInitScript(() => {
    const Native = window.ResizeObserver;
    const observed = new Set();
    window.observers = observed;
    window.ResizeObserver = class extends Native {
      observe(...args) {
        observed.add(this);
        return super.observe(...args);
      }
      disconnect() {
        observed.delete(this);
        return super.disconnect();
      }
    };
  });
  await open(page);
  const canvas = page.locator('.next-ascii');
  await expect.poll(() => page.evaluate(() => window.observers.size)).toBe(1);
  await expect.poll(() => canvasSignal(canvas)).toBeGreaterThan(0);

  await setHidden(page, true);
  const stopped = await canvasSignal(canvas);
  await page.clock.runFor(400);
  expect(await canvasSignal(canvas)).toBe(stopped);
  await page.evaluate(() => {
    const request = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    const start = window.setInterval.bind(window);
    const clear = window.clearInterval.bind(window);
    const frames = new Set();
    const intervals = new Set();
    window.activeEffects = () => [frames.size, intervals.size];
    window.requestAnimationFrame = (callback) => {
      const id = request((time) => {
        frames.delete(id);
        callback(time);
      });
      frames.add(id);
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      frames.delete(id);
      cancel(id);
    };
    window.setInterval = (...args) => {
      const id = start(...args);
      intervals.add(id);
      return id;
    };
    window.clearInterval = (id) => {
      intervals.delete(id);
      clear(id);
    };
  });
  await setHidden(page, false);
  const resumed = await canvasSignal(canvas);
  await page.clock.runFor(400);
  expect(await canvasSignal(canvas)).not.toBe(resumed);
  await emit(page, snapshot(2, { status: 'connected', connectedAt }));
  await expect.poll(() => page.evaluate(() => window.activeEffects())).toEqual([1, 1]);

  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  await expect(canvas).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.observers.size)).toBe(0);
  expect(await page.evaluate(() => window.activeEffects())).toEqual([0, 0]);
});
