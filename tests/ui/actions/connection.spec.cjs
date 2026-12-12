const { test, expect, state, open, emit, calls, reply, fail } = require('../fixture.cjs');

async function commands(page) {
  return (await calls(page)).filter(({ method }) => method !== 'getState');
}

test('loading gives way to an empty list with only subscription import enabled', async ({ page }) => {
  await open(page, null);
  const connect = page.getByRole('button', { name: 'Connect VPN' });
  const add = page.locator('#subscription-trigger');
  const ping = page.getByRole('button', { name: 'Check ping for all servers' });

  await expect(page.getByText('Loading subscriptions…')).toBeVisible();
  await expect(connect).toBeDisabled();
  await expect(add).toBeDisabled();
  await expect(ping).toBeDisabled();

  await reply(page, 'getState', state({ subscriptions: [], selectedId: '' }));
  await expect(page.getByText('No subscriptions yet.')).toBeVisible();
  await expect(add).toBeEnabled();
  await expect(connect).toBeDisabled();
  await expect(ping).toBeDisabled();
  expect(await calls(page)).toEqual([{ method: 'getState', args: [] }]);
});

test('selection survives a stale reply, connect can be cancelled, and the timer starts on confirmation', async ({ page }) => {
  await open(page, state({ selectedId: '' }));
  const connect = page.getByRole('button', { name: 'Connect VPN' });
  const cancel = page.getByRole('button', { name: 'Cancel connection' });
  const disconnect = page.getByRole('button', { name: 'Disconnect VPN' });
  const helsinki = page.getByRole('radio', { name: /Helsinki/ });
  const berlin = page.getByRole('radio', { name: /Berlin/ });

  await expect(connect).toBeDisabled();
  await page.locator('.next-server').filter({ hasText: 'Berlin' }).click();
  await expect.poll(() => commands(page)).toEqual([{ method: 'selectServer', args: ['a:2'] }]);
  await emit(page, { ...state({ selectedId: 'a:2' }), revision: 3 });
  await reply(page, 'selectServer', { ...state(), revision: 2 });
  await expect(connect).toBeEnabled();
  await expect(berlin).toBeChecked();
  await expect(helsinki).not.toBeChecked();

  await connect.click();
  await expect(connect).toBeDisabled();
  await reply(page, 'connect', { ...state({ status: 'connecting', selectedId: 'a:2' }), revision: 4 });
  await expect(page.getByText('Connecting…', { exact: true })).toHaveAttribute('role', 'status');
  await cancel.click();
  await reply(page, 'disconnect', { ...state({ selectedId: 'a:2' }), revision: 5 });

  await connect.click();
  await reply(page, 'connect', {
    ...state({ status: 'connected', selectedId: 'a:2', connectedAt: '2026-01-01T12:00:00Z' }),
    revision: 6,
  });
  await expect(disconnect).toBeEnabled();
  await expect(page.locator('time')).toHaveText('00:00:00');
  await page.clock.runFor(2000);
  await expect(page.locator('time')).toHaveText('00:00:02');

  await disconnect.click();
  await reply(page, 'disconnect', { ...state({ selectedId: 'a:2' }), revision: 7 });
  await expect(connect).toBeEnabled();
  expect(await commands(page)).toEqual([
    { method: 'selectServer', args: ['a:2'] },
    { method: 'connect', args: [] },
    { method: 'disconnect', args: [] },
    { method: 'connect', args: [] },
    { method: 'disconnect', args: [] },
  ]);
});

