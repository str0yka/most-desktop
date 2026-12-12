const { test, expect, state, open, emit, calls, reply, fail } = require('../fixture.cjs');

async function screenshot(page, name) {
  const fonts = await page.evaluate(async () => {
    const inter = await document.fonts.load('14px Inter');
    await document.fonts.ready;
    // The renderer replaces flag placeholders after the image load event.
    await Promise.all([...document.images].map((image) => image.decode()));
    return inter.some((font) => font.family === 'Inter' && font.status === 'loaded');
  });
  expect(fonts).toBe(true);
  await expect(page).toHaveScreenshot(name, { animations: 'disabled', threshold: 0 });
}

async function expectCommands(page, ...expected) {
  await expect.poll(async () => (await calls(page))
    .filter(({ method }) => method !== 'getState')).toEqual(expected);
}

test('loading while getState is pending', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 520 });
  await open(page, null);
  await expect(page.getByText('Loading subscriptions…')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect VPN' })).toBeDisabled();
  await expect(page.locator('#subscription-trigger')).toBeDisabled();
  await screenshot(page, 'loading-420x520.png');
  await expect.poll(async () => (await calls(page)).map(({ method }) => method)).toEqual(['getState']);
});

test('empty list and focused import form', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 520 });
  await open(page, state({ subscriptions: [], selectedId: '' }));
  await expect(page.getByText('No subscriptions yet.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect VPN' })).toBeDisabled();
  await screenshot(page, 'empty-420x520.png');

  await page.locator('#subscription-trigger').click();
  const url = page.getByLabel('VPN provider URL');
  await expect(url).toBeFocused();
  await expect(page.locator('#import-button')).toBeDisabled();
  await screenshot(page, 'import-420x520.png');
  await expectCommands(page);
});

const sizes = [
  { width: 420, height: 520, sideBySide: false, compact: true },
  { width: 960, height: 620, sideBySide: true, compact: false },
  { width: 1080, height: 680, sideBySide: true, compact: false },
  { width: 679, height: 620, sideBySide: false, compact: false },
  { width: 680, height: 620, sideBySide: true, compact: false },
  { width: 420, height: 560, sideBySide: false, compact: true },
  { width: 420, height: 561, sideBySide: false, compact: false },
];

