import { useEffect, useRef, useState } from 'react';
import type { TemplateInfo } from '../api';
import { FALLBACK_TEMPLATE } from '../state/updates';
import { useEditorState, useStore } from './useStore';

/** New-project dialog with the template cards. */
export function TemplateModal() {
  const store = useStore();
  const state = useEditorState();
  const [name, setName] = useState('');
  const nameInputRef = useRef<HTMLInputElement>(null);

  const open = state.templateModalOpen;
  const templates = state.templates.length > 0 ? state.templates : [FALLBACK_TEMPLATE];

  useEffect(() => {
    if (open) {
      setName('');
      nameInputRef.current?.focus();
    }
  }, [open]);

  return (
    <div
      className={open ? 'modal-backdrop' : 'modal-backdrop hidden'}
      id="template-modal"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) store.closeTemplateModal();
      }}
    >
      <div className="modal-card modal-wide">
        <div className="modal-header-row">
          <h3 className="modal-title">New CV Project</h3>
          <button
            className="btn btn-xs"
            id="template-modal-close"
            type="button"
            onClick={() => store.closeTemplateModal()}
          >
            Close
          </button>
        </div>
        <label className="modal-field">
          <span>Project name</span>
          <input
            className="modal-input"
            id="new-project-name"
            type="text"
            placeholder="Software Engineer CV"
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.target.value)}
            ref={nameInputRef}
          />
        </label>
        <div className="template-grid" id="template-grid">
          {templates.map((tpl: TemplateInfo) => (
            <button
              key={tpl.id}
              type="button"
              className="template-card"
              onClick={() => void store.createProjectFromTemplate(tpl, name || tpl.name)}
            >
              <div className="template-card-header">
                <strong>{tpl.name}</strong>
                <span className="template-engine-badge">{tpl.defaultEngine}</span>
              </div>
              <p className="template-desc">{tpl.description}</p>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
