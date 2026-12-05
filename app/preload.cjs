const { contextBridge, ipcRenderer } = require('electron');

async function request(method, value, detail) {
  const response = await ipcRenderer.invoke('vpn:request', method, value, detail);
  if (response.error && !response.snapshot?.subscriptionRefresh?.error) throw new Error(response.error);
  return response.snapshot;
}

contextBridge.exposeInMainWorld('vpn', {
  getState: () => request('getState'),
  importSubscription: (url) => request('importSubscription', url),
  refreshSubscription: (id, url) => request('refreshSubscription', id, url),
  removeSubscription: (id, allowDisconnect) => request('removeSubscription', id, allowDisconnect),
  copySubscriptionURL: (id) => request('copySubscriptionURL', id),
  openSubscriptionLink: (id, kind) => request('openSubscriptionLink', id, kind),
  selectServer: (id) => request('selectServer', id),
  switchServer: (id) => request('switchServer', id),
  connect: () => request('connect'),
  disconnect: () => request('disconnect'),
  checkLatency: (id) => request('checkLatency', id),
  checkAllLatency: () => request('checkAllLatency'),
  onState(callback) {
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on('vpn:state', listener);
    ipcRenderer.send('vpn:state-ready');
    return () => ipcRenderer.removeListener('vpn:state', listener);
  },
});
