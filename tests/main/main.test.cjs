const assert = require('node:assert/strict');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { test } = require('node:test');
const { launch } = require('./harness.cjs');

const workerError = 'The VPN process is unavailable. Check the build and restart Most.';
const connected = {
  status: 'connected',
  selectedId: 'north:1',
  connectedAt: '2026-01-01T11:59:00Z',
  subscriptions: [{ id: 'north', name: 'North', servers: [{ id: 'north:1', name: 'Helsinki' }] }],
};
const refreshFailure = { subscriptionId: 'north', name: 'North', error: 'Refresh failed.' };

function reload(main) {
  main.contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  main.ready();
}

test('startup delivers the queued Refresh failure once and replays the terminal state on reload', async () => {
  const main = await launch();
  main.receive({ state: connected, subscriptionRefresh: refreshFailure });
  main.child.emit('close');
  assert.deepEqual(main.events, []);

  main.ready();
  assert.deepEqual(main.events.map(({ channel }) => channel), ['vpn:state', 'vpn:state']);
  const [notice, terminal] = main.events.map(({ snapshot }) => snapshot);
  assert.deepEqual(notice.subscriptionRefresh, refreshFailure);
  assert.ok(terminal.revision > notice.revision);
  assert.equal(terminal.workerUnavailable, true);
  assert.equal(terminal.state.status, 'error');
  assert.equal(terminal.state.error, workerError);
  assert.equal(terminal.state.connectedAt, undefined);
  assert.equal(terminal.state.selectedId, 'north:1');
  assert.deepEqual(terminal.state.subscriptions, connected.subscriptions);

  main.ready();
  assert.equal(main.events.length, 2);
  reload(main);
  assert.equal(main.events.length, 3);
  assert.deepEqual(main.events[2].snapshot, terminal);
  assert.equal(main.events.filter(({ snapshot }) => snapshot.subscriptionRefresh?.error).length, 1);
});

test('worker failure during an automatic Refresh produces one notification', async () => {
  const main = await launch();
  main.receive({ state: { ...connected, refreshingSubscriptionId: 'north' } });
  main.child.emit('error', new Error('test worker error'));
  main.child.emit('close');
  main.ready();

  const notices = main.events.filter(({ snapshot }) => snapshot.subscriptionRefresh?.error);
  assert.equal(notices.length, 1);
  assert.deepEqual(notices[0].snapshot.subscriptionRefresh, {
    subscriptionId: 'north', name: 'North', error: workerError,
  });
  assert.equal(main.events.at(-1).snapshot.workerUnavailable, true);
  assert.equal(main.events.at(-1).snapshot.state.refreshingSubscriptionId, undefined);
  reload(main);
  assert.equal(main.events.at(-1).snapshot.workerUnavailable, true);
  assert.equal(main.events.at(-1).snapshot.subscriptionRefresh, undefined);
});

test('an error followed by close rejects pending requests and publishes unavailability only once', async () => {
  const main = await launch();
  main.ready();
  const getState = main.request('getState');
  const refresh = main.request('refreshSubscription', 'north');
  assert.deepEqual(main.requests.map(({ method }) => method), ['getState', 'refreshSubscription']);
  main.receive({ state: { ...connected, refreshingSubscriptionId: 'north', latency: { running: true, results: {} } } });
  main.child.emit('error', new Error('test worker error'));
  main.child.emit('close');
  main.receive({ id: main.requests[0].id, state: connected });

  assert.deepEqual(await Promise.all([getState, refresh]), [{ error: workerError }, { error: workerError }]);
  const terminal = main.events.filter(({ snapshot }) => snapshot.workerUnavailable);
  assert.equal(terminal.length, 1);
  assert.equal(main.events.at(-1), terminal[0]);
  assert.equal(terminal[0].snapshot.state.latency, undefined);
  assert.equal(terminal[0].snapshot.subscriptionRefresh, undefined);
  assert.deepEqual(await main.request('connect'), { error: workerError });
  assert.equal(main.requests.length, 2);
});

test('an explicit Refresh failure retains its reply when the worker immediately stops', async () => {
  const main = await launch();
  main.ready();
  const refresh = main.request('refreshSubscription', 'north', 'https://provider.invalid/subscription');
  const { id } = main.requests[0];
  main.receive({ id, state: connected, subscriptionRefresh: refreshFailure, error: refreshFailure.error });
  main.child.emit('error', new Error('test worker error'));
  main.child.emit('close');

  const [reply, terminal] = main.events.map(({ snapshot }) => snapshot);
  assert.equal(main.events.length, 2);
  assert.deepEqual(await refresh, { snapshot: reply, error: refreshFailure.error });
  assert.deepEqual(reply.subscriptionRefresh, refreshFailure);
  assert.equal(terminal.workerUnavailable, true);
  assert.equal(terminal.subscriptionRefresh, undefined);
});

