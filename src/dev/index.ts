import type {
  LatencyResult, LatencySnapshot, LinkKind, Server, Snapshot, Subscription, VpnClient, VpnState, VpnStatus,
} from '../shared/vpn';

const fixtures: readonly { server: Server; latency: LatencyResult }[] = [
  {
    server: { id: 'de', name: '🇩🇪 Germany', protocol: 'vless', transport: 'raw', security: 'tls' },
    latency: { status: 'success', milliseconds: 42 },
  },
  {
    server: { id: 'nl', name: '🇳🇱 Netherlands', protocol: 'vless', transport: 'ws', security: 'tls' },
    latency: { status: 'success', milliseconds: 287 },
  },
  {
    server: { id: 'se', name: '🇸🇪 Sweden', protocol: 'vless', transport: 'grpc', security: 'reality' },
    latency: { status: 'unavailable' },
  },
];

function makeSubscription(
  id: string, name: string, description: string, links: Partial<Record<LinkKind, string>> = {},
): Subscription {
  return {
    id,
    name,
    description,
    hasWebsiteURL: Boolean(links.website),
    hasSupportURL: Boolean(links.support),
    servers: fixtures.map(({ server }) => ({ ...server, id: `${id}:${server.id}` })),
  };
}

const sampleLinks = { website: 'https://most.example/', support: 'https://support.most.example/' };
const sample = makeSubscription('demo', 'Most demo', 'Sample servers for the browser preview.', sampleLinks);
const sources = new Map([[sample.id, 'https://most.example/subscription']]);
const subscribers = new Set<Parameters<VpnClient['onState']>[0]>();
let state: VpnState = { status: 'disconnected', subscriptions: [sample], selectedId: sample.servers[0].id };
let nextSubscriptionId = 0;
let revision = 0;
let connectionTimer: number | undefined;
let latencyTimer: number | undefined;

function snapshot(): Snapshot {
  return { revision, state };
}

function update(changes: Partial<VpnState>): Snapshot {
  state = { ...state, ...changes };
  revision++;
  return snapshot();
}

function notify(snapshot: Snapshot): void {
  for (const callback of subscribers) callback(snapshot);
}

function finishRefresh(subscriptionId: string, name: string, error?: string): Snapshot {
  const result = {
    ...update(error ? {} : { refreshingSubscriptionId: undefined }),
    reply: true,
    subscriptionRefresh: { subscriptionId, name, ...(error ? { error } : {}) },
  };
  notify(result);
  return result;
}

function transition([status, next, ...remaining]: [VpnStatus, ...VpnStatus[]], changes: Partial<VpnState> = {}): Snapshot {
  clearTimeout(connectionTimer);
  if (next) {
    connectionTimer = setTimeout(() => notify(transition([next, ...remaining])), 500);
  }

  const connectedAt = status === 'connected' ? new Date().toISOString() : undefined;
  return update({ ...changes, status, connectedAt });
}

function runLatency(subscriptionId?: string): Snapshot {
  const subscriptionsInScope = () => subscriptionId
    ? state.subscriptions.filter(({ id }) => id === subscriptionId)
    : state.subscriptions;
  const subscriptions = subscriptionsInScope();
  if (!subscriptions.length) throw new Error('There are no servers to check.');
  if (state.latency?.running) {
    if (state.latency.subscriptionId === subscriptionId) return snapshot();
    throw new Error('Wait for the current ping check to finish.');
  }

  const results = { ...state.latency?.results };
  for (const { servers } of subscriptions) {
    for (const server of servers) delete results[server.id];
  }
  const latency: LatencySnapshot = { running: true, subscriptionId, results };
  const resultsForServers = (resultForIndex: (index: number) => LatencyResult) =>
    Object.fromEntries(subscriptionsInScope().flatMap(({ servers }) =>
      servers.map(({ id }, index) => [id, resultForIndex(index)])));
  latencyTimer = setTimeout(() => {
    const checking = resultsForServers(() => ({ status: 'checking' }));
    notify(update({ latency: { ...latency, results: { ...state.latency?.results, ...checking } } }));
    latencyTimer = setTimeout(() => {
      const checked = resultsForServers((index) => fixtures[index].latency);
      notify(update({ latency: { running: false, results: { ...state.latency?.results, ...checked } } }));
    }, 600);
  }, 80);
  return update({ latency });
}

const vpn: VpnClient = {
  async getState() {
    return snapshot();
  },
  async importSubscription(url) {
    if ([...sources.values()].includes(url)) throw new Error('This subscription is already added.');
    const id = `demo-${++nextSubscriptionId}`;
    const subscription = makeSubscription(id, new URL(url).hostname, 'Sample servers for this subscription.');
    sources.set(id, url);
    return update({
      subscriptions: [...state.subscriptions, subscription],
      selectedId: state.selectedId || subscription.servers[0].id,
    });
  },
  async refreshSubscription(id, url) {
    const subscription = state.subscriptions.find((entry) => entry.id === id);
    if (!subscription) return finishRefresh(id, '', 'This subscription is no longer available.');
    if (state.refreshingSubscriptionId) {
      return finishRefresh(id, subscription.name, 'Wait for the current subscription download to finish.');
    }
    notify(update({ refreshingSubscriptionId: id }));
    await new Promise<void>((resolve) => setTimeout(resolve, 600));
    if (url) sources.set(id, url);
    return finishRefresh(id, subscription.name);
  },
  async copySubscriptionURL(id) {
    const url = sources.get(id);
    if (!url) throw new Error('This subscription has no saved URL.');
    await navigator.clipboard.writeText(url);
  },
  async openSubscriptionLink(id, kind) {
    const url = id === sample.id && sampleLinks[kind];
    if (typeof url !== 'string') throw new Error('The subscription link is unavailable.');
    window.open(url, '_blank', 'noopener,noreferrer');
  },
  async removeSubscription(id, allowDisconnect) {
    const subscription = state.subscriptions.find((entry) => entry.id === id);
    if (!subscription) throw new Error('This subscription is no longer available.');
    const removesSelection = subscription.servers.some(({ id: serverId }) => serverId === state.selectedId);
    const removesConnection = removesSelection && state.status === 'connected';
    if (removesConnection && !allowDisconnect) throw new Error('Confirm disconnecting the VPN before deleting.');

    if (state.latency?.subscriptionId === id) clearTimeout(latencyTimer);
    const latency = state.latency && {
      ...state.latency,
      running: state.latency.running && state.latency.subscriptionId !== id,
      results: Object.fromEntries(Object.entries(state.latency.results)
        .filter(([serverId]) => !serverId.startsWith(`${id}:`))),
    };
    const subscriptions = state.subscriptions.filter((entry) => entry.id !== id);
    const changes = {
      subscriptions,
      selectedId: removesSelection ? subscriptions[0]?.servers[0]?.id ?? '' : state.selectedId,
      latency,
    };
    sources.delete(id);
    return removesConnection ? transition(['disconnecting', 'disconnected'], changes) : update(changes);
  },
  async selectServer(selectedId) {
    return update({ selectedId });
  },
  async switchServer(selectedId) {
    return transition(['stoppingForSwitch', 'connectingForSwitch', 'connected'], { selectedId });
  },
  async connect() {
    return transition(['connecting', 'connected']);
  },
  async disconnect() {
    return transition(['disconnecting', 'disconnected']);
  },
  async checkLatency(id) {
    return runLatency(id);
  },
  async checkAllLatency() {
    return runLatency();
  },
  onState(callback) {
    subscribers.add(callback);
    return () => {
      subscribers.delete(callback);
    };
  },
};

window.vpn = vpn;
