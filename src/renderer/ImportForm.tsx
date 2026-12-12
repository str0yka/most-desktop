import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { Store, View } from './store';

function subscriptionLinkError(address: string) {
  if (/^happ:\/\/crypto/i.test(address)) {
    return "Use the provider's original HTTPS subscription URL for encrypted Happ subscriptions.";
  }
  const url = URL.parse(address);
  if (/^https:\/\//i.test(address) && url?.hostname && !url.username && !url.password) return '';
  return 'Enter a provider URL that starts with https:// and has no username or password.';
}

export interface ImportTarget {
  id: string;
  trigger: HTMLButtonElement;
}

interface Props {
  store: Store;
  view: View;
  target: ImportTarget | null;
  canManage: boolean;
  onSaved(focusId?: string): void;
}

export function ImportForm({ store, view, target, canManage, onSaved }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const open = target !== null;
  const loading = open && view.subscription === 'import';
  const busy = Boolean(view.subscription || (target?.id && view.state.refreshingSubscriptionId));
  const action = target?.id ? 'Refresh subscription' : 'Add subscription';
  const disabled = !canManage || !open || busy || !value.trim();

  useLayoutEffect(() => {
    setError('');
    setValue('');
    if (target) input.current?.focus();
  }, [target]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!target || disabled) return;
    const url = value.trim();
    const validation = subscriptionLinkError(url);
    setError(validation);
    if (validation) {
      input.current?.focus();
      return;
    }
    const form = event.currentTarget;
    const { id } = target;
    const existing = new Set(view.state.subscriptions.map(item => item.id));
    const saved = id ? await store.refresh(id, url) : await store.add(url, setError);
    const restore = document.activeElement === document.body || form.contains(document.activeElement);
    if (saved) {
      const added = store.getSnapshot().state.subscriptions.find(item => !existing.has(item.id));
      onSaved(restore ? id || added?.id || '' : undefined);
    } else if (restore) input.current?.focus();
  }

  return (
    <section id="inline-import" className="next-import-panel" aria-labelledby="import-title"
      data-open={open} inert={!open} onTransitionEnd={event => {
        if (event.target === event.currentTarget && open && document.activeElement === input.current) {
          input.current?.scrollIntoView({ block: 'nearest' });
        }
      }}>
      <div className="next-import-clip">
        <form id="import-form" noValidate onSubmit={submit} aria-busy={loading}>
          <h2 id="import-title">{action}</h2>
          <label htmlFor="subscription">VPN provider URL</label>
          <input ref={input} id="subscription" type="password" inputMode="url" autoComplete="off"
            autoCapitalize="none" spellCheck={false} placeholder="https://" aria-describedby="subscription-error"
            required disabled={!open} readOnly={busy} aria-invalid={Boolean(error)}
            value={value} onChange={event => { setError(''); setValue(event.target.value); }} />
          <p id="subscription-error" className="import-error" role="alert" hidden={!error}>{error}</p>
          <button id="import-button" type="submit" className="import-submit" disabled={disabled}>
            {loading ? 'Loading subscription…' : action}
          </button>
        </form>
      </div>
    </section>
  );
}
