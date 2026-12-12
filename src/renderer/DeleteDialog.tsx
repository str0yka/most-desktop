import { useLayoutEffect, useRef } from 'react';
import { canManage, type Store } from './store';

export interface Removal {
  id: string;
  name: string;
  active: boolean;
  button: HTMLButtonElement;
}

interface Props {
  target: Removal;
  store: Store;
  close: () => void;
  onDeleted: (id: string) => void;
}

export function DeleteDialog({ target, store, close, onDeleted }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { id, name, active, button } = target;

  useLayoutEffect(() => {
    const element = dialog.current!;
    if (!element.open) element.showModal();
  }, []);

  async function finish(result: string) {
    close();
    if (result !== 'delete') {
      button.focus({ preventScroll: true });
      return;
    }
    const view = store.getSnapshot();
    if (!button.isConnected || !canManage(view) || view.subscriptionTask) return;
    const deleted = await store.remove(id, active);
    if (deleted) onDeleted(id);
    else if (document.activeElement === document.body) button.focus({ preventScroll: true });
  }

  return (
    <dialog ref={dialog} id="delete-confirmation" aria-labelledby="delete-title" aria-describedby="delete-description"
      onClose={event => void finish(event.currentTarget.returnValue)}>
      <form method="dialog">
        <h2 id="delete-title">Delete subscription?</h2>
        <p id="delete-description">{active
          ? `Deleting “${name}” will disconnect the VPN.`
          : `Delete “${name}” and its servers?`}</p>
        <div className="delete-actions">
          <button value="cancel">Cancel</button>
          <button id="confirm-delete" value="delete">{active ? 'Disconnect VPN and delete' : 'Delete subscription'}</button>
        </div>
      </form>
    </dialog>
  );
}
