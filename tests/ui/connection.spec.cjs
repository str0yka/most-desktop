const { test, expect, snapshot, alpha, beta, connected, failure } = require('./window.cjs');

test('selection, connect, cancel and retry; latest event wins', async ({ page, vpn }) => {
  const button = page.locator('#connection-button');
  const status = page.locator('#connection-status');
  const row = page.locator('.next-server').first();
  await vpn.reply('getState', snapshot(1, { selectedId: '' }));
  await expect(button).toBeDisabled();
  await row.click();
  await vpn.calls(['selectServer', 'a:0']);
  await vpn.reply('selectServer', snapshot(2));
  await expect(row.locator('input')).toBeChecked();
  await row.click();
  await button.click();
  await vpn.calls(['connect']);
  await expect(button).toBeDisabled();
  await expect(page.locator('#connection')).toBeFocused();
  await vpn.reply('connect', snapshot(3, { status: 'connecting' }));
  await expect(button).toHaveAccessibleName('Cancel connection');
  await expect(button).toBeFocused();
  await expect(page.locator('#elapsed')).toHaveText('00:00:00');
  await vpn.photo('connecting');
  await button.click();
  await vpn.calls(['disconnect']);
  await vpn.emit(snapshot(5));
  await vpn.reply('disconnect', snapshot(4, { status: 'disconnecting' }));
  await expect(status).toHaveText('Disconnected');
  await button.click();
  await vpn.calls(['connect']);
  await vpn.reject('connect', 'Connection failed.');
  await expect(page.locator('#connection-error')).toHaveText('Connection failed.');
  await expect(button).toBeEnabled();
  await vpn.photo('connection-error');
  await button.click();
  await vpn.calls(['connect']);
  await vpn.reply('connect', snapshot(6, connected));
  await expect(status).toHaveText('Connected');
  await expect(page.locator('#elapsed')).toHaveText('01:02:03');
  await page.clock.runFor(1000);
  await expect(page.locator('#elapsed')).toHaveText('01:02:04');
  await vpn.photo('connected');
});

test('switch in place; both phases locked until confirmation', async ({ page, vpn }) => {
  await vpn.emit(snapshot(2, connected));
  await vpn.reply('getState', snapshot(1));
  await expect(page.locator('#connection-button')).toHaveAccessibleName('Disconnect VPN');
  await page.locator('.next-server').nth(1).click();
  await vpn.calls(['switchServer', 'a:1']);
  await vpn.reply('switchServer', snapshot(3, { status: 'stoppingForSwitch' }));
  await expect(page.locator('#connection-button')).toBeDisabled();
  await expect(page.locator('input[type=radio]:enabled')).toHaveCount(0);
  await vpn.emit(snapshot(4, { status: 'connectingForSwitch', selectedId: 'a:1' }));
  await expect(page.locator('#app')).toHaveAttribute('data-connection-status', 'connectingForSwitch');
  await expect(page.locator('#connection-button')).toBeDisabled();
  await expect(page.locator('input[type=radio]:enabled')).toHaveCount(0);
  await vpn.photo('switching');
  await vpn.emit(snapshot(5, { ...connected, selectedId: 'a:1' }));
  await expect(page.locator('input:checked')).toHaveValue('a:1');
  await page.locator('#connection-button').click();
  await vpn.calls(['disconnect']);
  await vpn.reply('disconnect', snapshot(6, { selectedId: 'a:1' }));
  await expect(page.locator('#connection-status')).toHaveText('Disconnected');
});

test('ping thresholds, scope, status announcements and errors', async ({ page, vpn }) => {
  const all = page.locator('#check-all-latency');
  const ping = page.locator('.check-latency').first();
  const status = page.locator('#latency-announcement');
  await vpn.reply('getState', snapshot(1));
  await ping.click();
  await vpn.calls(['checkLatency', 'a']);
  await expect(all).toBeDisabled();
  await expect(ping).toHaveAttribute('aria-busy', 'true');
  await vpn.reject('checkLatency', 'Card error.');
  await expect(page.locator('.subscription-error').first()).toHaveText('Card error.');
  await all.click();
  await vpn.calls(['checkAllLatency']);
  await vpn.reject('checkAllLatency', 'Global error.');
  await expect(page.locator('#server-error')).toHaveText('Global error.');
  await ping.click();
  await vpn.calls(['checkLatency', 'a']);
  const latency = { running: true, subscriptionId: 'a', results: {} };
  await vpn.reply('checkLatency', snapshot(2, { latency }));
  await expect(status).toHaveText('Checking server ping.');
  await expect(page.locator('.next-latency[data-status=queued]')).toHaveCount(5);
  await expect(page.locator('.next-latency').last()).toHaveAttribute('data-status', 'idle');
  await vpn.emit({ revision: 3, latencyUpdate: { serverId: 'a:0', result: { status: 'checking' } } });
  await expect(page.locator('.latency-description').first()).toHaveText('Checking latency.');
  await vpn.photo('ping-running');
  const values = [249, 250, 999, 1000, null];
  for (const [i, milliseconds] of values.entries()) {
    const serverId = 'a:' + i;
    const result = milliseconds === null ? { status: 'unavailable' } : { status: 'success', milliseconds };
    latency.results[serverId] = result;
    await vpn.emit({ revision: 4 + i, latencyUpdate: { serverId, result } });
    await expect(page.locator('.next-latency').nth(i)).toHaveAttribute('data-status',
      ['fast', 'medium', 'medium', 'slow', 'unavailable'][i]);
  }
  await expect(page.locator('.latency-value')).toHaveText(['249ms', '250ms', '999ms', '1000ms', 'n/a', '']);
  await vpn.emit(snapshot(9, { latency: { running: false, results: latency.results } }));
  await expect(status).toHaveText('Server ping check complete.');
  await vpn.photo('ping-results');
  await vpn.emit({ revision: 10, latencyUpdate: { serverId: 'a:0', result: { status: 'unavailable' } } });
  await expect(page.locator('.latency-value').first()).toHaveText('249ms');
});

