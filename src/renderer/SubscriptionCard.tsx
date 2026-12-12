import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { Subscription } from '../shared/vpn';
import type { Store, View } from './store';
import type { ImportTarget } from './ImportForm';
import type { DeleteTarget } from './DeleteDialog';
import { Menu } from './Menu';
import { Links, Metadata } from './Metadata';
import { ServerRow } from './ServerRow';
import { PingIcon, RefreshIcon } from './icons';

export function PingButton({ view, store, id = '', empty, report }: {
  view: View; store: Store; id?: string; empty: boolean; report?(message: string): void;
}) {
  const { latency } = view.state;
  const disabled = view.unavailable || view.ping !== null || latency?.running || empty;
  const busy = latency?.running ? (latency.subscriptionId || '') === id : view.ping === id;
  const label = id ? 'Check ping' : 'Check ping for all servers';
  return (
    <button id={id ? undefined : 'check-all-latency'} type="button" data-pulse=""
      className={id ? 'subscription-control check-latency' : 'subscription-control'}
      disabled={disabled} aria-label={label} title={label} aria-busy={busy}
      onClick={() => store.ping(id, report)}>
      <PingIcon />
    </button>
  );
}

interface Props {
  view: View;
  store: Store;
  item: Subscription;
  canManage: boolean;
  trigger: RefObject<HTMLButtonElement | null>;
  headings: Map<string, HTMLHeadingElement>;
  openImport(target: ImportTarget): void;
  confirm(target: DeleteTarget): void;
}

export function SubscriptionCard({ view, store, item, canManage, trigger, headings, openImport, confirm }: Props) {
  const [message, report] = useState('');
  const article = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const title = useId();
  const { id, name, servers, needsURL } = item;
  const { state, subscription, connection, unavailable } = view;
  const { latency, refreshingSubscriptionId, selectedId } = state;
  const checking = Boolean(latency?.running && (!latency.subscriptionId || latency.subscriptionId === id));
  const canSelect = canManage && (!connection || connection === 'select');
  const disabled = !canManage || Boolean(subscription);

  useLayoutEffect(() => {
    const card = article.current!;
    headings.set(id, heading.current!);
    return () => {
      headings.delete(id);
      if (card.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true });
    };
  }, [headings, id, trigger]);

  async function refresh(button: HTMLButtonElement) {
    report('');
    if (needsURL) return openImport({ id, trigger: button });
    await store.refresh(id);
    if (document.activeElement === document.body) button.focus({ preventScroll: true });
  }

  return (
    <article ref={article} className="subscription-card" aria-labelledby={title}>
      <header className="subscription-card-heading">
        <h2 className="subscription-name" id={title} ref={heading} title={name} tabIndex={-1}>{name}</h2>
        <div className="subscription-actions">
          <PingButton view={view} store={store} id={id} empty={!servers.length} report={report} />
          <button className="subscription-control refresh-subscription" type="button"
            aria-label="Refresh subscription" title="Refresh subscription" aria-busy={refreshingSubscriptionId === id}
            disabled={disabled || Boolean(refreshingSubscriptionId)} onClick={event => refresh(event.currentTarget)}>
            <RefreshIcon />
          </button>
          <Menu disabled={disabled} needsURL={needsURL} copy={() => store.copy(id)} remove={button => {
            const active = state.status === 'connected' && servers.some(server => server.id === selectedId);
            confirm({ id, name, active, button, report });
          }} />
        </div>
      </header>
      <Metadata item={item} />
      <Links item={item} unavailable={unavailable} open={kind => store.open(id, kind, report)} />
      <p className="app-error subscription-error" role="alert" hidden={!message}>{message}</p>
      <ul className="next-server-list" role="list">
        {servers.map((server, index) => (
          <ServerRow key={server.id} server={server} index={index} selected={selectedId === server.id}
            disabled={!canSelect} heading={heading} select={store.connect}
            result={latency?.results[server.id]} checking={checking} />
        ))}
      </ul>
    </article>
  );
}
