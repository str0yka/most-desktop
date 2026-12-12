import type { RefreshResult, Snapshot, VpnClient, VpnEvent, VpnState } from '../shared/vpn';

type Notice = { id: number; message: string; error: boolean };
type SubscriptionTask = 'import' | 'refresh' | 'remove';
export interface View {
  state: VpnState;
  revision: number;
  unavailable: boolean;
  connection: 'connection' | 'select' | null;
  subscription: SubscriptionTask | null;
  ping: string | null;
  announcement: string;
  connectionError: string;
  selectionError: string;
  latencyError: string;
  notice?: Notice;
}

export function errorMessage(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : '';
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') || fallback;
}

function targets(state: VpnState) {
  const scope = state.latency?.subscriptionId;
  return state.subscriptions.filter(item => !scope || scope === item.id)
    .flatMap(item => item.servers.map(server => server.id));
}

function announce(previous: View, state: VpnState) {
  if (state.latency?.running) {
    return state.latency.subscriptionId ? 'Checking server ping.' : 'Checking ping for all servers.';
  }
  if (!previous.state.latency?.running) return previous.announcement;
  const ids = targets(previous.state);
  const finished = ids.length && ids.every(id => {
    const status = state.latency?.results[id]?.status;
    return status === 'success' || status === 'unavailable';
  });
  return finished ? 'Server ping check complete.' : 'Server ping check stopped.';
}

// One bridge subscription per page. React may independently attach and detach listeners.
export function createStore(client: VpnClient) {
  const listeners = new Set<() => void>();
  const notices: Notice[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let serial = 0;
  let disposed = false;
  let view: View = {
    state: { status: 'disconnected', subscriptions: [], selectedId: '' },
    revision: -1, unavailable: false, connection: null, subscription: null, ping: null,
    announcement: '', connectionError: '', selectionError: '', latencyError: '',
  };

  function update(patch: Partial<View>) {
    if (disposed) return;
    view = { ...view, ...patch };
    for (const listener of listeners) listener();
  }

  function showNext() {
    const notice = notices.shift();
    update({ notice });
    if (notice && !disposed) timer = setTimeout(showNext, 2500);
  }

  function notify(message: string, error = false) {
    if (disposed) return;
    notices.push({ id: ++serial, message, error });
    if (!view.notice) showNext();
  }

  function refreshFailure({ subscriptionId, name, error }: RefreshResult) {
    const label = name || find(subscriptionId)?.name || 'subscription';
    notify(`Could not refresh “${label}”.${error ? ' ' + error : ''}`, true);
  }

  function find(id: string) {
    return view.state.subscriptions.find(item => item.id === id);
  }

  function accept(event: VpnEvent, fromBridge = false) {
    // The response can arrive before its matching event. Only the event owns the notice.
    if (fromBridge && 'subscriptionRefresh' in event && event.subscriptionRefresh?.error) {
      refreshFailure(event.subscriptionRefresh);
    }
    const { revision } = event;
    if (revision <= view.revision || view.unavailable) return;
    if ('latencyUpdate' in event) {
      const { state } = view;
      const { latency } = state;
      const { serverId, result } = event.latencyUpdate;
      if (!latency?.running || !state.subscriptions.some(item =>
        (!latency.subscriptionId || item.id === latency.subscriptionId)
        && item.servers.some(server => server.id === serverId))) return;
      const results = { ...latency.results, [serverId]: result };
      update({ revision, state: { ...state, latency: { ...latency, results } } });
      return;
    }
    const { state, workerUnavailable } = event;
    update({
      revision, state, unavailable: Boolean(workerUnavailable), announcement: announce(view, state),
      connectionError: workerUnavailable || (fromBridge && !event.reply && !view.connection)
        ? '' : view.connectionError,
    });
  }

  async function connect(id?: string) {
    const { status, selectedId } = view.state;
    const editing = status === 'disconnected' || status === 'error';
    const selecting = id !== undefined;
    const disconnect = status === 'connecting' || status === 'connected';
    if (view.connection || view.unavailable || view.revision < 0) return;
    if (selecting ? id === selectedId || !(editing || status === 'connected')
      : !disconnect && !(editing && selectedId)) return;
    update(selecting ? { connection: 'select', selectionError: '' }
      : { connection: 'connection', connectionError: '' });
    try {
      const request = selecting
        ? status === 'connected' ? client.switchServer(id) : client.selectServer(id)
        : disconnect ? client.disconnect() : client.connect();
      accept(await request);
    } catch (error) {
      if (selecting) update({ selectionError: errorMessage(error, 'Could not select the server.') });
      else if (!view.unavailable) update({ connectionError: errorMessage(error,
        disconnect ? 'Could not disconnect the VPN.' : 'Could not connect the VPN.') });
    } finally {
      update({ connection: null });
    }
  }

  async function ping(id = '', report?: (message: string) => void) {
    if (view.unavailable || view.ping !== null || view.state.latency?.running) return;
    update({ ping: id, latencyError: '' });
    report?.('');
    try {
      accept(await (id ? client.checkLatency(id) : client.checkAllLatency()));
    } catch (error) {
      const message = errorMessage(error, 'Could not check server ping.');
      if (report) report(message);
      else update({ latencyError: message });
    } finally {
      update({ ping: null });
    }
  }

  async function manage(kind: SubscriptionTask, action: () => Promise<Snapshot>,
    onError: (error: unknown) => void) {
    if (view.subscription || view.unavailable) return false;
    update({ subscription: kind });
    try {
      const snapshot = await action();
      accept(snapshot);
      return !snapshot.subscriptionRefresh?.error;
    } catch (error) {
      onError(error);
      return false;
    } finally {
      update({ subscription: null });
    }
  }

  async function initialize() {
    try {
      accept(await client.getState());
    } catch (error) {
      if (view.revision < 0) update({ connectionError: errorMessage(error, 'Could not check the VPN status.') });
    }
  }

  const unsubscribe = client?.onState(event => accept(event, true));
  if (client) void initialize();
  else update({ connectionError: 'Open Most through the desktop app.' });

  return {
    getSnapshot: () => view,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose() {
      disposed = true;
      unsubscribe?.();
      listeners.clear();
      clearTimeout(timer);
    },
    connect, ping,
    add(url: string, report: (message: string) => void) {
      return manage('import', () => client.importSubscription(url),
        error => report(errorMessage(error, 'Could not load the subscription.')));
    },
    refresh(id: string, url?: string) {
      const name = find(id)?.name;
      return manage('refresh', () => client.refreshSubscription(id, url),
        error => refreshFailure({ subscriptionId: id, name, error: errorMessage(error, '') }));
    },
    remove(id: string, active: boolean, report: (message: string) => void) {
      return manage('remove', () => client.removeSubscription(id, active),
        error => report(errorMessage(error, 'Could not delete the subscription.')));
    },
    async copy(id: string) {
      if (view.unavailable || find(id)?.needsURL) return;
      try {
        await client.copySubscriptionURL(id);
        notify('Subscription URL copied.');
      } catch (error) {
        notify(errorMessage(error, 'Could not copy the subscription URL.'));
      }
    },
    async open(id: string, kind: 'website' | 'support', report: (message: string) => void) {
      if (view.unavailable || !find(id)) return;
      report('');
      try {
        await client.openSubscriptionLink(id, kind);
      } catch (error) {
        report(errorMessage(error, 'Could not open the subscription link.'));
      }
    },
  };
}

export type Store = ReturnType<typeof createStore>;
