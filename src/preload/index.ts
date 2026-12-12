import { contextBridge, ipcRenderer } from 'electron';
import type { CommandReply, Snapshot, VpnClient, VpnEvent } from '../shared/vpn';

type Command = Exclude<keyof VpnClient, 'onState'>;

async function request(method: Command, value?: string, detail?: string | boolean) {
  const response: CommandReply = await ipcRenderer.invoke('vpn:request', method, value, detail);
  if (response.error && !response.snapshot?.subscriptionRefresh?.error) throw new Error(response.error);
  return response.snapshot;
}

async function snapshot(method: Command, value?: string, detail?: string | boolean): Promise<Snapshot> {
  const result = await request(method, value, detail);
  if (!result) throw new Error('The VPN process did not return its state.');
  return result;
}

const vpn: VpnClient = {
  getState: () => snapshot('getState'),
  importSubscription: url => snapshot('importSubscription', url),
  refreshSubscription: (id, url) => snapshot('refreshSubscription', id, url),
  removeSubscription: (id, allowDisconnect) => snapshot('removeSubscription', id, allowDisconnect),
  async copySubscriptionURL(id) { await request('copySubscriptionURL', id); },
  async openSubscriptionLink(id, kind) { await request('openSubscriptionLink', id, kind); },
  selectServer: id => snapshot('selectServer', id),
  switchServer: id => snapshot('switchServer', id),
  connect: () => snapshot('connect'),
  disconnect: () => snapshot('disconnect'),
  checkLatency: id => snapshot('checkLatency', id),
  checkAllLatency: () => snapshot('checkAllLatency'),
  onState(callback) {
    const listener = (_event: unknown, data: VpnEvent) => callback(data);
    ipcRenderer.on('vpn:state', listener);
    ipcRenderer.send('vpn:state-ready');
    return () => { ipcRenderer.removeListener('vpn:state', listener); };
  },
};

contextBridge.exposeInMainWorld('vpn', vpn);
