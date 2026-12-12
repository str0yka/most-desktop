const { test, expect, state, open, emit, calls, reply, fail } = require('../fixture.cjs');

const snap = (revision, overrides) => ({ ...state(overrides), revision });
const getState = { method: 'getState', args: [] };
const optionsOf = (card) => card.getByRole('button', { name: 'Subscription options' });

async function openDelete(card) {
  await optionsOf(card).press('ArrowUp');
  await card.getByRole('menuitem', { name: 'Delete subscription' }).press('Enter');
}

test('copy without a stored URL does not dispatch, and Escape and Tab dismiss the popover', async ({ page }) => {
  await open(page);
  const south = page.getByRole('article', { name: 'South' });
  const options = optionsOf(south);
  const menu = south.getByRole('menu');
  const copy = menu.getByRole('menuitem', { name: 'Copy URL' });
  await options.press('ArrowDown');
  await expect(copy).toBeFocused();
  await expect(copy).toBeDisabled();
  await copy.press('Enter');
  await expect(menu).toBeVisible();
  await copy.press('Escape');
  await expect(menu).toBeHidden();
  await expect(options).toBeFocused();

  await options.press('ArrowDown');
  await copy.press('Tab');
  await expect(menu).toBeHidden();
  await expect(south.locator('.copy-subscription')).not.toBeFocused();
  expect(await calls(page)).toEqual([getState]);
});

test('clipboard failures and Refresh failures share one 2500 ms notice queue', async ({ page }) => {
  await open(page);
  const north = page.getByRole('article', { name: 'North' });
  const notice = page.locator('[data-subscription-notice]');
  async function copy() {
    await optionsOf(north).press('ArrowDown');
    await north.getByRole('menuitem', { name: 'Copy URL' }).press('Enter');
  }

  await copy();
  await fail(page, 'copySubscriptionURL', 'Clipboard is unavailable.');
  await expect(notice).toHaveText('Clipboard is unavailable.');
  await emit(page, {
    ...snap(2),
    subscriptionRefresh: { subscriptionId: 'b', error: 'The provider could not be contacted.' },
  });
  await copy();
  await reply(page, 'copySubscriptionURL');
  await page.clock.runFor(2500);
  await expect(notice).toHaveText('Could not refresh “South”. The provider could not be contacted.');
  await page.clock.runFor(2500);
  await expect(notice).toHaveText('Subscription URL copied.');
  await page.clock.runFor(2500);
  await expect(notice).toBeEmpty();
  expect(await calls(page)).toEqual([
    getState,
    { method: 'copySubscriptionURL', args: ['a'] },
    { method: 'copySubscriptionURL', args: ['a'] },
  ]);
});

test('deleting a subscription closes its URL form and lets the global ping finish for remaining servers', async ({ page }) => {
  await open(page);
  const south = page.getByRole('article', { name: 'South' });
  const north = page.getByRole('article', { name: 'North' });
  const ping = page.getByRole('button', { name: 'Check ping for all servers' });
  const form = page.locator('#inline-import');
  await south.getByRole('button', { name: 'Refresh subscription' }).click();
  await form.getByLabel('VPN provider URL').fill('https://mock.invalid/list');
  await ping.click();
  await reply(page, 'checkAllLatency', snap(2, {
    latency: { running: true, results: { 'b:1': { status: 'checking' } } },
  }));
  await expect(ping).toHaveAttribute('aria-busy', 'true');
  await openDelete(south);
  const dialog = page.getByRole('dialog', { name: 'Delete subscription?' });
  await dialog.getByRole('button', { name: 'Delete subscription', exact: true }).click();
  await expect.poll(async () => (await calls(page)).at(-1)).toEqual({
    method: 'removeSubscription', args: ['b', false],
  });
  const subscriptions = state().state.subscriptions.slice(0, 1);
  await reply(page, 'removeSubscription', snap(3, { subscriptions, latency: { running: true, results: {} } }));
  await expect(south).toHaveCount(0);
  await expect(form).toHaveAttribute('inert', '');
  await expect(page.locator('#subscription-trigger')).toBeFocused();
  await expect(ping).toHaveAttribute('aria-busy', 'true');
  await expect(north.getByRole('radio', { name: /Helsinki/ })).toBeChecked();

  await emit(page, { revision: 99, latencyUpdate: { serverId: 'b:1', result: { status: 'success', milliseconds: 42 } } });
  await emit(page, snap(4, {
    subscriptions,
    latency: { running: false, results: { 'a:1': { status: 'success', milliseconds: 249 }, 'a:2': { status: 'unavailable' } } },
  }));
  await expect(page.locator('#latency-announcement')).toHaveText('Server ping check complete.');
  await expect(ping).toBeEnabled();
  await expect(south).toHaveCount(0);
});

test('confirmation keeps the original disconnect consent when another server becomes active', async ({ page }) => {
  const connected = { status: 'connected', connectedAt: '2026-01-01T11:59:00Z' };
  await open(page, state(connected));
  const south = page.getByRole('article', { name: 'South' });
  await openDelete(south);
  const dialog = page.getByRole('dialog', { name: 'Delete subscription?' });
  await expect(dialog.getByText('Delete “South” and its servers?')).toBeVisible();
  await emit(page, snap(2, { ...connected, selectedId: 'b:1' }));
  await dialog.getByRole('button', { name: 'Delete subscription', exact: true }).click();
  await expect.poll(async () => (await calls(page)).at(-1)).toEqual({
    method: 'removeSubscription', args: ['b', false],
  });
  const refusal = 'Confirm that you want to disconnect the VPN and remove this subscription.';
  await fail(page, 'removeSubscription', refusal);
  await expect(south.getByRole('alert')).toHaveText(refusal);
  await expect(south.getByRole('radio', { name: /Paris/ })).toBeChecked();
  await expect(page.getByRole('button', { name: 'Disconnect VPN' })).toBeEnabled();
});