test('quitting ends worker input and kills the worker if the 15 second timer expires', async () => {
  let scheduled;
  const cleared = [];
  const main = await launch(undefined, {
    setTimeout(callback, delay) {
      scheduled = { callback, delay };
      return scheduled;
    },
    clearTimeout(timer) { cleared.push(timer); },
  });
  let prevents = 0;
  const quitEvent = { preventDefault() { prevents++; } };
  main.electron.app.emit('before-quit', quitEvent);
  main.electron.app.emit('before-quit', quitEvent);
  assert.equal(prevents, 1);
  assert.equal(main.child.stdin.writableEnded, true);
  assert.equal(scheduled.delay, 15_000);
  assert.deepEqual(main.lifecycle, []);

  scheduled.callback();
  await nextTurn();
  assert.deepEqual(main.lifecycle, ['kill', 'quit']);
  assert.deepEqual(cleared, [scheduled]);
});

test('IPC rejects unauthorized senders and frames, unknown commands and invalid arguments without writing requests', async () => {
  const main = await launch();
  const request = main.handlers['vpn:request'];
  const foreign = { mainFrame: main.contents.mainFrame };
  assert.deepEqual(await request({ sender: foreign, senderFrame: foreign.mainFrame }, 'getState'), {
    error: 'Unknown VPN command.',
  });
  assert.deepEqual(await request({
    sender: main.contents, senderFrame: { url: main.contents.mainFrame.url },
  }, 'getState'), { error: 'Unknown VPN command.' });
  const mainURL = main.contents.mainFrame.url;
  main.contents.mainFrame.url = 'tunnel://app/unexpected.html';
  assert.deepEqual(await main.request('getState'), { error: 'Unknown VPN command.' });
  main.contents.mainFrame.url = mainURL;
  assert.deepEqual(await main.request('getSubscriptionURL', 'north'), { error: 'Unknown VPN command.' });

  for (const [method, ...args] of [
    ['connect', 'unexpected'],
    ['selectServer', 1],
    ['importSubscription', 'a'.repeat(8193)],
  ]) {
    assert.deepEqual(await main.request(method, ...args), {
      error: 'Check the subscription URL or choose a server from the list.',
    });
  }
  for (const [method, ...args] of [
    ['refreshSubscription', 'north', 'a'.repeat(8193)],
    ['removeSubscription', 'north', 'true'],
    ['openSubscriptionLink', 'north', 'other'],
    ['disconnect', undefined, false],
  ]) {
    assert.deepEqual(await main.request(method, ...args), { error: 'Check the subscription action and try again.' });
  }
  assert.deepEqual(main.requests, []);
});

test('external links are validated and copied URLs stay inside main', async () => {
  const main = await launch();
  function answer(method, args, response) {
    const pending = main.request(method, ...args);
    main.receive({ id: main.requests.at(-1).id, ...response });
    return pending;
  }

  for (const subscriptionURL of ['file:///C:/test', 'https://user:pass@provider.invalid/', 'not a URL']) {
    assert.deepEqual(await answer('openSubscriptionLink', ['north', 'support'], { subscriptionURL }), {
      error: 'The subscription link is unavailable.',
    });
  }
  assert.deepEqual(main.opened, []);
  assert.deepEqual(await answer('openSubscriptionLink', ['north', 'website'], {
    subscriptionURL: 'https://PROVIDER.invalid:443/help',
  }), {});
  assert.deepEqual(main.opened, ['https://provider.invalid/help']);
  const { method, value, linkKind } = main.requests.at(-1);
  assert.deepEqual({ method, value, linkKind }, { method: 'getSubscriptionLink', value: 'north', linkKind: 'website' });

  assert.deepEqual(await answer('copySubscriptionURL', ['north'], { subscriptionURL: '' }), {
    error: 'The subscription URL is unavailable.',
  });
  assert.deepEqual(main.copied, []);
  const subscriptionURL = 'https://provider.invalid/subscription?token=synthetic';
  assert.deepEqual(await answer('copySubscriptionURL', ['north'], { subscriptionURL }), {});
  assert.deepEqual(main.copied, [subscriptionURL]);
  assert.equal(main.requests.at(-1).method, 'getSubscriptionURL');
});
