import { StrictMode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { createStore } from './store';
import { ConnectionPanel, connectionView } from './power/ConnectionPanel';
import { PingButton, SubscriptionCard } from './SubscriptionCard';
import { ImportForm, type ImportTarget } from './ImportForm';
import { DeleteDialog, type DeleteTarget } from './DeleteDialog';
import { AddIcon } from './icons';

const store = createStore(window.vpn);

function App() {
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { state, unavailable, connectionError, subscription, notice } = view;
  const { subscriptions } = state;
  const loaded = view.revision >= 0;
  const { status, appearance } = connectionView(state, loaded, connectionError);
  const canManage = !unavailable && ['connected', 'disconnected', 'error'].includes(status);
  const detail = unavailable || status === 'unavailable' ? 'Subscriptions unavailable.'
    : !loaded ? 'Loading subscriptions…' : !subscriptions.length ? 'No subscriptions yet.' : '';
  const error = view.selectionError || view.latencyError;

  const trigger = useRef<HTMLButtonElement>(null);
  const [headings] = useState(() => new Map<string, HTMLHeadingElement>());
  const [form, setForm] = useState<ImportTarget | null>(null);
  const [deletion, setDeletion] = useState<DeleteTarget | null>(null);
  const [restoreAfterRemoval, setRestoreAfterRemoval] = useState(false);
  const label = form ? 'Close subscription form' : 'Add subscription';

  useLayoutEffect(() => {
    // Removing the active profile first returns "disconnecting". Add is still disabled then.
    if (!restoreAfterRemoval || !canManage || subscription) return;
    if (document.activeElement === document.body) trigger.current?.focus({ preventScroll: true });
    setRestoreAfterRemoval(false);
  }, [restoreAfterRemoval, canManage, subscription]);

  function dismiss(target: ImportTarget) {
    setForm(null);
    (target.trigger.isConnected ? target.trigger : trigger.current)?.focus();
  }

  useEffect(() => {
    if (!form) return;
    function escape(event: KeyboardEvent) {
      if (!form || event.defaultPrevented || event.key !== 'Escape' || trigger.current?.disabled ||
        document.querySelector('dialog[open], .subscription-menu:popover-open')) return;
      event.preventDefault();
      dismiss(form);
    }
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [form]);

  async function closeDialog(target: DeleteTarget, confirmed: boolean) {
    setDeletion(null);
    const { button, id, active, report } = target;
    if (!button.isConnected || button.disabled) return;
    if (!confirmed) return button.focus({ preventScroll: true });
    report('');
    const removed = await store.remove(id, active, report);
    if (removed && form?.id === id) setForm(null);
    if (document.activeElement === document.body || document.activeElement === button) {
      if (removed) setRestoreAfterRemoval(true);
      else button.focus({ preventScroll: true });
    }
  }

  return (
    <main id="app" className="variant-d most-app" data-status={appearance} data-connection-status={status}>
      <ConnectionPanel state={state} loaded={loaded} busy={Boolean(view.connection)} unavailable={unavailable}
        error={connectionError} onPower={() => store.connect()} />
      <section className="subscriptions-panel" aria-labelledby="subscriptions-title">
        <header className="subscriptions-heading">
          <h1 id="subscriptions-title" aria-label="Subscriptions">
            <img className="subscriptions-wordmark" src="theme/most-logo.svg" alt="Most" />
          </h1>
          <div className="subscription-actions">
            <PingButton view={view} store={store} empty={!subscriptions.some(item => item.servers.length)} />
            <button id="subscription-trigger" ref={trigger} className="subscription-control" type="button"
              aria-label={label} title={label} aria-controls="inline-import" aria-expanded={Boolean(form)}
              disabled={!canManage || Boolean(subscription)} onClick={event => {
                if (form) dismiss(form);
                else setForm({ id: '', trigger: event.currentTarget });
              }}>
              <AddIcon />
            </button>
          </div>
        </header>
        <div className="subscriptions-scroll" role="region" aria-labelledby="subscriptions-title" tabIndex={0}>
          <ImportForm view={view} store={store} target={form} canManage={canManage} onSaved={id => {
            setForm(null);
            if (id !== undefined) (headings.get(id) ?? trigger.current)?.focus();
          }} />
          <p id="subscription-empty" role="status" hidden={!detail}>{detail}</p>
          <p id="server-error" className="app-error server-error" role="alert" hidden={!error}>{error}</p>
          <span id="latency-announcement" className="next-status-announcement" role="status">{view.announcement}</span>
          <div id="subscription-list">
            {subscriptions.map(item => (
              <SubscriptionCard key={item.id} item={item} view={view} store={store} canManage={canManage}
                trigger={trigger} headings={headings} openImport={setForm} confirm={setDeletion} />
            ))}
          </div>
        </div>
        <p className="subscription-notice" data-subscription-notice="" role="status" aria-atomic="true">
          {notice && <span key={notice.id} className={notice.error ? 'subscription-notice-error' : ''}>
            {notice.message}
          </span>}
        </p>
      </section>
      <DeleteDialog target={deletion} close={closeDialog} />
      <footer className="next-footer" hidden>
        <a className="next-author-link" href="https://github.com/stroykov" target="_blank" rel="noopener noreferrer">
          <img className="next-author-mark" src="theme/author-logo.svg" alt="" />
          <span>by stroykov</span>
        </a>
        <small className="next-copyright">© 2026</small>
      </footer>
    </main>
  );
}

const root = createRoot(document.querySelector('.app-frame')!);
root.render(<StrictMode><App /></StrictMode>);
window.addEventListener('pagehide', () => {
  store.dispose();
  root.unmount();
}, { once: true });
