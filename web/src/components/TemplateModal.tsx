import { useLayoutEffect, useRef, useState } from 'react';
import { FALLBACK_TEMPLATE } from '../state/updates';
import { useEditorState, useStore } from './useStore';

const descriptions: Record<string, string> = {
  'minimal-ats': 'One column, easy to scan',
  'moderncv-classic': 'Dates in a side column',
  'academic-cv': 'Publications and teaching',
  'unicode-xelatex': 'Any alphabet, uses XeLaTeX',
};

export function TemplateModal() {
  return useEditorState().templateModalOpen ? <TemplatePicker /> : null;
}

function TemplatePicker() {
  const store = useStore();
  const state = useEditorState();
  const templates = state.templates.length ? state.templates : [FALLBACK_TEMPLATE];
  const [selected, select] = useState(templates[0].id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);

  // A layout effect closes the dialog while it is still in the page, so the browser returns the focus.
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    node.querySelector<HTMLInputElement>('#new-project-name')?.focus();
    return () => node.close();
  }, []);

  return (
    <dialog ref={dialog} className="template-page" id="template-modal" aria-labelledby="template-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) store.closeTemplateModal(); }}>
      <form onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        const template = templates.find((item) => item.id === selected);
        if (!template) return;
        const name = String(new FormData(event.currentTarget).get('name') ?? '');
        setBusy(true);
        try {
          await store.createProjectFromTemplate(template, name);
        } catch (reason) {
          setError(String(reason));
          setBusy(false);
        }
      }}>
        <div className="template-heading">
          <span className="cv-mark" role="img" aria-label="cv" />
          <button className="plain" id="template-modal-close" type="button" aria-label="Close"
            disabled={busy} onClick={() => store.closeTemplateModal()}>
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
              <path d="M1 1l16 16M17 1L1 17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <h1 id="template-title">New CV</h1>
        <label className="modal-field">Name
          <input className="modal-input" id="new-project-name" name="name" type="text"
            placeholder="Software Engineer CV" autoComplete="off" autoFocus />
        </label>
        <fieldset className="template-grid" id="template-grid">
          <legend className="sr-only">Template</legend>
          {templates.map((template) => (
            <label className="template-card" key={template.id}>
              <input type="radio" name="template" checked={selected === template.id} onChange={() => select(template.id)} />
              <span className="template-sketch" aria-hidden="true">
                <i /><i /><i /><i /><i /><i /><i /><i />
              </span>
              <strong>{template.name}</strong>
              <span className="template-desc">{descriptions[template.id] ?? template.description}</span>
              <span className="template-engine">{template.defaultEngine === 'xelatex' ? 'XeLaTeX' : 'pdfLaTeX'}</span>
            </label>
          ))}
        </fieldset>
        {error && <p role="alert" className="failure">{error}</p>}
        <button className="btn btn-primary" type="submit" disabled={busy}>Create CV</button>
      </form>
    </dialog>
  );
}
