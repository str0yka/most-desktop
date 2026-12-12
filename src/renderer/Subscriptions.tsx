import { Menu } from './menu/Menu';
import { DeleteDialog, type Removal } from './DeleteDialog';
import { ImportForm } from './form/ImportForm';
import { Links } from './Links';
import { Metadata } from './details/Metadata';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { Subscription } from '../shared/vpn';
import { canManage, type Store, type View } from './store';
import { ServerList } from './servers/ServerList';

type Props = { store: Store; view: View };

function Ping({ store, view, item }: Props & { item?: Subscription }) {
  const latency = view.state?.latency;
  const busy = latency?.running ? latency.subscriptionId === item?.id : view.pingTask === (item?.id ?? '');
  const empty = item ? !item.servers.length : !view.state?.subscriptions.some(sub => sub.servers.length);
  const title = item ? 'Check ping' : 'Check ping for all servers';
  return (
    <button id={item ? undefined : 'check-all-latency'} type="button" data-pulse=""
      className={item ? 'subscription-control check-latency' : 'subscription-control'}
      disabled={empty || view.workerUnavailable || view.pingTask !== undefined || latency?.running}
      title={title} aria-label={title} aria-busy={busy} onClick={() => void store.ping(item?.id)}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" aria-hidden="true" focusable="false">
        <path d="m12 14 4-4M3.34 19a10 10 0 1 1 17.32 0"/>
      </svg>
    </button>
  );
}

function useAnnouncement(view: View) {
  const run = useRef<string[] | null>(null);
  const [text, setText] = useState('');
  const state = view.state;
  useLayoutEffect(() => {
    const latency = state?.latency;
    if (state && latency?.running) {
      if (!run.current) setText(latency.subscriptionId ? 'Checking server ping.' : 'Checking ping for all servers.');
      run.current = state.subscriptions
        .filter(item => !latency.subscriptionId || item.id === latency.subscriptionId)
        .flatMap(item => item.servers.map(server => server.id));
    } else if (run.current) {
      const finished = run.current.length && run.current.every(id => {
        const status = latency?.results[id]?.status;
        return status === 'success' || status === 'unavailable';
      });
      setText(finished ? 'Server ping check complete.' : 'Server ping check stopped.');
      run.current = null;
    }
  }, [state]);
  return text;
}

function Card({ item, store, view, openForm, confirm }: Props & {
  item: Subscription;
  confirm: (target: Removal) => void;
  openForm: (id: string, button: HTMLButtonElement) => void;
}) {
  async function refresh(button: HTMLButtonElement) {
    if (item.needsURL) {
      store.clearCardError(item.id);
      openForm(item.id, button);
      return;
    }
    await store.refresh(item.id);
    if (document.activeElement === document.body && button.isConnected) button.focus({ preventScroll: true });
  }

  const heading = useRef<HTMLHeadingElement>(null);
  const root = useRef<HTMLElement>(null);
  const title = useId();
  const error = view.cardErrors[item.id];
  const disabled = !canManage(view) || !!view.subscriptionTask;
  useLayoutEffect(() => {
    const element = root.current!;
    return () => {
      if (element.contains(document.activeElement)) {
        document.querySelector<HTMLElement>('#subscription-trigger')?.focus({ preventScroll: true });
      }
    };
  }, []);
  return (
    <article ref={root} data-subscription-id={item.id} className="subscription-card" aria-labelledby={title}>
      <header className="subscription-card-heading">
        <h2 ref={heading} id={title} className="subscription-name" tabIndex={-1} title={item.name}>{item.name}</h2>
        <div className="subscription-actions">
          <Ping store={store} view={view} item={item} />
          <button type="button" className="subscription-control refresh-subscription"
            disabled={disabled || !!view.state?.refreshingSubscriptionId}
            aria-busy={view.state?.refreshingSubscriptionId === item.id}
            onClick={event => void refresh(event.currentTarget)}
            aria-label="Refresh subscription" title="Refresh subscription">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
              <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/>
              <path d="M21 3v5h-5"/>
              <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/>
              <path d="M8 16H3v5"/>
            </svg>
          </button>
          <Menu item={item} store={store} disabled={disabled} confirm={button => {
            const active = view.state?.status === 'connected' &&
              item.servers.some(server => server.id === view.state?.selectedId);
            confirm({ id: item.id, name: item.name, active, button });
          }} />
        </div>
      </header>
      <Metadata item={item} />
      <Links item={item} store={store} unavailable={view.workerUnavailable} />
      <p className="app-error subscription-error" role="alert" hidden={!error}>{error}</p>
      <ServerList item={item} view={view} store={store} heading={heading} />
    </article>
  );
}

export function Subscriptions({ store, view }: Props) {
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const label = target === null ? 'Add subscription' : 'Close subscription form';

  function openForm(id: string, button: HTMLButtonElement) {
    opener.current = button;
    setTarget(id);
  }

  function dismiss() {
    setTarget(null);
    const button = opener.current?.isConnected ? opener.current : trigger.current;
    button?.focus();
  }

  const items = view.state?.subscriptions ?? [];
  const empty = view.workerUnavailable || (!view.state && view.connectionError) ? 'Subscriptions unavailable.'
    : !view.state ? 'Loading subscriptions…' : !items.length ? 'No subscriptions yet.' : '';
  const error = view.selectionError || view.pingError;
  const announcement = useAnnouncement(view);
  return (
    <section className="subscriptions-panel" aria-labelledby="subscriptions-title">
      <header className="subscriptions-heading">
        <h1 id="subscriptions-title" aria-label="Subscriptions">
          <img className="subscriptions-wordmark" src="most-logo.svg" alt="Most" />
        </h1>
        <div className="subscription-actions">
          <Ping store={store} view={view} />
          <button id="subscription-trigger" className="subscription-control" type="button"
            ref={trigger} aria-label={label} title={label} disabled={!canManage(view) || !!view.subscriptionTask}
            aria-controls="inline-import" aria-expanded={target !== null}
            onClick={event => target === null ? openForm('', event.currentTarget) : dismiss()}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="1.7" strokeLinecap="round" aria-hidden="true" focusable="false">
              <path d="M12 5v14M5 12h14"/>
            </svg>
          </button>
        </div>
      </header>
      <div className="subscriptions-scroll" role="region" aria-labelledby="subscriptions-title" tabIndex={0}>
        <ImportForm target={target} store={store} view={view} close={() => setTarget(null)} dismiss={dismiss} />
        <p id="subscription-empty" role="status" hidden={!empty}>{empty}</p>
        <p id="server-error" className="app-error server-error" role="alert" hidden={!error}>{error}</p>
        <span id="latency-announcement" className="next-status-announcement" role="status">{announcement}</span>
        <div id="subscription-list">
          {items.map(item => <Card key={item.id} openForm={openForm} confirm={setRemoval}
            item={item} store={store} view={view} />)}
        </div>
      </div>
      {removal && <DeleteDialog target={removal} store={store} close={() => setRemoval(null)}
        onDeleted={id => {
          setTarget(current => current === id ? null : current);
          if (document.activeElement === document.body || document.activeElement === removal.button) {
            trigger.current?.focus({ preventScroll: true });
          }
        }} />}
      <p className="subscription-notice" data-subscription-notice="" role="status" aria-atomic="true">
        {view.notice && <span key={view.noticeId} className={view.notice.error ? 'subscription-notice-error' : ''}>{view.notice.message}</span>}
      </p>
    </section>
  );
}
