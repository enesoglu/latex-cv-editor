import { useLayoutEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { reasonOf } from '../messages';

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
          setError(reasonOf(reason));
          setBusy(false);
        }
      }}>
        <h2 id="action-title">{action.title}</h2>
        {action.destructive
          ? <p>{t('dialog.deleteQuestion', { name: action.name })}</p>
          : action.message ? <p>{action.message}</p>
          : <label className="modal-field">
              {action.title === t('project.rename') ? t('dialog.name') : t('dialog.path')}
              <input className="modal-input" name="name" defaultValue={action.name} required autoFocus
                onInvalid={(event) => event.currentTarget.setCustomValidity(t('dialog.required'))}
                onInput={(event) => event.currentTarget.setCustomValidity('')} />
            </label>}
        {error && <p className="failure" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" autoFocus={action.destructive || Boolean(action.message)} disabled={busy} onClick={close}>{t('dialog.cancel')}</button>
          <button type="submit" className={`btn ${action.destructive ? 'btn-danger' : 'btn-primary'}`} disabled={busy}>
            {action.destructive ? t('dialog.delete') : action.message ? t('dialog.download') : action.title === t('files.new') ? t('dialog.create') : t('dialog.rename')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
