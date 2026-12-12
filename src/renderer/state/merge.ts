import type { VpnEvent, VpnState } from '../../shared/vpn';

export interface Model {
  readonly revision: number;
  readonly state?: VpnState;
  readonly workerUnavailable: boolean;
}

export function merge(current: Model, event: VpnEvent): Model {
  if (current.workerUnavailable || event.revision <= current.revision) return current;

  if ('state' in event) {
    return {
      revision: event.revision,
      state: event.state,
      workerUnavailable: Boolean(event.workerUnavailable),
    };
  }

  const { state } = current;
  const latency = state?.latency;
  if (!state || !latency?.running) return current;

  const { serverId, result } = event.latencyUpdate;
  const inScope = state.subscriptions.some(({ id, servers }) =>
    (!latency.subscriptionId || latency.subscriptionId === id) &&
    servers.some((server) => server.id === serverId));
  if (!inScope) return current;

  return {
    ...current,
    revision: event.revision,
    state: {
      ...state,
      latency: {
        ...latency,
        results: { ...latency.results, [serverId]: result },
      },
    },
  };
}
