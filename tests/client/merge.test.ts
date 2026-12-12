import { deepStrictEqual, notStrictEqual, strictEqual } from 'node:assert';
import { test } from 'node:test';
import { merge } from '../../src/renderer/state/merge';
import type { Model } from '../../src/renderer/state/merge';
import type { LatencyEvent, LatencyResult, Snapshot, VpnState } from '../../src/shared/vpn';

const initial: Model = { revision: -1, workerUnavailable: false };
const state: VpnState = {
  status: 'disconnected',
  selectedId: 'north:1',
  subscriptions: [
    { id: 'north', name: 'North', servers: [{ id: 'north:1', name: 'Helsinki' }] },
    { id: 'south', name: 'South', servers: [{ id: 'south:1', name: 'Paris' }] },
  ],
};

function snapshot(revision: number, changes: Partial<VpnState> = {}): Snapshot {
  return { revision, state: { ...state, ...changes } };
}

function delta(revision: number, serverId: string, result: LatencyResult = { status: 'checking' }): LatencyEvent {
  return { revision, latencyUpdate: { serverId, result } };
}

test('the first arrival at a revision wins, with a stale getState ignored in both orders', () => {
  const event = snapshot(4, { status: 'connected' });
  const reply = { ...event, reply: true };
  for (const [first, second] of [[event, reply], [reply, event]]) {
    const current = merge(initial, first);
    strictEqual(current.state, first.state);
    strictEqual(current.state?.status, 'connected');
    strictEqual(merge(current, second), current);
    strictEqual(merge(current, snapshot(2)), current);
  }
});

test('worker failure is terminal for the current page', () => {
  const failed = { ...snapshot(4, { status: 'error' }), workerUnavailable: true };
  const current = merge(initial, failed);
  strictEqual(current.workerUnavailable, true);
  strictEqual(merge(current, snapshot(3)), current);
  strictEqual(merge(current, delta(5, 'north:1')), current);
  strictEqual(merge(current, snapshot(6)), current);
});

test('an accepted ping delta copies the relevant state branches without mutating earlier snapshots', () => {
  const results = Object.freeze({ 'south:1': Object.freeze({ status: 'unavailable' as const }) });
  const latency = Object.freeze({ running: true, subscriptionId: 'north', results });
  const input = snapshot(3, { latency });
  Object.freeze(input.state);
  const current = Object.freeze(merge(initial, input));
  const result = { status: 'success', milliseconds: 42 } as const;

  const next = merge(current, delta(4, 'north:1', result));

  strictEqual(next.revision, 4);
  notStrictEqual(next, current);
  notStrictEqual(next.state, current.state);
  notStrictEqual(next.state?.latency, current.state?.latency);
  strictEqual(current.state?.latency?.results, results);
  deepStrictEqual(next.state?.latency?.results, { 'south:1': results['south:1'], 'north:1': result });
  strictEqual(next.state?.subscriptions, current.state?.subscriptions);
  strictEqual(merge(next, delta(4, 'north:1')), next);
});

test('a late delta for a removed server leaves room for an earlier authoritative revision', () => {
  const running = snapshot(3, { latency: { running: true, results: {} } });
  const afterRemoval = merge(merge(initial, running), snapshot(4, {
    subscriptions: state.subscriptions.slice(1),
    selectedId: 'south:1',
    latency: running.state.latency,
  }));

  const ignored = merge(afterRemoval, delta(6, 'north:1'));
  strictEqual(ignored, afterRemoval);
  strictEqual(ignored.revision, 4);
  const finished = merge(ignored, snapshot(5, {
    subscriptions: state.subscriptions.slice(1),
    selectedId: 'south:1',
    latency: { running: false, results: {} },
  }));
  strictEqual(finished.revision, 5);
  strictEqual(finished.state?.latency?.running, false);
});

test('deltas require a running check that includes the server', () => {
  const foreignDelta = delta(5, 'south:1');
  const idle = merge(initial, snapshot(1, { latency: { running: false, results: {} } }));
  const scoped = merge(initial, snapshot(2, { latency: { running: true, subscriptionId: 'north', results: {} } }));
  strictEqual(merge(initial, foreignDelta), initial);
  strictEqual(merge(idle, foreignDelta), idle);
  strictEqual(merge(scoped, foreignDelta), scoped);

  const global = merge(initial, snapshot(3, { latency: { running: true, results: {} } }));
  const accepted = merge(global, foreignDelta);
  strictEqual(accepted.revision, 5);
  deepStrictEqual(accepted.state?.latency?.results, { 'south:1': { status: 'checking' } });
});
