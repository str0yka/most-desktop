import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import type { CommandReply, Snapshot, VpnClient } from '../../src/shared/vpn';

const snapshot: Snapshot = {
  revision: 1, state: { status: 'disconnected', subscriptions: [], selectedId: '' },
};

function loadPreload(response: CommandReply) {
  let vpn!: VpnClient;
  const calls: unknown[][] = [];
  const ipcRenderer = Object.assign(new EventEmitter(), {
    invoke(channel: string, ...args: unknown[]) {
      assert.equal(channel, 'vpn:request');
      calls.push(args);
      return Promise.resolve(response);
    },
    send(channel: string) {
      assert.equal(channel, 'vpn:state-ready');
      ipcRenderer.emit('vpn:state', {}, snapshot);
    },
  });
  const contextBridge = {
    exposeInMainWorld(key: string, api: VpnClient) {
      assert.equal(key, 'vpn');
      vpn = api;
    },
  };
  runInNewContext(readFileSync('app/out/preload.cjs', 'utf8'), {
    require(name: string) {
      assert.equal(name, 'electron');
      return { contextBridge, ipcRenderer };
    },
  });
  return { vpn, calls, ipcRenderer };
}

test('the sandbox bridge exposes only the twelve commands and the state subscription', async () => {
  const { vpn, calls } = loadPreload({ snapshot });
  const url = 'https://example.org/%zz';
  assert.equal(await vpn.getState(), snapshot);
  await vpn.importSubscription(url);
  await vpn.refreshSubscription('sub', url);
  await vpn.removeSubscription('sub', true);
  await vpn.selectServer('sub:id');
  await vpn.switchServer('sub:id');
  await vpn.connect();
  await vpn.disconnect();
  await vpn.checkLatency('sub');
  await vpn.checkAllLatency();
  assert.equal(await vpn.copySubscriptionURL('sub'), undefined);
  assert.equal(await vpn.openSubscriptionLink('sub', 'website'), undefined);
  assert.deepEqual(calls, [
    ['getState', undefined, undefined], ['importSubscription', url, undefined],
    ['refreshSubscription', 'sub', url], ['removeSubscription', 'sub', true],
    ['selectServer', 'sub:id', undefined], ['switchServer', 'sub:id', undefined],
    ['connect', undefined, undefined], ['disconnect', undefined, undefined],
    ['checkLatency', 'sub', undefined], ['checkAllLatency', undefined, undefined],
    ['copySubscriptionURL', 'sub', undefined], ['openSubscriptionLink', 'sub', 'website'],
  ]);
  assert.deepEqual(Object.keys(vpn).sort(), [...calls.map(([name]) => name), 'onState'].sort());
});

test('the listener is installed before ready, never receives the IPC event and unsubscribes', () => {
  const { vpn, ipcRenderer } = loadPreload({});
  const received: unknown[][] = [];
  const unsubscribe = vpn.onState((...args) => received.push(args));
  unsubscribe();
  ipcRenderer.emit('vpn:state', {}, snapshot);
  assert.deepEqual(received, [[snapshot]]);
  assert.equal(ipcRenderer.listenerCount('vpn:state'), 0);
});

test('ordinary failures reject, refresh failures with state resolve, void replies need no data', async () => {
  const { vpn } = loadPreload({ error: 'failed', snapshot });
  await assert.rejects(vpn.getState(), /failed/);
  await assert.rejects(vpn.copySubscriptionURL('sub'), /failed/);
  const updated = { ...snapshot, subscriptionRefresh: { subscriptionId: 'sub', error: 'failed' } };
  const failed = loadPreload({ error: 'failed', snapshot: updated });
  assert.equal(await failed.vpn.refreshSubscription('sub'), updated);
  const empty = loadPreload({});
  assert.equal(await empty.vpn.openSubscriptionLink('sub', 'support'), undefined);
  assert.equal(await empty.vpn.copySubscriptionURL('sub'), undefined);
});
