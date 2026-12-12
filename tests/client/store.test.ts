import { deepStrictEqual, strictEqual } from 'node:assert';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { test } from 'node:test';
import { createStore } from '../../src/renderer/store';
import type { Snapshot, VpnClient, VpnCommand, VpnEvent, VpnState } from '../../src/shared/vpn';

function snapshot(revision: number, overrides: Partial<VpnState> = {}): Snapshot {
  return {
    revision,
    state: {
      status: 'disconnected',
      selectedId: 'north:1',
      subscriptions: [{
        id: 'north', name: 'North', servers: [
          { id: 'north:1', name: 'Helsinki' },
          { id: 'north:2', name: 'Berlin' },
        ],
      }],
      ...overrides,
    },
  };
}

function controlledClient(...earlyEvents: VpnEvent[]) {
  const initial = Promise.withResolvers<Snapshot>();
  const select = Promise.withResolvers<Snapshot>();
  const power = Promise.withResolvers<Snapshot>();
  const refresh = Promise.withResolvers<Snapshot>();
  const ping = Promise.withResolvers<Snapshot>();
  const copy = Promise.withResolvers<void>();
  const listeners = new Set<(event: VpnEvent) => void>();
  const calls: [method: VpnCommand | 'onState' | 'offState', ...args: unknown[]][] = [];
  function command<T>(method: VpnCommand, reply: Promise<T>) {
    return (...args: unknown[]) => {
      calls.push([method, ...args]);
      return reply;
    };
  }
  const defaultReply = Promise.resolve(snapshot(0));
  const client: VpnClient = {
    getState: command('getState', initial.promise),
    importSubscription: command('importSubscription', defaultReply),
    refreshSubscription: command('refreshSubscription', refresh.promise),
    removeSubscription: command('removeSubscription', defaultReply),
    copySubscriptionURL: command('copySubscriptionURL', copy.promise),
    openSubscriptionLink: command('openSubscriptionLink', Promise.resolve()),
    selectServer: command('selectServer', select.promise),
    switchServer: command('switchServer', select.promise),
    connect: command('connect', power.promise),
    disconnect: command('disconnect', power.promise),
    checkLatency: command('checkLatency', ping.promise),
    checkAllLatency: command('checkAllLatency', ping.promise),
    onState(listener) {
      listeners.add(listener);
      calls.push(['onState']);
      earlyEvents.forEach(listener);
      return () => {
        listeners.delete(listener);
        calls.push(['offState']);
      };
    },
  };
  const emit = (event: VpnEvent) => listeners.forEach((listener) => listener(event));
  return { client, emit, calls, initial, select, power, refresh, copy, ping };
}

for (const eventFirst of [true, false]) {
  test(`selection keeps the newer state when the ${eventFirst ? 'event' : 'reply'} arrives first`, async (t) => {
    const bridge = controlledClient();
    const store = createStore(bridge.client);
    t.after(() => store.dispose());
    bridge.emit(snapshot(1));
    const previous = store.getSnapshot();
    const pending = store.select('north:2');
    const event = snapshot(3, { selectedId: 'north:2', status: 'connected' });
    const olderReply = snapshot(2, { selectedId: 'north:2' });
    if (eventFirst) bridge.emit(event);
    bridge.select.resolve(olderReply);
    await pending;
    if (!eventFirst) bridge.emit(event);

    strictEqual(store.getSnapshot().revision, 3);
    strictEqual(store.getSnapshot().state?.status, 'connected');
    strictEqual(store.getSnapshot().state?.selectedId, 'north:2');
    strictEqual(previous.revision, 1);
    strictEqual(previous.state?.selectedId, 'north:1');
    deepStrictEqual(bridge.calls, [['onState'], ['getState'], ['selectServer', 'north:2']]);
  });
}

