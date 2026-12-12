const { test, expect, open, state, emit, fail } = require('./fixture.cjs');
const { launch } = require('../main/harness.cjs');

test('early refresh failure followed by worker exit leaves the client unavailable', async ({ page }) => {
  const main = await launch();
  main.receive({
    state: state().state,
    subscriptionRefresh: { subscriptionId: 'a', name: 'North', error: 'Refresh failed' },
  });
  main.child.emit('close');
  await open(page, null);
  main.ready();
  for (const { snapshot } of main.events) await emit(page, snapshot);
  const { error } = await main.request('getState');
  await fail(page, 'getState', error);
  await expect(page.locator('.subscription-notice')).toContainText('Refresh failed');
  await expect(page.locator('#connection-error')).toHaveText(error, { timeout: 500 });
  await expect(page.locator('#connection-button')).toBeDisabled();
});
