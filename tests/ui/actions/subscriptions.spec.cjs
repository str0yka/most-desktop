const { test, expect, state, open, emit, calls, reply, fail } = require('../fixture.cjs');

async function commands(page) {
  return (await calls(page)).filter(({ method }) => method !== 'getState');
}

test('import masks input, validates before sending, and recovers from a provider error', async ({ page }) => {
  await open(page);
  const add = page.locator('#subscription-trigger');
  await add.click();
  const url = page.getByLabel('VPN provider URL');
  const form = page.locator('#inline-import');
  const submit = page.locator('#import-button');
  const error = form.getByRole('alert');
  await expect(url).toBeFocused();
  await expect(url).toHaveAttribute('type', 'password');
  await expect(submit).toBeDisabled();
  await url.press('Escape');
  await expect(add).toBeFocused();
  await add.click();

  const urlError = 'Enter a provider URL that starts with https:// and has no username or password.';
  const invalid = [
    ['http://mock.invalid/list', urlError],
    ['https://test:fake@mock.invalid/list', urlError],
    ['happ://crypto/mock', "Use the provider's original HTTPS subscription URL for encrypted Happ subscriptions."],
  ];
  for (const [value, message] of invalid) {
    await url.fill(value);
    await submit.click();
    await expect(error).toHaveText(message);
    await expect(url).toBeFocused();
  }
  expect(await commands(page)).toEqual([]);

  const providerRejected = 'https:///mock.invalid';
  await url.fill(providerRejected);
  await submit.click();
  await expect(submit).toHaveText('Loading subscription…');
  await expect(submit).toBeDisabled();
  await expect(url).not.toBeEditable();
  await fail(page, 'importSubscription', 'Invalid provider address.');
  await expect(error).toHaveText('Invalid provider address.');
  await expect(url).toBeFocused();
  await expect(url).toBeEditable();

  const good = 'https://mock.invalid/list';
  await url.fill(good);
  await submit.click();
  const { subscriptions } = state().state;
  await reply(page, 'importSubscription', {
    ...state({ subscriptions: [...subscriptions, { id: 'c', name: 'West', servers: [] }] }), revision: 2,
  });
  await expect(form).toHaveAttribute('inert', '');
  await expect(page.getByRole('heading', { name: 'West' })).toBeFocused();
  expect(await commands(page)).toEqual([
    { method: 'importSubscription', args: [providerRejected] },
    { method: 'importSubscription', args: [good] },
  ]);
});

test('manual Refresh preserves the server and queues notices while connected, then accepts a retry', async ({ page }) => {
  const { subscriptions } = state().state;
  const connected = { status: 'connected', connectedAt: '2026-01-01T11:59:00Z' };
  await open(page, state(connected));
  const north = page.getByRole('article', { name: 'North' });
  const refresh = north.getByRole('button', { name: 'Refresh subscription' });
  const southRefresh = page.getByRole('article', { name: 'South' }).getByRole('button', { name: 'Refresh subscription' });
  const notice = page.locator('[data-subscription-notice]');

  await refresh.click();
  await emit(page, { ...state({ ...connected, refreshingSubscriptionId: 'a' }), revision: 2 });
  await expect(refresh).toHaveAttribute('aria-busy', 'true');
  await expect(refresh).toBeDisabled();
  await expect(southRefresh).toBeDisabled();
  await expect(north.getByRole('radio', { name: /Helsinki/ })).toBeChecked();
  await expect(north.getByText('Berlin')).toBeVisible();
  await emit(page, {
    ...state(connected), revision: 3,
    subscriptionRefresh: { subscriptionId: 'a', name: 'North', error: 'The active server changed.' },
  });
  await reply(page, 'refreshSubscription', { ...state(connected), revision: 3, subscriptionRefresh: { error: 'The active server changed.' } });
  await expect(notice).toHaveText('Could not refresh “North”. The active server changed.');
  await expect(north.getByRole('radio', { name: /Helsinki/ })).toBeChecked();
  await expect(page.getByRole('button', { name: 'Disconnect VPN' })).toBeEnabled();

  await refresh.click();
  await fail(page, 'refreshSubscription', 'The provider could not be reached.');
  await expect(refresh).toBeEnabled();
  await expect(notice).toHaveText('Could not refresh “North”. The active server changed.');
  await page.clock.runFor(2499);
  await expect(notice).toHaveText('Could not refresh “North”. The active server changed.');
  await page.clock.runFor(1);
  await expect(notice).toHaveText('Could not refresh “North”. The provider could not be reached.');
  await page.clock.runFor(2500);
  await expect(notice).toBeEmpty();

  await refresh.click();
  const [first, second] = subscriptions;
  const updated = { ...first, servers: [...first.servers, { id: 'a:3', name: 'Oslo' }] };
  await reply(page, 'refreshSubscription', { ...state({ ...connected, subscriptions: [updated, second] }), revision: 4 });
  await expect(north.getByRole('radio', { name: /Oslo/ })).toBeVisible();
  await expect(refresh).toBeEnabled();
  expect(await commands(page)).toEqual(Array.from({ length: 3 }, () => ({
    method: 'refreshSubscription', args: ['a', undefined],
  })));
});