for (const { width, height, sideBySide, compact } of sizes) {
  test(`subscription layout at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const [north, south] = state().state.subscriptions;
    const name = 'North Atlantic Satellites and International Test Connections';
    const longName = 'Helsinki — Experimental Double-Hop Gateway Reserved for Regional Test Sessions';
    const server = { ...north.servers[0], name: `🇫🇮 ${longName}`, protocol: 'vless', transport: 'raw', security: 'tls' };
    const servers = [server, ...north.servers.slice(1), ...Array.from({ length: 12 }, (_, index) => ({
      id: `a:extra-${index}`, name: `Backup gateway ${index + 1}`,
    }))];
    await open(page, state({ subscriptions: [{ ...north, name, servers }, south] }));

    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'South', exact: true })).toBeAttached();
    await expect(page.locator('.next-country').first()).toHaveAttribute('title', longName);
    await expect(page.getByText('VLESS / TCP / TLS', { exact: true })).toBeVisible();
    await expect(page.locator('img.server-flag').first()).toHaveAttribute('src', 'flags/fi.svg');
    await expect(page.getByRole('button', { name: 'Connect VPN' })).toHaveCSS('width', compact ? '112px' : '146px');
    await expect(page.locator('main')).toHaveCSS('grid-template-areas',
      sideBySide ? '"connection subscriptions"' : '"connection" "subscriptions"');
    const scroll = page.locator('.subscriptions-scroll');
    expect(await scroll.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0);
    await screenshot(page, `subscriptions-${width}x${height}.png`);

    await scroll.focus();
    await expect(scroll).toBeFocused();
    await scroll.press('End');
    await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expectCommands(page);
  });
}

test('subscription menu and delete dialog', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 620 });
  await open(page);
  const trigger = page.getByRole('article', { name: 'North' }).getByRole('button', { name: 'Subscription options' });
  await trigger.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Copy URL' })).toBeFocused();
  await screenshot(page, 'subscription-menu-960x620.png');

  await page.getByRole('menuitem', { name: 'Copy URL' }).press('End');
  const remove = page.getByRole('menuitem', { name: 'Delete subscription' });
  await expect(remove).toBeFocused();
  await remove.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Delete subscription?' });
  await expect(dialog.getByText('Delete “North” and its servers?')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await screenshot(page, 'delete-dialog-960x620.png');
  await dialog.getByRole('button', { name: 'Cancel' }).press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expectCommands(page);
});

test('connecting, connected and switching', async ({ page }) => {
  await page.setViewportSize({ width: 1080, height: 680 });
  await open(page);
  const connectedAt = '2026-01-01T11:57:56Z';
  await page.getByRole('button', { name: 'Connect VPN' }).click();
  await expectCommands(page, { method: 'connect', args: [] });
  await reply(page, 'connect', { ...state({ status: 'connecting' }), revision: 2 });
  await expect(page.getByRole('button', { name: 'Cancel connection' })).toBeEnabled();
  await page.mouse.move(0, 0);
  await screenshot(page, 'connecting-1080x680.png');

  await emit(page, { ...state({ status: 'connected', connectedAt }), revision: 3 });
  await expect(page.getByRole('button', { name: 'Disconnect VPN' })).toBeEnabled();
  await expect(page.locator('time')).toHaveText('00:02:04');
  await screenshot(page, 'connected-1080x680.png');

  await page.locator('.next-server').filter({ hasText: 'Berlin' }).click();
  await expectCommands(page, { method: 'connect', args: [] }, { method: 'switchServer', args: ['a:2'] });
  await reply(page, 'switchServer', { ...state({ status: 'stoppingForSwitch', connectedAt }), revision: 4 });
  await expect(page.getByRole('button', { name: 'Disconnecting…' })).toBeDisabled();
  await screenshot(page, 'stopping-for-switch-1080x680.png');

  await emit(page, { ...state({ status: 'connectingForSwitch', selectedId: 'a:2' }), revision: 5 });
  await expect(page.getByRole('radio', { name: /Berlin/ })).toBeChecked();
  await expect(page.getByRole('radio', { name: /Berlin/ })).toBeDisabled();
  await screenshot(page, 'connecting-for-switch-1080x680.png');
});

test('running and completed ping', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 620 });
  await open(page);
  const ping = page.locator('#check-all-latency');
  await ping.click();
  await expectCommands(page, { method: 'checkAllLatency', args: [] });
  await reply(page, 'checkAllLatency', { ...state({ latency: { running: true, results: {
    'a:1': { status: 'success', milliseconds: 249 },
    'a:2': { status: 'checking' },
  } } }), revision: 2 });
  await expect(ping).toHaveAttribute('aria-busy', 'true');
  await expect(page.getByText('249ms', { exact: true })).toBeVisible();
  await screenshot(page, 'ping-running-960x620.png');

  await emit(page, { ...state({ latency: { running: false, results: {
    'a:1': { status: 'success', milliseconds: 249 },
    'a:2': { status: 'success', milliseconds: 250 },
    'b:1': { status: 'unavailable' },
  } } }), revision: 3 });
  await expect(ping).toBeEnabled();
  await expect(page.getByText('Server ping check complete.')).toBeAttached();
  await expect(page.getByText('n/a', { exact: true })).toBeVisible();
  await screenshot(page, 'ping-complete-960x620.png');
});

test('refresh progress and visible failure', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 620 });
  await open(page);
  const refresh = page.getByRole('article', { name: 'North' }).getByRole('button', { name: 'Refresh subscription' });
  await refresh.click();
  await expectCommands(page, { method: 'refreshSubscription', args: ['a', undefined] });
  await emit(page, { ...state({ refreshingSubscriptionId: 'a' }), revision: 2 });
  await expect(refresh).toHaveAttribute('aria-busy', 'true');
  await expect(refresh).toBeDisabled();
  await screenshot(page, 'refresh-running-960x620.png');

  await emit(page, { ...state(), revision: 3 });
  await fail(page, 'refreshSubscription', 'The test provider did not respond.');
  await expect(page.getByText('Could not refresh “North”. The test provider did not respond.')).toBeVisible();
  await expect(refresh).toBeEnabled();
  await screenshot(page, 'refresh-error-960x620.png');
});

test('connection error and available retry', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 520 });
  await open(page);
  const power = page.getByRole('button', { name: 'Connect VPN' });
  await power.click();
  await expectCommands(page, { method: 'connect', args: [] });
  await reply(page, 'connect', { ...state({ status: 'error', error: 'The test connection could not start.' }), revision: 2 });
  await expect(page.getByText('The test connection could not start.')).toBeVisible();
  await expect(power).toBeEnabled();
  await page.mouse.move(0, 0);
  await screenshot(page, 'connection-error-420x520.png');
});
