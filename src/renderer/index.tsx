import { Subscriptions } from './Subscriptions';
import { StrictMode, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { Connection, connectionView } from './Connection';
import { createStore } from './store';

const store = createStore(window.vpn);

function App() {
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { status, appearance } = connectionView(view);
  return (
    <main id="app" className="variant-d most-app" data-status={appearance} data-connection-status={status}>
      <Connection store={store} view={view} />
      <Subscriptions store={store} view={view} />
    </main>
  );
}

const root = createRoot(document.querySelector('.app-frame')!);
root.render(<StrictMode><App /></StrictMode>);
window.addEventListener('pagehide', () => {
  root.unmount();
  store.dispose();
}, { once: true });
