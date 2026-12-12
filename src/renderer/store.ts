import type { LinkKind, Snapshot, SubscriptionRefresh, VpnClient, VpnEvent } from '../shared/vpn';
import { merge, type Model } from './state/merge';

interface Notice {
  readonly message: string;
  readonly error: boolean;
}

interface View extends Model {
  readonly connectionTask?: 'connection' | 'select';
  readonly subscriptionTask?: 'import' | 'refresh' | 'remove';
  readonly pingTask?: string;
  readonly connectionError: string;
  readonly selectionError: string;
  readonly pingError: string;
  readonly cardErrors: Readonly<Record<string, string>>;
  readonly notice?: Notice;
  readonly noticeId: number;
}

function message(error: unknown, fallback: string) {
  return error instanceof Error && error.message
    ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    : fallback;
}

export function canManage(view: View) {
  const status = view.state?.status;
  return !view.workerUnavailable && (status === 'connected' || status === 'disconnected' || status === 'error');
}

export function canPower(view: View) {
  const state = view.state;
  return !view.workerUnavailable && !view.connectionTask &&
    (state?.status === 'connecting' || state?.status === 'connected' || (canManage(view) && !!state?.selectedId));
}

export function createStore(client: VpnClient) {
  let view: View = {
    revision: -1, workerUnavailable: false, noticeId: 0,
    connectionError: '', selectionError: '', pingError: '', cardErrors: {},
  };
  const listeners = new Set<() => void>();
  const notices: Notice[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  function patch(changes: Partial<View>) {
    if (disposed) return;
    view = { ...view, ...changes };
    listeners.forEach(listener => listener());
  }

  function showNext() {
    const notice = notices.shift();
    patch({ notice, noticeId: view.noticeId + 1 });
    timer = notice ? setTimeout(showNext, 2500) : undefined;
  }

  function notify(message: string, error = false) {
    if (disposed) return;
    notices.push({ message, error });
    if (!timer) showNext();
  }

  function find(id: string) {
    return view.state?.subscriptions.find(item => item.id === id);
  }

  function refreshFailure({ subscriptionId, name, error }: SubscriptionRefresh) {
    const label = name || find(subscriptionId)?.name || 'subscription';
    notify(`Could not refresh “${label}”.${error ? ' ' + error : ''}`, true);
  }

  function accept(event: VpnEvent, fromListener = false) {
    if (disposed) return;
    if (fromListener && 'state' in event && event.subscriptionRefresh?.error) {
      refreshFailure(event.subscriptionRefresh);
    }
    const next = merge(view, event);
    if (next === view) return;
    if ('latencyUpdate' in event) {
      patch(next);
      return;
    }
    const cardErrors = Object.fromEntries(Object.entries(view.cardErrors)
      .filter(([id]) => event.state.subscriptions.some(item => item.id === id)));
    const clear = fromListener && !event.reply && !view.connectionTask;
    patch({ ...next, cardErrors, connectionError: clear ? '' : view.connectionError });
  }

  function cardError(id: string, error = '') {
    if (find(id)) patch({ cardErrors: { ...view.cardErrors, [id]: error } });
  }

  async function connection(kind: 'connection' | 'select', action: () => Promise<Snapshot>, fallback: string) {
    const key = kind === 'connection' ? 'connectionError' : 'selectionError';
    patch({ connectionTask: kind, [key]: '' });
    try {
      accept(await action());
    } catch (error) {
      patch({ [key]: message(error, fallback) });
    } finally {
      patch({ connectionTask: undefined });
    }
  }

  async function subscription(kind: NonNullable<View['subscriptionTask']>, action: () => Promise<Snapshot>) {
    if (!canManage(view) || view.subscriptionTask) return false;
    patch({ subscriptionTask: kind });
    try {
      const result = await action();
      accept(result);
      return !result.subscriptionRefresh?.error;
    } finally {
      patch({ subscriptionTask: undefined });
    }
  }

  const unsubscribe = client.onState(event => accept(event, true));
  void client.getState().then(snapshot => accept(snapshot), error => {
    if (!view.state) patch({ connectionError: message(error, 'Could not check the VPN status.') });
  });

  return {
    getSnapshot: () => view,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      clearTimeout(timer);
      notices.length = 0;
      listeners.clear();
    },
    async power() {
      if (!canPower(view)) return;
      const disconnect = view.state?.status === 'connected' || view.state?.status === 'connecting';
      return disconnect
        ? connection('connection', () => client.disconnect(), 'Could not disconnect the VPN.')
        : connection('connection', () => client.connect(), 'Could not connect the VPN.');
    },
    async select(id: string) {
      if (view.connectionTask || !canManage(view) || view.state?.selectedId === id) return;
      const connected = view.state?.status === 'connected';
      return connection('select', () => connected ? client.switchServer(id) : client.selectServer(id),
        'Could not select the server.');
    },
    async ping(id?: string) {
      if (view.workerUnavailable || view.pingTask !== undefined || view.state?.latency?.running) return;
      if (id) cardError(id);
      patch({ pingTask: id ?? '', pingError: '' });
      try {
        accept(await (id ? client.checkLatency(id) : client.checkAllLatency()));
      } catch (error) {
        const text = message(error, 'Could not check server ping.');
        if (id) cardError(id, text);
        else patch({ pingError: text });
      } finally {
        patch({ pingTask: undefined });
      }
    },
    async add(url: string) {
      return subscription('import', () => client.importSubscription(url));
    },
    clearCardError: cardError,
    async refresh(id: string, url?: string) {
      const item = find(id);
      if (!item || view.state?.refreshingSubscriptionId) return false;
      cardError(id);
      try {
        return await subscription('refresh', () => client.refreshSubscription(id, url));
      } catch (error) {
        refreshFailure({ subscriptionId: id, name: item.name, error: message(error, '') });
        return false;
      }
    },
    async remove(id: string, consent: boolean) {
      if (!find(id)) return false;
      cardError(id);
      try {
        return await subscription('remove', () => client.removeSubscription(id, consent));
      } catch (error) {
        cardError(id, message(error, 'Could not delete the subscription.'));
        return false;
      }
    },
    async copy(id: string) {
      const item = find(id);
      if (!item || item.needsURL || view.workerUnavailable) return;
      try {
        await client.copySubscriptionURL(id);
        notify('Subscription URL copied.');
      } catch (error) {
        notify(message(error, 'Could not copy the subscription URL.'), true);
      }
    },
    async openLink(id: string, kind: LinkKind) {
      if (view.workerUnavailable || !find(id)) return;
      cardError(id);
      try {
        await client.openSubscriptionLink(id, kind);
      } catch (error) {
        cardError(id, message(error, 'Could not open the subscription link.'));
      }
    },
  };
}

export type Store = ReturnType<typeof createStore>;
export type { View };
