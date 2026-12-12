const { test, expect, snapshot, connected } = require('./window.cjs');

test('loading and empty list', async ({ page, vpn }) => {
  await expect(page.locator('#subscription-empty')).toHaveText('Loading subscriptions…');
  await expect(page.locator('#connection-status')).toHaveText('Checking VPN status…');
  await expect(page.locator('#subscription-trigger')).toBeDisabled();
  await vpn.photo('loading');
  await vpn.reply('getState', snapshot(1, { subscriptions: [], selectedId: '' }));
  await expect(page.locator('#subscription-empty')).toHaveText('No subscriptions yet.');
  await expect(page.locator('#subscription-trigger')).toBeEnabled();
  await expect(page.locator('#check-all-latency')).toBeDisabled();
  await expect(page.locator('#connection-button')).toBeDisabled();
  await vpn.photo('empty');
});

test('responsive layout, flags, long names and scrolling', async ({ page, vpn }) => {
  await vpn.reply('getState', snapshot(1));
  await expect(page.locator('img.server-flag')).toHaveCount(2);
  await expect(page.locator('.server-icon')).toHaveCount(4);
  await expect(page.locator('.next-country').first()).toHaveText('Amsterdam');
  await expect(page.locator('.next-country').nth(3)).toHaveText('Server 4');
  await expect(page.locator('.next-city').first()).toHaveText('VLESS / TCP / TLS');
  const scroll = page.locator('.subscriptions-scroll');
  for (const [width, height] of [[420, 520], [679, 560], [679, 561], [680, 560], [680, 561], [960, 620], [1080, 680]]) {
    await page.setViewportSize({ width, height });
    await scroll.evaluate(el => el.scrollTop = 0);
    await expect(page.locator('#subscription-trigger')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('#connection-button')).toBeInViewport({ ratio: 1 });
    await vpn.photo('list-' + width + 'x' + height);
    const last = page.locator('.next-server').last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 0.99 });
    if (width === 420) expect(await scroll.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  }
});

test('canvas follows connection, visibility, resize and reduced motion', async ({ page, vpn }) => {
  const canvas = page.locator('canvas');
  const pixels = () => canvas.evaluate(el => el.toDataURL());
  await vpn.reply('getState', snapshot(1));
  await expect(page.locator('#app')).toHaveAttribute('data-status', 'off');
  const off = await pixels();
  await vpn.emit(snapshot(2, connected));
  await expect(page.locator('#app')).toHaveAttribute('data-status', 'on');
  await expect.poll(async () => await pixels() !== off).toBeTruthy();
  const on = await pixels();
  await page.clock.runFor(250);
  expect(await pixels() === on).toBeTruthy();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.waitForFunction(() => !matchMedia('(prefers-reduced-motion: reduce)').matches);
  await expect.poll(async () => {
    await page.clock.runFor(250);
    return await pixels() !== on;
  }).toBeTruthy();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const hidden = await pixels();
  await page.clock.runFor(250);
  expect(await pixels() === hidden).toBeTruthy();
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(page.locator('.next-server').first()).toHaveCSS('outline-style', 'solid');
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  expect(await page.evaluate(() => control.count())).toBe(0);
});