test('Refresh without a stored URL keeps the form open after rejection and can be cancelled', async ({ page }) => {
  await open(page);
  const south = page.getByRole('article', { name: 'South' });
  const refresh = south.getByRole('button', { name: 'Refresh subscription' });
  await refresh.click();
  const form = page.locator('#inline-import');
  const url = form.getByLabel('VPN provider URL');
  const submit = form.getByRole('button', { name: 'Refresh subscription' });

  await expect(url).toBeFocused();
  await url.fill('happ://crypto/mock');
  await submit.click();
  await expect(form.getByRole('alert')).toHaveText(/original HTTPS subscription URL/);
  expect(await commands(page)).toEqual([]);

  const rejected = 'https://mock.invalid/%zz';
  await url.fill(rejected);
  await submit.click();
  await fail(page, 'refreshSubscription', 'Invalid provider address.');
  await expect(page.locator('[data-subscription-notice]')).toHaveText('Could not refresh “South”. Invalid provider address.');
  await expect(form.getByRole('alert')).toHaveCount(0);
  await expect(url).toHaveValue(rejected);
  await expect(url).toBeFocused();
  await url.press('Escape');
  await expect(form).toHaveAttribute('inert', '');
  await expect(refresh).toBeFocused();
  expect(await commands(page)).toEqual([{ method: 'refreshSubscription', args: ['b', rejected] }]);
});

test('keyboard menu copies the URL and supports cancelling or retrying removal of the active subscription', async ({ page }) => {
  const connected = { status: 'connected', connectedAt: '2026-01-01T11:59:00Z' };
  await open(page, state(connected));
  const north = page.getByRole('article', { name: 'North' });
  const options = north.getByRole('button', { name: 'Subscription options' });
  const copy = north.getByRole('menuitem', { name: 'Copy URL' });
  const remove = north.getByRole('menuitem', { name: 'Delete subscription' });
  const dialog = page.getByRole('dialog', { name: 'Delete subscription?' });
  const confirm = dialog.getByRole('button', { name: 'Disconnect VPN and delete' });

  await options.press('ArrowDown');
  await expect(copy).toBeFocused();
  await copy.press('End');
  await expect(remove).toBeFocused();
  await remove.press('Home');
  await expect(copy).toBeFocused();
  await copy.press('Enter');
  await reply(page, 'copySubscriptionURL');
  await expect(page.getByRole('status').filter({ hasText: 'Subscription URL copied.' })).toBeVisible();
  await expect(options).toBeFocused();

  await options.press('ArrowUp');
  await remove.press('Enter');
  await expect(dialog.getByText('Deleting “North” will disconnect the VPN.')).toBeVisible();
  const cancel = dialog.getByRole('button', { name: 'Cancel' });
  await expect(cancel).toBeFocused();
  await cancel.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(north).toBeVisible();
  await expect(options).toBeFocused();
  expect(await commands(page)).toEqual([{ method: 'copySubscriptionURL', args: ['a'] }]);

  await options.press('ArrowUp');
  await remove.press('Enter');
  await confirm.click();
  await expect(options).toBeDisabled();
  await fail(page, 'removeSubscription', 'Profile could not be saved.');
  await expect(north.getByRole('alert')).toHaveText('Profile could not be saved.');
  await expect(options).toBeFocused();
  await expect(page.getByRole('button', { name: 'Disconnect VPN' })).toBeEnabled();

  await options.press('ArrowUp');
  await remove.press('Enter');
  await confirm.click();
  await expect(options).toBeDisabled();
  await reply(page, 'removeSubscription', {
    ...state({ subscriptions: state().state.subscriptions.slice(1), selectedId: '' }), revision: 2,
  });
  await expect(north).toHaveCount(0);
  await expect(page.locator('#subscription-trigger')).toBeFocused();
  await expect(page.getByRole('button', { name: 'Connect VPN' })).toBeDisabled();
  expect(await commands(page)).toEqual([
    { method: 'copySubscriptionURL', args: ['a'] },
    { method: 'removeSubscription', args: ['a', true] },
    { method: 'removeSubscription', args: ['a', true] },
  ]);
});

test('Website and Support dispatch commands while the VPN is disconnected and report errors in the card', async ({ page }) => {
  await open(page);
  const north = page.getByRole('article', { name: 'North' });
  await north.getByRole('button', { name: 'Website' }).click();
  await reply(page, 'openSubscriptionLink');
  await north.getByRole('button', { name: 'Support' }).press('Enter');
  await fail(page, 'openSubscriptionLink', 'The browser could not be opened.');
  await expect(north.getByRole('alert')).toHaveText('The browser could not be opened.');
  expect(await commands(page)).toEqual([
    { method: 'openSubscriptionLink', args: ['a', 'website'] },
    { method: 'openSubscriptionLink', args: ['a', 'support'] },
  ]);
});

test('C11: Website and Support must be visible and disabled when the VPN worker is unavailable', async ({ page }) => {
  await open(page);
  await emit(page, {
    ...state({ status: 'error', error: 'The VPN worker is unavailable.' }),
    revision: 2,
    workerUnavailable: true,
  });
  const north = page.getByRole('article', { name: 'North' });
  const website = north.getByRole('button', { name: 'Website' });
  const support = north.getByRole('button', { name: 'Support' });
  await expect(page.getByRole('alert')).toHaveText('The VPN worker is unavailable.');
  await expect(page.locator('#subscription-trigger')).toBeDisabled();
  await expect(website).toBeVisible();
  await expect(support).toBeVisible();

  await expect(website).toBeDisabled();
  await expect(support).toBeDisabled();
});
