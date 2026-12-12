const { test, expect, state, open } = require('./fixture.cjs');

test('subscription details use local time and keep full unsigned counters', async ({ page }) => {
  const [north, south] = state().state.subscriptions;
  await open(page, state({ subscriptions: [{
    ...north, lastUpdatedAt: '2025-12-31T23:59:55.100Z', description: 'Scheduled maintenance',
    updateIntervalHours: '24', usedBytes: '18446744073709551615', totalBytes: '0',
    expiresAt: '1767268801',
  }, south] }));
  const details = page.locator('.subscription-card').first();
  await expect(details.locator('.subscription-updated')).toHaveText('Last updated: 31.12.2025 23:59');
  await expect(details.locator('.subscription-interval')).toHaveText('Auto-refresh: 24 h');
  await expect(details.locator('.subscription-traffic')).toHaveText('18.4 EB / ∞');
  await expect(details.locator('.subscription-expiry')).toHaveText('Expires 01.01.2026');
  await expect(details.locator('.subscription-description')).toHaveText('Scheduled maintenance');
  await expect(page.locator('.subscription-card').last().locator('.subscription-metadata')).toHaveText('');
  await expect(page).toHaveScreenshot('details.png', { threshold: 0 });
  await page.clock.runFor(1000);
  await expect(details.locator('.subscription-expiry')).toHaveText('Expired 01.01.2026');
});
