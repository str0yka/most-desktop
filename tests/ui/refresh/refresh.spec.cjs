const { test, expect, state, open, emit, calls, reply, fail } = require('../fixture.cjs');

const snap = (revision, overrides) => ({ ...state(overrides), revision });

test('import and Refresh trim surrounding whitespace but preserve unusual HTTPS addresses', async ({ page }) => {
  await open(page);
  const form = page.locator('#inline-import');
  const url = form.getByLabel('VPN provider URL');
  const submit = page.locator('#import-button');
  const add = page.locator('#subscription-trigger');
  await add.click();
  await url.fill('   ');
  await expect(submit).toBeDisabled();
  await url.press('Enter');
  expect(await calls(page)).toEqual([{ method: 'getState', args: [] }]);

  await url.fill(' \thttps:///example.org\t ');
  await submit.click();
  await fail(page, 'importSubscription', 'Invalid provider address.');
  await expect(form.getByRole('alert')).toHaveText('Invalid provider address.');
  await url.press('Escape');

  const refresh = page.getByRole('article', { name: 'South' }).getByRole('button', { name: 'Refresh subscription' });
  await refresh.click();
  const source = ' \thttps://example.org/%zz\t ';
  await url.fill(source);
  await submit.click();
  await fail(page, 'refreshSubscription', 'Invalid provider address.');
  const notice = page.locator('[data-subscription-notice]');
  await expect(notice).toHaveText('Could not refresh “South”. Invalid provider address.');
  await expect(form.getByRole('alert')).toHaveCount(0);
  await expect(url).toHaveValue(source);
  await page.clock.runFor(2500);
  await expect(notice).toBeEmpty();
  expect(await calls(page)).toEqual([
    { method: 'getState', args: [] },
    { method: 'importSubscription', args: ['https:///example.org'] },
    { method: 'refreshSubscription', args: ['b', 'https://example.org/%zz'] },
  ]);
});

test('delayed import results preserve focus after the user leaves the form', async ({ page }) => {
  await open(page);
  const add = page.locator('#subscription-trigger');
  const form = page.locator('#inline-import');
  const url = form.getByLabel('VPN provider URL');
  const submit = page.locator('#import-button');
  const power = page.getByRole('button', { name: 'Connect VPN' });
  await add.click();
  await url.fill('https://mock.invalid/list');
  await submit.click();
  await expect(submit).toBeDisabled();
  await power.focus();
  await fail(page, 'importSubscription', 'Could not load the subscription.');
  await expect(form.getByRole('alert')).toHaveText('Could not load the subscription.');
  await expect(power).toBeFocused();

  await submit.click();
  await power.focus();
  const subscriptions = [...state().state.subscriptions, { id: 'c', name: 'West', servers: [] }];
  await reply(page, 'importSubscription', snap(2, { subscriptions }));
  await expect(page.getByRole('article', { name: 'West' })).toBeVisible();
  await expect(form).toHaveAttribute('inert', '');
  await expect(power).toBeFocused();
});

test('automatic Refresh keeps server selection usable and only marks its own card busy', async ({ page }) => {
  const [northData, southData] = state().state.subscriptions;
  const subscriptions = [{ ...northData, lastUpdatedAt: '2026-01-01T11:00:00Z' }, southData];
  await open(page, state({ subscriptions, refreshingSubscriptionId: 'a' }));
  const north = page.getByRole('article', { name: 'North' });
  const south = page.getByRole('article', { name: 'South' });
  const refreshNorth = north.getByRole('button', { name: 'Refresh subscription' });
  const refreshSouth = south.getByRole('button', { name: 'Refresh subscription' });
  await expect(refreshNorth).toBeDisabled();
  await expect(refreshNorth).toHaveAttribute('aria-busy', 'true');
  await expect(refreshSouth).toBeDisabled();
  await expect(refreshSouth).toHaveAttribute('aria-busy', 'false');
  await expect(north.getByText('Last updated: 01.01.2026 11:00')).toBeVisible();

  await north.locator('.next-server').filter({ hasText: 'Berlin' }).click();
  await reply(page, 'selectServer', snap(2, { subscriptions, selectedId: 'a:2', refreshingSubscriptionId: 'a' }));
  const berlin = north.getByRole('radio', { name: /Berlin/ });
  await expect(berlin).toBeChecked();
  await expect(refreshNorth).toHaveAttribute('aria-busy', 'true');
  const updated = {
    ...subscriptions[0], lastUpdatedAt: '2026-01-01T12:00:00Z',
    servers: [...northData.servers, { id: 'a:3', name: 'Oslo' }],
  };
  await emit(page, snap(3, { subscriptions: [updated, southData], selectedId: 'a:2' }));
  await expect(north.getByText('Last updated: 01.01.2026 12:00')).toBeVisible();
  await expect(north.getByRole('radio', { name: /Oslo/ })).toBeVisible();
  await expect(berlin).toBeChecked();
  await expect(refreshNorth).toBeEnabled();
  await expect(refreshSouth).toBeEnabled();
  expect(await calls(page)).toEqual([
    { method: 'getState', args: [] },
    { method: 'selectServer', args: ['a:2'] },
  ]);
});
