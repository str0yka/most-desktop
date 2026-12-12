import { useLayoutEffect, useRef } from 'react';

export interface DeleteTarget {
  id: string;
  name: string;
  active: boolean;
  button: HTMLButtonElement;
  report(message: string): void;
}

export function DeleteDialog({ target, close }: {
  target: DeleteTarget | null; close(target: DeleteTarget, confirmed: boolean): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (!target) return;
    const dialog = ref.current!;
    dialog.returnValue = '';
    dialog.showModal();
  }, [target]);

  return (
    <dialog ref={ref} id="delete-confirmation" aria-labelledby="delete-title" aria-describedby="delete-description"
      onClose={event => target && close(target, event.currentTarget.returnValue === 'delete')}>
      <form method="dialog">
        <h2 id="delete-title">Delete subscription?</h2>
        <p id="delete-description">
          {target && (target.active ? `Deleting “${target.name}” will disconnect the VPN.`
            : `Delete “${target.name}” and its servers?`)}
        </p>
        <div className="delete-actions">
          <button value="cancel">Cancel</button>
          <button id="confirm-delete" value="delete">
            {target?.active ? 'Disconnect VPN and delete' : 'Delete subscription'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
