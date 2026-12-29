import { useLayoutEffect, useRef, useState } from 'react';
import { FALLBACK_TEMPLATE } from '../state/updates';
import { useEditorState, useStore } from './useStore';

const RECOMMENDED_ID = 'minimal-ats';

const reasons: Record<string, string> = {
  'minimal-ats': 'One column of real text. In the PDF readers we tested, everything came out in the right order.',
  'turkce-ozgecmis': 'Turkish headings and notes, room for a photo.',
  'first-job': 'For students and new graduates. School and projects come first.',
  professional: 'For people with several years of work.',
  sidebar: 'Color and a photo. Better for sending to a person: some readers mix up two columns.',
  'academic-cv': 'For researchers and teachers. Publications are numbered.',
};

export function TemplateModal() {
  return useEditorState().templateModalOpen ? <TemplatePicker /> : null;
}

/** The real first page, or a drawn sketch when the image is missing. */
function TemplatePreview({ id }: { id: string }) {
  const [missing, setMissing] = useState(false);
  return (
    <span className="template-preview">
      {missing ? (
        <span className="template-sketch" aria-hidden="true">
          <i /><i /><i /><i /><i /><i /><i /><i />
        </span>
      ) : (
        <img loading="lazy" src={`/templates/${encodeURIComponent(id)}.webp`} alt="" width="640" height="905"
          onError={() => setMissing(true)} />
      )}
    </span>
  );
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
              <TemplatePreview id={template.id} />
              <span className="template-name">
                <strong>{template.name}</strong>
                {template.id === RECOMMENDED_ID && <>{' '}<span className="template-badge">Recommended</span></>}
              </span>
              <span className="template-desc">{reasons[template.id] ?? template.description}</span>
            </label>
          ))}
        </fieldset>
        {error && <p role="alert" className="failure">{error}</p>}
        <button className="btn btn-primary" type="submit" disabled={busy}>Create CV</button>
      </form>
    </dialog>
  );
}
