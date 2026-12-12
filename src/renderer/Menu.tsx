import { useId, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { CopyIcon, MoreIcon, RemoveIcon } from './icons';

interface Props {
  disabled: boolean;
  needsURL?: boolean;
  copy(): void;
  remove(button: HTMLButtonElement): void;
}

export function Menu({ disabled, needsURL, copy, remove }: Props) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const last = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    // Native popover autofocus runs on each open, not on React mount.
    first.current!.autofocus = true;
    if (disabled && menu.current?.matches(':popover-open')) menu.current.hidePopover();
  }, [disabled]);

  function open(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    if (!menu.current!.matches(':popover-open')) event.currentTarget.click();
    (event.key === 'ArrowDown' ? first : last).current!.focus();
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const { key } = event;
    if (key === 'Tab') {
      event.currentTarget.hidePopover();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return;
    event.preventDefault();
    const toFirst = key === 'Home' || (key !== 'End' && document.activeElement === last.current);
    (toFirst ? first : last).current!.focus();
  }

  return (
    <>
      <button className="subscription-control subscription-more" ref={button} type="button"
        disabled={disabled} aria-label="Subscription options" title="Subscription options"
        aria-haspopup="menu" popoverTarget={id} onKeyDown={open}>
        <MoreIcon />
      </button>
      <div ref={menu} className="subscription-menu" role="menu" aria-label="Subscription options"
        popover="auto" id={id} onKeyDown={navigate}>
        <button ref={first} className="copy-subscription" type="button" role="menuitem" tabIndex={-1}
          aria-disabled={Boolean(needsURL)}
          title={needsURL ? 'Refresh with the original subscription link to enable copying.' : ''}
          onClick={() => {
            if (needsURL || disabled) return;
            menu.current!.hidePopover();
            button.current!.focus({ preventScroll: true });
            copy();
          }}>
          <CopyIcon />Copy URL
        </button>
        <button ref={last} className="remove-subscription" type="button" role="menuitem" tabIndex={-1}
          disabled={disabled} onClick={() => {
            menu.current!.hidePopover();
            remove(button.current!);
          }}>
          <RemoveIcon />Delete subscription
        </button>
      </div>
    </>
  );
}
