const { test, expect, state, open, emit, calls, reply, fail } = require('../fixture.cjs');

test.describe('metadata in a local timezone', () => {
  test.use({ timezoneId: 'America/New_York' });

  test('shows local dates, zero values and traffic above a finite limit', async ({ page }) => {
    const [north, south] = state().state.subscriptions;
    await open(page, state({ subscriptions: [
      {
        ...north, lastUpdatedAt: '2025-12-31T02:05:00Z',
        usedBytes: '1500', totalBytes: '1200', expiresAt: '1767225600',
      },
      { ...south, updateIntervalHours: '0', usedBytes: '0', totalBytes: '0', expiresAt: '0' },
    ] }));
    const finite = page.getByRole('article', { name: 'North' });
    const unlimited = page.getByRole('article', { name: 'South' });
    await expect(finite.getByText('Last updated: 30.12.2025 21:05')).toBeVisible();
    await expect(finite.getByText('Expired 31.12.2025')).toBeVisible();
    await expect(finite.getByText('1.5 kB / 1.2 kB')).toBeVisible();
    await expect(unlimited.getByText('Auto-refresh: 0 h')).toBeVisible();
    await expect(unlimited.getByText('0 B / ∞')).toBeVisible();
    await expect(unlimited.getByText('No expiry')).toBeVisible();
  });
});

test('worker loss blocks mouse and keyboard links until a new application session', async ({ page }) => {
  await open(page);
  const north = page.getByRole('article', { name: 'North' });
  const links = ['Website', 'Support'].map((name) => north.getByRole('button', { name }));
  await emit(page, {
    ...state({ status: 'error', error: 'The VPN worker is unavailable.' }),
    revision: 2,
    workerUnavailable: true,
  });
  await emit(page, { ...state(), revision: 3 });
  for (const link of links) {
    await expect(link).toBeVisible();
    await expect(link).toBeDisabled();
    const bounds = await link.boundingBox();
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await link.evaluate((button) => button.focus());
    await expect(link).not.toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
  }
  expect(await calls(page)).toEqual([{ method: 'getState', args: [] }]);

  // Reload creates a new page and reinstalls the healthy synthetic bridge.
  await page.reload();
  for (const link of links) await expect(link).toBeEnabled();
  await links[0].click();
  await reply(page, 'openSubscriptionLink');
  await links[1].press('Space');
  await reply(page, 'openSubscriptionLink');
  expect(await calls(page)).toEqual([
    { method: 'getState', args: [] },
    { method: 'openSubscriptionLink', args: ['a', 'website'] },
    { method: 'openSubscriptionLink', args: ['a', 'support'] },
  ]);
});

test('a late link error cannot bring back a removed card or leak into the remaining card', async ({ page }) => {
  await open(page);
  const north = page.getByRole('article', { name: 'North' });
  const south = page.getByRole('article', { name: 'South' });
  await north.getByRole('button', { name: 'Website' }).click();
  const subscriptions = state().state.subscriptions.slice(1);
  await emit(page, { ...state({ subscriptions, selectedId: 'b:1' }), revision: 2 });
  await expect(north).toHaveCount(0);
  await fail(page, 'openSubscriptionLink', 'The browser could not be opened.');
  await expect(north).toHaveCount(0);
  await expect(south.getByRole('alert')).toHaveCount(0);
  await emit(page, { ...state(), revision: 3 });
  await expect(north).toBeVisible();
  await expect(north.getByRole('alert')).toHaveCount(0);
  expect(await calls(page)).toEqual([
    { method: 'getState', args: [] },
    { method: 'openSubscriptionLink', args: ['a', 'website'] },
  ]);
});