test('global ping survives transitions, row removal and stale deltas', async ({ page, vpn }) => {
  const latency = { running: true, results: {} };
  const all = page.locator('#check-all-latency');
  await vpn.reply('getState', snapshot(1));
  await all.click();
  await vpn.calls(['checkAllLatency']);
  await vpn.reply('checkAllLatency', snapshot(2, { latency }));
  await expect(page.locator('#latency-announcement')).toHaveText('Checking ping for all servers.');
  await vpn.emit(snapshot(3, { latency, status: 'connecting' }));
  await expect(page.locator('#connection-status')).toHaveText('Connecting…');
  await expect(all).toBeDisabled();
  await vpn.emit(snapshot(4, { ...connected, latency }));
  await expect(page.locator('#connection-status')).toHaveText('Connected');
  const first = page.locator('input[type=radio]').first();
  await first.focus();
  const subscriptions = [{ ...alpha, servers: alpha.servers.slice(0, 4) }, beta];
  await vpn.emit(snapshot(5, { ...connected, latency, subscriptions }));
  await expect(page.locator('input[type=radio]')).toHaveCount(5);
  await expect(first).toBeFocused();
  await vpn.emit({ revision: 99, latencyUpdate: { serverId: 'a:4', result: { status: 'unavailable' } } });
  await vpn.emit(snapshot(6, { ...connected, subscriptions }));
  await expect(page.locator('#latency-announcement')).toHaveText('Server ping check stopped.');
  await expect(all).toBeEnabled();
  await expect(page.locator('input[value="a:4"]')).toHaveCount(0);
  await first.focus();
  await vpn.emit(snapshot(7, { subscriptions: [{ ...alpha, servers: [] }, beta], selectedId: '' }));
  await expect(page.locator('.subscription-name').first()).toBeFocused();
});

const unavailable = snapshot(3, { status: 'error', error: 'Worker unavailable.' }, { workerUnavailable: true });

test('C11: early refresh failure followed by terminal state survives getState rejection', async ({ page, vpn }) => {
  const notice = page.locator('.subscription-notice');
  await vpn.emit(snapshot(2, {}, { subscriptionRefresh: failure }));
  await vpn.emit(unavailable);
  await vpn.reject('getState', 'Worker unavailable.');
  await expect(page.locator('#connection-error')).toHaveText('Worker unavailable.');
  await expect(page.locator('#connection-button')).toBeDisabled();
  await expect(page.locator('#subscription-trigger')).toBeDisabled();
  await expect(notice).toHaveText('Could not refresh “Alpha”. Refresh failed.');
  await page.clock.runFor(2500);
  await expect(notice).toBeEmpty();
});

test('C11: links stay visible but inert after worker failure', async ({ page, vpn }) => {
  await vpn.reply('getState', snapshot(1));
  await vpn.emit(unavailable);
  await expect(page.locator('#connection-status')).toHaveText('VPN error');
  for (const label of ['Website', 'Support']) {
    const link = page.getByRole('button', { name: label });
    await expect(link).toBeVisible();
    await expect(link).toBeDisabled();
    await link.click({ force: true });
    await link.focus();
    await expect(link).not.toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
  }
  await vpn.calls();

  // Each navigation creates a fresh bridge. Simulate restart with a live worker.
  await page.reload();
  await vpn.calls(['getState']);
  await vpn.reply('getState', snapshot(1, { status: 'error', error: 'Connection failed.' }));
  await page.getByRole('button', { name: 'Support' }).click();
  await vpn.calls(['openSubscriptionLink', 'a', 'support']);
  await vpn.reply('openSubscriptionLink');
});
