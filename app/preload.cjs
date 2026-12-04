const { contextBridge, ipcRenderer } = require('electron');

async function request(method, value) {
  const response = await ipcRenderer.invoke('vpn:request', method, value);
  if (response.error) throw new Error(response.error);
  return response.snapshot;
}

contextBridge.exposeInMainWorld('vpn', {
  getState: () => request('getState'),
  importSubscription: (url) => request('importSubscription', url),
  selectServer: (id) => request('selectServer', id),
  switchServer: (id) => request('switchServer', id),
  connect: () => request('connect'),
  disconnect: () => request('disconnect'),
  checkLatency: () => request('checkLatency'),
  onState(callback) {
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on('vpn:state', listener);
    return () => ipcRenderer.removeListener('vpn:state', listener);
  },
});