test('switching directly from a connected server shows progress and reports the final error', async ({ page }) => {
  await open(page, state({ status: 'connected', connectedAt: '2026-01-01T11:59:00Z' }));
  const berlin = page.getByRole('radio', { name: /Berlin/ });
  await page.locator('.next-server').filter({ hasText: 'Berlin' }).click();
  expect(await commands(page)).toEqual([{ method: 'switchServer', args: ['a:2'] }]);

  await emit(page, { ...state({ status: 'stoppingForSwitch' }), revision: 2 });
  await expect(page.getByRole('button', { name: 'Disconnecting…' })).toBeDisabled();
  await expect(berlin).toBeDisabled();
  await emit(page, { ...state({ status: 'connectingForSwitch', selectedId: 'a:2' }), revision: 3 });
  await expect(berlin).toBeChecked();
  await reply(page, 'switchServer', {
    ...state({ status: 'error', selectedId: 'a:2', error: 'Could not start Berlin.' }),
    revision: 4,
  });
  await expect(page.getByRole('alert')).toHaveText('Could not start Berlin.');
  await expect(page.getByRole('button', { name: 'Connect VPN' })).toBeEnabled();
  await expect(berlin).toBeChecked();
  expect(await commands(page)).toEqual([{ method: 'switchServer', args: ['a:2'] }]);
});

test('ping reports thresholds, completion and stop, and ignores results after stopping', async ({ page }) => {
  await open(page);
  const all = page.getByRole('button', { name: 'Check ping for all servers' });
  const north = page.getByRole('article', { name: 'North' });
  const northPing = north.getByRole('button', { name: 'Check ping' });
  const southPing = page.getByRole('article', { name: 'South' }).getByRole('button', { name: 'Check ping' });
  const rows = page.getByRole('listitem');
  const results = {
    'a:1': { status: 'success', milliseconds: 249 },
    'a:2': { status: 'success', milliseconds: 250 },
    'b:1': { status: 'success', milliseconds: 1000 },
  };

  await all.click();
  await expect(all).toBeDisabled();
  await expect(northPing).toBeDisabled();
  await expect(southPing).toBeDisabled();
  await reply(page, 'checkAllLatency', { ...state({ latency: { running: true, results: {} } }), revision: 2 });
  await expect(page.getByText('Checking ping for all servers.', { exact: true })).toHaveAttribute('role', 'status');
  await expect(all).toHaveAttribute('aria-busy', 'true');

  const increments = Object.entries(results);
  for (const [index, [serverId, result]] of increments.entries()) {
    await emit(page, { revision: index + 3, latencyUpdate: { serverId, result } });
  }
  await expect(rows.locator('.latency-value')).toHaveText(['249ms', '250ms', '1000ms']);
  const outcomes = await rows.locator('.next-latency').evaluateAll((nodes) => nodes.map((node) => node.dataset.status));
  expect(outcomes).toEqual(['fast', 'medium', 'slow']);
  await emit(page, { ...state({ latency: { running: false, results } }), revision: 6 });
  await expect(page.getByText('Server ping check complete.')).toHaveAttribute('role', 'status');

  await northPing.click();
  await reply(page, 'checkLatency', {
    ...state({ latency: { running: true, subscriptionId: 'a', results: {} } }), revision: 7,
  });
  await expect(page.getByText('Checking server ping.', { exact: true })).toHaveAttribute('role', 'status');
  await expect(northPing).toHaveAttribute('aria-busy', 'true');
  const partial = { 'a:1': { status: 'unavailable' } };
  await emit(page, { revision: 8, latencyUpdate: { serverId: 'a:1', result: partial['a:1'] } });
  await expect(north.getByText('n/a')).toBeVisible();
  await emit(page, {
    ...state({ latency: { running: false, subscriptionId: 'a', results: partial } }), revision: 9,
  });
  await expect(page.getByText('Server ping check stopped.')).toHaveAttribute('role', 'status');
  await emit(page, { revision: 10, latencyUpdate: { serverId: 'a:1', result: results['a:1'] } });
  await expect(north.getByText('n/a')).toBeVisible();

  await southPing.click();
  await fail(page, 'checkLatency', 'The ping worker is busy.');
  await expect(southPing).toBeEnabled();
  await expect(page.getByRole('article', { name: 'South' }).getByRole('alert')).toHaveText('The ping worker is busy.');
  await expect(north.getByRole('alert')).toHaveCount(0);
  expect(await commands(page)).toEqual([
    { method: 'checkAllLatency', args: [] },
    { method: 'checkLatency', args: ['a'] },
    { method: 'checkLatency', args: ['b'] },
  ]);
});