test('a late initial response leaves the snapshot stable across React listener remounts', async (t) => {
  const bridge = controlledClient();
  const store = createStore(bridge.client);
  t.after(() => store.dispose());
  const firstRender = t.mock.fn();
  const secondRender = t.mock.fn();
  const stopFirst = store.subscribe(firstRender);
  bridge.emit(snapshot(4, { status: 'connected' }));
  const current = store.getSnapshot();
  strictEqual(firstRender.mock.callCount(), 1);
  stopFirst();

  const stopSecond = store.subscribe(secondRender);
  bridge.initial.resolve(snapshot(1));
  await nextTurn();
  strictEqual(store.getSnapshot(), current);
  strictEqual(secondRender.mock.callCount(), 0);
  bridge.emit(snapshot(5, { status: 'disconnected' }));
  strictEqual(secondRender.mock.callCount(), 1);
  strictEqual(firstRender.mock.callCount(), 1);
  stopSecond();
  deepStrictEqual(bridge.calls, [['onState'], ['getState']]);
});

test('connection, refresh and ping commands have independent locks and report ordinary failures', async (t) => {
  const bridge = controlledClient();
  const store = createStore(bridge.client);
  t.after(() => store.dispose());
  bridge.emit(snapshot(1));

  const connection = store.power();
  const refresh = store.refresh('north');
  const ping = store.ping();
  await Promise.all([store.power(), store.refresh('north'), store.ping('north')]);
  deepStrictEqual(bridge.calls.map(([method]) => method), [
    'onState', 'getState', 'connect', 'refreshSubscription', 'checkAllLatency',
  ]);
  bridge.power.reject(new Error('Could not connect Helsinki.'));
  bridge.refresh.resolve(snapshot(2));
  bridge.ping.resolve(snapshot(3));
  await Promise.all([connection, refresh, ping]);
  strictEqual(store.getSnapshot().connectionError, 'Could not connect Helsinki.');
  strictEqual(store.getSnapshot().revision, 3);
});

test('an early stale Refresh notice, copy result and Refresh rejection display once in arrival order', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const earlyFailure = {
    ...snapshot(1),
    subscriptionRefresh: { subscriptionId: 'north', error: 'Background request failed.' },
  };
  const bridge = controlledClient(snapshot(2), earlyFailure);
  const store = createStore(bridge.client);
  t.after(() => store.dispose());

  const earlyMessage = 'Could not refresh “North”. Background request failed.';
  deepStrictEqual(store.getSnapshot().notice, { message: earlyMessage, error: true });
  strictEqual(store.getSnapshot().revision, 2);
  const copy = store.copy('north');
  bridge.copy.resolve();
  await copy;
  const request = store.refresh('north');
  const failure = {
    ...snapshot(3),
    reply: true,
    subscriptionRefresh: { subscriptionId: 'north', error: 'Manual request failed.' },
  };
  bridge.emit(failure);
  bridge.refresh.resolve(failure);
  await request;

  t.mock.timers.tick(2499);
  strictEqual(store.getSnapshot().notice?.message, earlyMessage);
  t.mock.timers.tick(1);
  strictEqual(store.getSnapshot().notice?.message, 'Subscription URL copied.');
  t.mock.timers.tick(2500);
  deepStrictEqual(store.getSnapshot().notice, {
    message: 'Could not refresh “North”. Manual request failed.',
    error: true,
  });
  t.mock.timers.tick(2500);
  strictEqual(store.getSnapshot().notice, undefined);
});

test('worker unavailability survives an initial error and disposal drops queued work', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const failed = {
    ...snapshot(4, { status: 'error', error: 'Worker unavailable.' }),
    workerUnavailable: true,
    subscriptionRefresh: { subscriptionId: 'north', error: 'Worker unavailable.' },
  };
  const bridge = controlledClient(failed);
  const store = createStore(bridge.client);
  bridge.initial.reject(new Error('Initial request failed.'));
  await nextTurn();
  strictEqual(store.getSnapshot().state?.error, 'Worker unavailable.');
  strictEqual(store.getSnapshot().workerUnavailable, true);
  strictEqual(store.getSnapshot().connectionError, '');
  const listener = t.mock.fn();
  store.subscribe(listener);
  store.dispose();
  const disposed = store.getSnapshot();
  t.mock.timers.tick(2500);
  bridge.emit(snapshot(5));
  strictEqual(store.getSnapshot(), disposed);
  strictEqual(listener.mock.callCount(), 0);
  deepStrictEqual(bridge.calls, [['onState'], ['getState'], ['offState']]);
});
