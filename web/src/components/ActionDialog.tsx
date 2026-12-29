import { useLayoutEffect, useRef, useState } from 'react';

export type EditAction = {
  title: string;
  name: string;
  destructive?: boolean;
  /** Asks this before a download, in place of asking for a name. */
  message?: string;
  run: (value: string) => void | Promise<unknown>;
};

export function ActionDialog({ action, close }: { action: EditAction; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // A layout effect closes the dialog while it is still in the page, so the browser returns the focus.
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  return (
    <dialog ref={dialog} className="action-dialog" aria-labelledby="action-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) close(); }}>
      <form onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        const value = String(new FormData(event.currentTarget).get('name') ?? '');
        setBusy(true);
        try {
          await action.run(value);
          close();
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : String(reason));
          setBusy(false);
        }
      }}>
        <h2 id="action-title">{action.title}</h2>
        {action.destructive
          ? <p>Delete “{action.name}”? This cannot be undone.</p>
          : action.message ? <p>{action.message}</p>
          : <label className="modal-field">
              {action.title === 'Rename project' ? 'Name' : 'Relative path'}
              <input className="modal-input" name="name" defaultValue={action.name} required autoFocus />
            </label>}
        {error && <p className="failure" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" autoFocus={action.destructive || Boolean(action.message)} disabled={busy} onClick={close}>Cancel</button>
          <button type="submit" className={`btn ${action.destructive ? 'btn-danger' : 'btn-primary'}`} disabled={busy}>
            {action.destructive ? 'Delete' : action.message ? 'Download' : action.title === 'New file' ? 'Create file' : 'Rename'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
