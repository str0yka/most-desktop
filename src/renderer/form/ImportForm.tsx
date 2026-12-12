import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SubmitEvent } from 'react';
import { flushSync } from 'react-dom';
import { canManage } from '../store';
import type { Store, View } from '../store';

function subscriptionLinkError(address: string) {
  if (/^happ:\/\/crypto/i.test(address)) {
    return "Use the provider's original HTTPS subscription URL for encrypted Happ subscriptions.";
  }
  const url = URL.parse(address);
  if (/^https:\/\//i.test(address) && url?.hostname && !url.username && !url.password) return '';
  return 'Enter a provider URL that starts with https:// and has no username or password.';
}

function importError(error: unknown) {
  const message = error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    : '';
  return message || 'Could not load the subscription.';
}

function focusSavedSubscription(document: Document, id: string, previous: ReadonlySet<string>) {
  const cards = Array.from(document.querySelectorAll<HTMLElement>('.subscription-card[data-subscription-id]'));
  const card = cards.find(element => element.dataset.subscriptionId === id)
    ?? cards.find(element => !previous.has(element.dataset.subscriptionId ?? ''));
  const heading = card?.querySelector<HTMLHeadingElement>('.subscription-name');
  (heading ?? document.querySelector<HTMLButtonElement>('#subscription-trigger'))?.focus();
}

interface ImportFormProps {
  target: string | null;
  store: Store;
  view: View;
  close: () => void;
  dismiss: () => void;
}

export function ImportForm({ target, store, view, close, dismiss }: ImportFormProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const targetRef = useRef(target);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');

  const open = target !== null;
  const manageable = canManage(view);
  const loading = open && view.subscriptionTask === 'import';
  const busy = Boolean(view.subscriptionTask || (target && view.state?.refreshingSubscriptionId));
  const address = value.trim();
  const disabled = !manageable || !open || busy || !address;
  const action = target ? 'Refresh subscription' : 'Add subscription';

  useLayoutEffect(() => {
    targetRef.current = target;
    setValue('');
    setError('');
    if (target !== null) inputRef.current?.focus();
  }, [target]);

  useEffect(() => {
    if (!open || !manageable || view.subscriptionTask) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.key !== 'Escape' ||
        document.querySelector('#delete-confirmation[open], .subscription-menu:popover-open')) return;
      event.preventDefault();
      dismiss();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, manageable, view.subscriptionTask, dismiss]);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (target === null || disabled) return;

    const validationError = subscriptionLinkError(address);
    setError(validationError);
    if (validationError) {
      inputRef.current?.focus();
      return;
    }

    const form = event.currentTarget;
    const previous = new Set(view.state?.subscriptions.map(item => item.id));
    let saved = false;
    try {
      saved = target ? await store.refresh(target, address) : await store.add(address);
    } catch (failure) {
      if (form.isConnected && targetRef.current === target) setError(importError(failure));
    }
    if (!form.isConnected || targetRef.current !== target) return;

    const document = form.ownerDocument;
    const ownsFocus = document.activeElement === document.body || form.contains(document.activeElement);
    if (saved) {
      flushSync(close);
      if (ownsFocus) focusSavedSubscription(document, target, previous);
    } else if (ownsFocus) {
      inputRef.current?.focus();
    }
  }

  return (
    <section id="inline-import" className="next-import-panel" aria-labelledby="import-title"
      data-open={open} inert={!open}
      onTransitionEnd={event => {
        const input = inputRef.current;
        if (open && event.target === event.currentTarget && input && input.ownerDocument.activeElement === input) {
          input.scrollIntoView({ block: 'nearest' });
        }
      }}>
      <div className="next-import-clip">
        <form id="import-form" noValidate onSubmit={submit} aria-busy={loading}>
          <h2 id="import-title">{action}</h2>
          <label htmlFor="subscription">VPN provider URL</label>
          <input ref={inputRef} id="subscription" type="password" inputMode="url" autoComplete="off"
            autoCapitalize="none" spellCheck={false} placeholder="https://" aria-describedby="subscription-error"
            aria-invalid={Boolean(error)} required disabled={!open} readOnly={busy} value={value}
            onChange={event => {
              setValue(event.currentTarget.value);
              setError('');
            }} />
          <p id="subscription-error" className="import-error" role="alert" hidden={!error}>{error}</p>
          <button id="import-button" type="submit" className="import-submit" disabled={disabled}>
            {loading ? 'Loading subscription…' : action}
          </button>
        </form>
      </div>
    </section>
  );
}
