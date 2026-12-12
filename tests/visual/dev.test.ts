import assert from 'node:assert/strict';
import test from 'node:test';
import type { VpnEvent } from '../../src/shared/vpn';

test('browser preview simulates VPN commands and events without native IPC', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 0, 1) });
  const copied: string[] = [];
  const opened: string[] = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { setTimeout, open(url: string) { opened.push(url); } },
  });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { async writeText(text: string) { copied.push(text); } },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(navigator, 'clipboard');
  });
  await import('../../src/dev/index');
  const vpn = window.vpn;
  const events: VpnEvent[] = [];
  const unsubscribe = vpn.onState(event => events.push(event));
  const state = async () => (await vpn.getState()).state;
  assert.equal((await state()).selectedId, 'demo:de');
  await vpn.copySubscriptionURL('demo');
  await vpn.openSubscriptionLink('demo', 'website');
  await vpn.openSubscriptionLink('demo', 'support');
  assert.deepEqual(copied, ['https://most.example/subscription']);
  assert.deepEqual(opened, ['https://most.example/', 'https://support.most.example/']);

  const source = 'https://example.org/demo';
  const imported = await vpn.importSubscription(source);
  const added = imported.state.subscriptions[1];
  await assert.rejects(vpn.importSubscription(source), /already added/);
  const refresh = vpn.refreshSubscription(added.id);
  assert.equal((await state()).refreshingSubscriptionId, added.id);
  const conflict = await vpn.refreshSubscription('demo');
  assert.ok(conflict.subscriptionRefresh?.error);
  assert.equal(events.at(-1), conflict);
  t.mock.timers.tick(600);
  assert.equal((await refresh).state.refreshingSubscriptionId, undefined);

  await vpn.selectServer(added.servers[0].id);
  assert.equal((await vpn.connect()).state.status, 'connecting');
  await vpn.disconnect();
  t.mock.timers.tick(500);
  assert.equal((await state()).status, 'disconnected');
  await vpn.connect();
  t.mock.timers.tick(500);
  assert.ok((await state()).connectedAt);
  assert.equal((await vpn.switchServer('demo:se')).state.status, 'stoppingForSwitch');
  t.mock.timers.tick(500);
  assert.equal((await state()).status, 'connectingForSwitch');
  t.mock.timers.tick(500);
  assert.equal((await state()).status, 'connected');
  await assert.rejects(vpn.removeSubscription('demo', false), /Confirm disconnecting/);

  await vpn.checkAllLatency();
  await assert.rejects(vpn.checkLatency('demo'), /current ping check/);
  t.mock.timers.tick(80);
  assert.equal((await state()).latency?.results['demo:de'].status, 'checking');
  await vpn.removeSubscription(added.id, false);
  t.mock.timers.tick(600);
  const latency = (await state()).latency;
  assert.equal(latency?.running, false);
  assert.equal(latency?.results['demo:de'].milliseconds, 42);
  assert.equal(latency?.results['demo:se'].status, 'unavailable');
  assert.equal(latency?.results[added.servers[0].id], undefined);
  const count = events.length;
  unsubscribe();
  await vpn.removeSubscription('demo', true);
  t.mock.timers.tick(500);
  assert.equal((await state()).status, 'disconnected');
  assert.deepEqual((await state()).subscriptions, []);
  assert.equal(events.length, count);
});
