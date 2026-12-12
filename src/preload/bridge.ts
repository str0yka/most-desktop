import type { VpnClient, VpnCommand, VpnEvent, VpnResponse } from '../shared/vpn';

type Listener = (event: unknown, data: VpnEvent) => void;

interface Bridge {
  invoke(channel: string, method: VpnCommand, value?: string, detail?: boolean | string): Promise<VpnResponse>;
  send(channel: string): void;
  on(channel: string, listener: Listener): void;
  removeListener(channel: string, listener: Listener): void;
}

export function createClient(ipc: Bridge): VpnClient {
  async function request(method: VpnCommand, value?: string, detail?: boolean | string) {
    const response = await ipc.invoke('vpn:request', method, value, detail);
    if (response.error && !response.snapshot?.subscriptionRefresh?.error) throw new Error(response.error);
    return response.snapshot;
  }

  async function snapshot(method: VpnCommand, value?: string, detail?: boolean | string) {
    const result = await request(method, value, detail);
    if (!result) throw new Error('Missing VPN state.');
    return result;
  }

  return {
    getState: () => snapshot('getState'),
    importSubscription: url => snapshot('importSubscription', url),
    refreshSubscription: (id, url) => snapshot('refreshSubscription', id, url),
    removeSubscription: (id, consent) => snapshot('removeSubscription', id, consent),
    async copySubscriptionURL(id) { await request('copySubscriptionURL', id); },
    async openSubscriptionLink(id, kind) { await request('openSubscriptionLink', id, kind); },
    selectServer: id => snapshot('selectServer', id),
    switchServer: id => snapshot('switchServer', id),
    connect: () => snapshot('connect'),
    disconnect: () => snapshot('disconnect'),
    checkLatency: id => snapshot('checkLatency', id),
    checkAllLatency: () => snapshot('checkAllLatency'),
    onState(callback) {
      const listener: Listener = (_event, data) => callback(data);
      ipc.on('vpn:state', listener);
      ipc.send('vpn:state-ready');
      return () => { ipc.removeListener('vpn:state', listener); };
    },
  };
}
