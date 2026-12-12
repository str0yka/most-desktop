import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStore } from '../../src/renderer/store';
import type { Snapshot, VpnClient, VpnEvent, VpnState } from '../../src/shared/vpn';

const server = { name: 'Test', transport: '', security: '', protocol: 'vless' };
const subscriptions = ['a', 'b'].map(id => ({
  id, name: id, servers: [{ ...server, id: id + ':1' }], hasWebsiteURL: true, hasSupportURL: true,
}));
function snapshot(revision: number, patch: Partial<VpnState> = {}): Snapshot {
  return { revision, state: { status: 'disconnected', selectedId: 'a:1', subscriptions, ...patch } };
}
const failed = { ...snapshot(4), reply: true, subscriptionRefresh: { subscriptionId: 'a', name: 'a', error: 'failed' } };

function setup(overrides: Partial<VpnClient> = {}, early?: Snapshot) {
  const calls: string[] = [];
  let emit!: (event: VpnEvent) => void;
  const initial = Promise.withResolvers<Snapshot>();
  const client: VpnClient = {
    onState(callback) {
      calls.push('listen');
      emit = callback;
      if (early) callback(early);
      return () => { calls.push('off'); };
    },
    getState() { calls.push('get'); return initial.promise; },
    async copySubscriptionURL() {},
    async openSubscriptionLink() { calls.push('open'); },
    async refreshSubscription() { return failed; },
    async connect() { calls.push('connect'); return snapshot(2, { status: 'connecting' }); },
    async checkAllLatency() { calls.push('ping'); return snapshot(3); },
    async importSubscription() { calls.push('import'); return snapshot(4); },
    async checkLatency() { throw Error('ping'); },
    async removeSubscription() { throw Error('remove'); },
    async disconnect() { throw Error('disconnect'); },
    async switchServer() { throw Error('switch'); },
    async selectServer() { throw Error('select'); },
    ...overrides,
  };
  return { store: createStore(client), initial, emit: (event: VpnEvent) => emit(event), calls };
}

test('mounts share one listening session, a late initial snapshot cannot roll back events', async () => {
  const { store, initial, emit, calls } = setup();
  store.subscribe(() => {})();
  store.subscribe(() => {})();
  emit(snapshot(2, { status: 'connected', selectedId: 'b:1' }));
  const latest = store.getSnapshot();
  initial.resolve(snapshot(1));
  await initial.promise;
  assert.equal(store.getSnapshot(), latest);
  assert.equal(latest.state.selectedId, 'b:1');
  store.dispose();
  assert.deepEqual(calls, ['listen', 'get', 'off']);
});

test('out-of-scope, removed and stopped latency events cannot advance revision', () => {
  const { store, emit } = setup();
  const latency = { running: true, subscriptionId: 'a', results: {} };
  const delta = (serverId: string) => emit({ revision: 10, latencyUpdate: {
    serverId, result: { status: 'success', milliseconds: 42 },
  } });
  emit(snapshot(1, { latency }));
  const first = store.getSnapshot();
  delta('b:1');
  assert.equal(store.getSnapshot(), first);
  emit(snapshot(2, { latency: { ...latency, subscriptionId: '' }, subscriptions: subscriptions.slice(1) }));
  delta('a:1');
  assert.equal(store.getSnapshot().revision, 2);
  delta('b:1');
  const latest = store.getSnapshot();
  assert.deepEqual(latency.results, {});
  assert.equal(first.state.subscriptions[1], latest.state.subscriptions[0]);
  assert.equal(latest.state.latency?.results['b:1'].milliseconds, 42);
  emit(snapshot(11));
  emit({ revision: 12, latencyUpdate: { serverId: 'b:1', result: { status: 'checking' } } });
  assert.equal(store.getSnapshot().revision, 11);
  assert.equal(store.getSnapshot().announcement, 'Server ping check stopped.');
});

for (const early of [false, true]) {
  test('refresh event owns exactly one timed notice, event first = ' + early, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { store, emit } = setup({}, early ? failed : undefined);
    assert.equal(await store.refresh('a'), false);
    if (!early) {
      assert.equal(store.getSnapshot().notice, undefined);
      emit(failed);
    }
    await store.copy('a');
    emit({ ...failed, revision: 3, subscriptionRefresh: { subscriptionId: 'b', error: 'later' } });
    for (const text of ['Could not refresh “a”. failed', 'Subscription URL copied.', 'Could not refresh “b”. later']) {
      t.mock.timers.tick(2499);
      assert.equal(store.getSnapshot().notice?.message, text);
      t.mock.timers.tick(1);
    }
    assert.equal(store.getSnapshot().notice, undefined);
    store.dispose();
  });
}

test('command locks are synchronous and independent, a terminal event survives all replies', async () => {
  const { store, emit, calls } = setup();
  emit(snapshot(1));
  const pending = [store.connect(), store.connect(), store.ping(), store.ping(),
    store.add('', assert.fail), store.add('', assert.fail)];
  emit({ ...snapshot(5, { status: 'error' }), workerUnavailable: true });
  await Promise.all(pending);
  emit(snapshot(6));
  await store.open('a', 'website', assert.fail);
  assert.equal(store.getSnapshot().unavailable, true);
  assert.deepEqual(calls, ['listen', 'get', 'connect', 'ping', 'import']);
});

test('ordinary rejections do not mark the worker unavailable, only unsolicited state clears connection errors', async () => {
  const { store, emit } = setup({
    async connect() { throw Error('failed'); },
    async refreshSubscription() { throw Error('offline'); },
  });
  emit(snapshot(1));
  await store.connect();
  emit({ ...snapshot(2), reply: true });
  assert.equal(store.getSnapshot().connectionError, 'failed');
  emit(snapshot(3));
  assert.equal(store.getSnapshot().connectionError, '');
  assert.equal(await store.refresh('a'), false);
  assert.equal(store.getSnapshot().notice?.message, 'Could not refresh “a”. offline');
  assert.equal(store.getSnapshot().unavailable, false);
  store.dispose();
});
