import { deepStrictEqual, rejects, strictEqual } from 'node:assert';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { createClient } from '../../src/preload/bridge';
import type { Snapshot, VpnCommand, VpnEvent, VpnResponse } from '../../src/shared/vpn';

const snapshot = {
  revision: 1,
  state: { status: 'disconnected', selectedId: '', subscriptions: [] },
} satisfies Snapshot;

function fakeIpc(respond: (method: VpnCommand) => VpnResponse = () => ({})) {
  const events = new EventEmitter();
  const invokes: [channel: string, method: VpnCommand, value?: string, detail?: boolean | string][] = [];
  const sends: string[] = [];
  const client = createClient({
    async invoke(...args) {
      invokes.push(args);
      return respond(args[1]);
    },
    on: events.on.bind(events),
    removeListener: events.removeListener.bind(events),
    send: (channel) => { sends.push(channel); },
  });
  return { client, events, invokes, sends };
}

test('bridge sends all commands and their arguments over the request channel', async () => {
  const { client, invokes } = fakeIpc((method) =>
    method === 'copySubscriptionURL' || method === 'openSubscriptionLink' ? {} : { snapshot });
  const source = 'https://provider.invalid/subscription';
  strictEqual(await client.getState(), snapshot);
  strictEqual(await client.importSubscription(source), snapshot);
  strictEqual(await client.refreshSubscription('north'), snapshot);
  strictEqual(await client.refreshSubscription('north', source), snapshot);
  strictEqual(await client.removeSubscription('north', true), snapshot);
  strictEqual(await client.copySubscriptionURL('north'), undefined);
  strictEqual(await client.openSubscriptionLink('north', 'website'), undefined);
  strictEqual(await client.openSubscriptionLink('north', 'support'), undefined);
  strictEqual(await client.selectServer('north:1'), snapshot);
  strictEqual(await client.switchServer('north:2'), snapshot);
  strictEqual(await client.connect(), snapshot);
  strictEqual(await client.disconnect(), snapshot);
  strictEqual(await client.checkLatency('north'), snapshot);
  strictEqual(await client.checkAllLatency(), snapshot);
  deepStrictEqual(invokes, [
    ['vpn:request', 'getState', undefined, undefined],
    ['vpn:request', 'importSubscription', source, undefined],
    ['vpn:request', 'refreshSubscription', 'north', undefined],
    ['vpn:request', 'refreshSubscription', 'north', source],
    ['vpn:request', 'removeSubscription', 'north', true],
    ['vpn:request', 'copySubscriptionURL', 'north', undefined],
    ['vpn:request', 'openSubscriptionLink', 'north', 'website'],
    ['vpn:request', 'openSubscriptionLink', 'north', 'support'],
    ['vpn:request', 'selectServer', 'north:1', undefined],
    ['vpn:request', 'switchServer', 'north:2', undefined],
    ['vpn:request', 'connect', undefined, undefined],
    ['vpn:request', 'disconnect', undefined, undefined],
    ['vpn:request', 'checkLatency', 'north', undefined],
    ['vpn:request', 'checkAllLatency', undefined, undefined],
  ]);
});

test('bridge rejects ordinary errors and preserves snapshots that carry a Refresh failure', async () => {
  const message = 'The provider could not be contacted.';
  const refreshFailure = {
    ...snapshot,
    subscriptionRefresh: { subscriptionId: 'north', error: message },
  } satisfies Snapshot;
  const { client } = fakeIpc((method) => {
    if (method === 'refreshSubscription') return { error: message, snapshot: refreshFailure };
    if (method === 'copySubscriptionURL') return { error: 'Clipboard unavailable.' };
    return { error: 'VPN worker unavailable.', snapshot };
  });
  await rejects(client.connect(), { message: 'VPN worker unavailable.' });
  await rejects(client.copySubscriptionURL('north'), { message: 'Clipboard unavailable.' });
  strictEqual(await client.refreshSubscription('north'), refreshFailure);
});

test('onState signals readiness, forwards only data, and stops delivery after unsubscribe', () => {
  const { client, events, sends } = fakeIpc();
  const received: VpnEvent[][] = [];
  const unsubscribe = client.onState((...args) => { received.push(args); });
  deepStrictEqual(sends, ['vpn:state-ready']);

  const ping = {
    revision: 2,
    latencyUpdate: { serverId: 'north:1', result: { status: 'success', milliseconds: 42 } },
  } satisfies VpnEvent;
  const ipcEvent = { sender: 'fake sender' };
  events.emit('vpn:state', ipcEvent, snapshot);
  events.emit('vpn:state', ipcEvent, ping);
  unsubscribe();
  events.emit('vpn:state', ipcEvent, { ...snapshot, revision: 3 });
  deepStrictEqual(received, [[snapshot], [ping]]);
});
