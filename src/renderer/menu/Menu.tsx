import { useId, useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent } from 'react';
import type { Subscription } from '../../shared/vpn';
import type { Store } from '../store';

interface MenuProps {
  item: Subscription;
  store: Store;
  disabled: boolean;
  confirm: (button: HTMLButtonElement) => void;
}

export function Menu({ item, store, disabled, confirm }: MenuProps) {
  const menuId = useId();
  const moreRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  const copyDisabled = Boolean(item.needsURL);

  useLayoutEffect(() => {
    // Let the browser autofocus when the popover opens, rather than React on mount.
    copyRef.current?.setAttribute('autofocus', '');
  }, []);
  useLayoutEffect(() => {
    if (disabled && menuRef.current?.matches(':popover-open')) menuRef.current.hidePopover();
  }, [disabled]);

  function openByArrow(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const menu = menuRef.current;
    if (!menu || disabled) return;
    event.preventDefault();
    if (!menu.matches(':popover-open')) menu.showPopover({ source: event.currentTarget });
    (event.key === 'ArrowDown' ? copyRef.current : removeRef.current)?.focus();
  }

  function moveInMenu(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Tab') {
      event.currentTarget.hidePopover();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const onCopy = event.currentTarget.ownerDocument.activeElement === copyRef.current;
    const next = event.key === 'Home' || (event.key !== 'End' && !onCopy)
      ? copyRef.current : removeRef.current;
    next?.focus();
  }

  return (
    <>
      <button ref={moreRef} type="button" className="subscription-control subscription-more" disabled={disabled}
        aria-label="Subscription options" title="Subscription options" aria-haspopup="menu" popoverTarget={menuId}
        onKeyDown={openByArrow}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
          <circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" />
        </svg>
      </button>
      <div ref={menuRef} id={menuId} className="subscription-menu" role="menu" aria-label="Subscription options"
        popover="auto" onKeyDown={moveInMenu}>
        <button ref={copyRef} className="copy-subscription" type="button" role="menuitem" tabIndex={-1}
          aria-disabled={copyDisabled} title={copyDisabled ? 'Refresh with the original subscription link to enable copying.' : ''}
          onClick={() => {
            if (copyDisabled || disabled) return;
            menuRef.current?.hidePopover();
            moreRef.current?.focus({ preventScroll: true });
            void store.copy(item.id);
          }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
            <rect width="14" height="14" x="8" y="8" rx="2" />
            <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
          </svg>
          Copy URL
        </button>
        <button ref={removeRef} className="remove-subscription" type="button" role="menuitem" tabIndex={-1}
          disabled={disabled} onClick={() => {
            menuRef.current?.hidePopover();
            if (moreRef.current) confirm(moreRef.current);
          }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
            <path d="M10 11v6" />
            <path d="M14 11v6" />
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
            <path d="M3 6h18" />
            <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          </svg>
          Delete subscription
        </button>
      </div>
    </>
  );
}
