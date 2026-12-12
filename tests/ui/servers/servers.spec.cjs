const { test, expect, state, open, emit, calls, reply, fail } = require('../fixture.cjs');

const connectedAt = '2026-01-01T11:59:00Z';
const connected = { status: 'connected', connectedAt };
const success = (milliseconds) => ({ status: 'success', milliseconds });
const running = (results) => ({ running: true, results });
const snap = (revision, overrides) => ({ ...state(overrides), revision });
const delta = (revision, serverId, result) => ({ revision, latencyUpdate: { serverId, result } });
const row = (page, name) => page.locator('.next-server').filter({ hasText: name });

test('active ping keeps settled results through a server switch and resumes pending rows', async ({ page }) => {
  await open(page, state(connected));
  const all = page.getByRole('button', { name: 'Check ping for all servers' });
  const north = page.getByRole('article', { name: 'North' });
  const helsinki = row(page, 'Helsinki');
  const berlin = row(page, 'Berlin');
  const berlinRadio = north.getByRole('radio', { name: /Berlin/ });
  const announcer = page.locator('#latency-announcement');
  await helsinki.click();
  await all.click();
  await reply(page, 'checkAllLatency', snap(2, { ...connected, latency: running({}) }));
  await expect(all).toHaveAttribute('aria-busy', 'true');
  await expect(berlin.getByRole('radio')).toHaveAccessibleDescription('Waiting to check latency.');
  await emit(page, delta(3, 'a:2', { status: 'checking', milliseconds: 0 }));
  await expect(berlinRadio).toHaveAccessibleDescription('Checking latency.');

  const settled = { 'a:1': success(999), 'b:1': success(250) };
  await emit(page, snap(4, { ...connected, latency: running({ ...settled, 'a:2': { status: 'checking' } }) }));
  await expect(helsinki.locator('.next-latency')).toHaveAttribute('data-status', 'medium');
  await expect(helsinki.getByText('999ms')).toBeVisible();
  await berlin.click();
  await reply(page, 'switchServer', snap(5, {
    status: 'stoppingForSwitch', selectedId: 'a:2', latency: running(settled),
  }));
  await expect(berlinRadio).toBeDisabled();
  await expect(berlinRadio).toHaveAccessibleDescription('Waiting to check latency.');
  await expect(helsinki.getByText('999ms')).toBeVisible();
  await expect(announcer).toHaveText('Checking ping for all servers.');
  await emit(page, snap(6, {
    status: 'connectingForSwitch', selectedId: 'a:2', latency: running(settled),
  }));
  await expect(berlinRadio).toBeDisabled();

  await emit(page, snap(7, { ...connected, selectedId: 'a:2', latency: running(settled) }));
  await expect(berlinRadio).toBeEnabled();
  await expect(berlinRadio).toBeChecked();
  await emit(page, delta(8, 'a:2', { status: 'checking', milliseconds: 0 }));
  await expect(berlinRadio).toHaveAccessibleDescription('Checking latency.');
  const finished = { ...settled, 'a:2': { status: 'unavailable', milliseconds: 0 } };
  await emit(page, snap(9, { ...connected, selectedId: 'a:2', latency: { running: false, results: finished } }));
  await expect(berlin.getByText('n/a')).toBeVisible();
  await expect(announcer).toHaveText('Server ping check complete.');
  expect(await calls(page)).toEqual([
    { method: 'getState', args: [] },
    { method: 'checkAllLatency', args: [] },
    { method: 'switchServer', args: ['a:2'] },
  ]);
});

test('removing servers during ping preserves other focus and drops their late updates', async ({ page }) => {
  await open(page, state({ latency: running({}) }));
  const north = page.getByRole('article', { name: 'North' });
  const berlin = north.getByRole('radio', { name: /Berlin/ });
  const [northData, southData] = state().state.subscriptions;
  await berlin.focus();
  await emit(page, snap(2, {
    selectedId: 'a:2', latency: running({}),
    subscriptions: [{ ...northData, servers: northData.servers.slice(1) }, southData],
  }));
  await expect(berlin).toBeFocused();
  await expect(north.getByRole('radio', { name: /Helsinki/ })).toHaveCount(0);

  await emit(page, delta(99, 'a:1', success(249)));
  await emit(page, delta(3, 'a:2', success(1000)));
  await expect(berlin).toHaveAccessibleDescription('Latency 1000 ms (slow).');
  await expect(north.getByRole('radio', { name: /Helsinki/ })).toHaveCount(0);
  await expect(berlin).toBeFocused();

  await emit(page, snap(4, {
    selectedId: 'b:1', latency: running({}),
    subscriptions: [{ ...northData, servers: [] }, southData],
  }));
  await expect(north.getByRole('heading', { name: 'North' })).toBeFocused();
  await expect(berlin).toHaveCount(0);
  await expect(page.getByRole('radio', { name: /Paris/ })).toBeChecked();
});

test('general ping failure appears outside cards and allows a new check', async ({ page }) => {
  await open(page);
  const all = page.getByRole('button', { name: 'Check ping for all servers' });
  await all.click();
  await fail(page, 'checkAllLatency', 'Could not start the global ping.');
  await expect(page.getByRole('alert')).toHaveText('Could not start the global ping.');
  await expect(page.getByRole('article').getByRole('alert')).toHaveCount(0);
  await expect(all).toBeEnabled();

  await all.click();
  await reply(page, 'checkAllLatency', snap(2, { latency: running({}) }));
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(all).toBeDisabled();
  await expect(all).toHaveAttribute('aria-busy', 'true');
});

test('server rows show the localized flag, protocol, and fallback name and icon', async ({ page }) => {
  const [north, south] = state().state.subscriptions;
  await open(page, state({
    subscriptions: [{ ...north, servers: [...north.servers, { id: 'a:3', name: '' }] }, south],
  }));
  const finland = row(page, 'Helsinki').getByRole('img', { name: 'Finland' });
  await expect(finland).toBeVisible();
  await expect.poll(() => finland.evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
  await expect(row(page, 'Helsinki').getByText('VLESS / TCP / TLS')).toBeVisible();
  await expect(row(page, 'Server 3').locator('.server-icon svg')).toBeVisible();
  await expect(row(page, 'Server 3').getByRole('radio', { name: 'Server 3' })).toBeEnabled();
});
