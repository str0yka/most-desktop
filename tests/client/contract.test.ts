import { deepStrictEqual, strictEqual } from 'node:assert';
import { test } from 'node:test';
import type { Snapshot, Subscription, VpnClient, VpnEvent } from '../../src/shared/vpn';

const subscription = {
  id: 'north',
  name: 'North',
  hasWebsiteURL: true,
  hasSupportURL: false,
  usedBytes: '9007199254740993',
  totalBytes: '0',
  servers: [
    { id: 'north:1', name: 'Helsinki', protocol: 'vless', transport: 'raw', security: 'tls' },
  ],
} satisfies Subscription;

const snapshot = {
  revision: 1,
  state: {
    status: 'disconnected',
    selectedId: 'north:1',
    subscriptions: [subscription],
  },
} satisfies Snapshot;

test('subscription metadata preserves omitted fields, zero and counters beyond safe integers', () => {
  const { lastUpdatedAt, expiresAt }: Subscription = subscription;
  strictEqual(BigInt(subscription.usedBytes), 9_007_199_254_740_993n);
  strictEqual(subscription.totalBytes, '0');
  strictEqual(lastUpdatedAt, undefined);
  strictEqual(expiresAt, undefined);
});

test('a state listener distinguishes a state reply from an incremental ping update', () => {
  const events: VpnEvent[] = [
    { ...snapshot, reply: true },
    { revision: 2, latencyUpdate: { serverId: 'north:1', result: { status: 'success', milliseconds: 42 } } },
  ];
  let selectedId: string | undefined;
  const pingByServer = new Map<string, number>();
  const onState: Parameters<VpnClient['onState']>[0] = (event) => {
    if ('latencyUpdate' in event) {
      const { serverId, result } = event.latencyUpdate;
      if (result.status === 'success') pingByServer.set(serverId, result.milliseconds);
    } else {
      selectedId = event.state.selectedId;
    }
  };
  events.forEach(onState);

  strictEqual(selectedId, 'north:1');
  deepStrictEqual([...pingByServer], [['north:1', 42]]);
});

// TypeScript checks these examples without invoking the bridge.
export function rejectIncompatibleBridgeCalls(client: VpnClient, event: VpnEvent) {
  // @ts-expect-error Disconnect consent must be a boolean.
  void client.removeSubscription('north', 'true');
  // @ts-expect-error Only the named Website and Support kinds are exposed.
  void client.openSubscriptionLink('north', 'help');
  // @ts-expect-error Copying does not return state.
  const copyResult: Promise<Snapshot> = client.copySubscriptionURL('north');
  // @ts-expect-error A listener must accept incremental ping events as well as snapshots.
  client.onState((snapshotOnly: Snapshot) => { void snapshotOnly.state; });
  // @ts-expect-error Incremental ping events cannot be returned as command replies.
  const getState: VpnClient['getState'] = async () => event;
  // @ts-expect-error Numeric counters would lose precision on the bridge.
  const numericCounter: Subscription = { ...subscription, usedBytes: 9_007_199_254_740_992 };
  void [copyResult, getState, numericCounter];
}
