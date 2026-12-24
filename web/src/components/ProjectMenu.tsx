import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { EditAction } from './ActionDialog';
import type { PhoneView } from './Topbar';
import { useOutsidePress } from './useOutsidePress';
import { useEditorState, useStore } from './useStore';

export function ProjectMenu({ onAction, onView }: {
  onAction: (action: EditAction) => void;
  onView: (view: PhoneView) => void;
}) {
  const store = useStore();
  const state = useEditorState();
  const project = state.activeProject;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useOutsidePress(menu, open, () => setOpen(false));

  function close() {
    trigger.current?.focus();
    setOpen(false);
  }

  function run(action: () => void | Promise<unknown>) {
    close();
    void Promise.resolve().then(action).catch((error) => store.status(String(error), 'error'));
  }

  // The zoom step starts from the width that fits, which needs a visible pane.
  function showPdf() {
    flushSync(() => onView('PDF'));
  }

  return (
    <div className="project-menu" ref={menu}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => { if (event.key === 'Escape' && open) close(); }}>
      <button ref={trigger} id="project-menu-trigger" className="plain" type="button"
        aria-expanded={open} aria-controls="project-menu-panel" onClick={() => setOpen(!open)}
        aria-label={`Project menu: ${project?.name ?? 'Projects'}`}>
        <span className="project-title">{project?.name ?? 'Projects'}</span>
        <span className="phone-dots" aria-hidden="true">•••</span>
      </button>
      <div className="menu-panel" id="project-menu-panel" data-open={open}>
        <label className="menu-field" aria-hidden={!open}>Project
          <select id="project-select" tabIndex={open ? 0 : -1} value={project?.id ?? ''} title="Switch project"
            onChange={(event) => { const id = event.target.value; run(() => store.openProject(id, true)); }}>
            {state.projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <div className="menu-actions" inert={!open}>
        <button id="new-project-btn" type="button" onClick={() => run(() => store.openTemplateModal())}>New CV</button>
        <button id="import-btn" type="button" onClick={() => {
          if (input.current) {
            input.current.value = '';
            input.current.click();
          }
          close();
        }}>Import .zip or .tex</button>
        <input id="project-import-input" ref={input} type="file" accept=".zip,.tex" hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void store.importProjectFile(file).catch((error) => store.status(`Import failed: ${error instanceof Error ? error.message : String(error)}`, 'error'));
          }} />
        <button id="export-zip-btn" type="button" disabled={!project} onClick={() => run(() => store.exportZip())}>Export .zip</button>
        <button id="rename-project-btn" type="button" disabled={!project} onClick={() => {
          if (project) run(() => onAction({ title: 'Rename project', name: project.name, run: (value) => {
            void store.renameProject(value).catch((error) => store.status(String(error), 'error'));
          } }));
        }}>Rename project</button>
        <button id="duplicate-project-btn" type="button" disabled={!project}
          onClick={() => run(() => store.duplicateProject())}>Duplicate project</button>
        <button id="delete-project-btn" type="button" className="failure" disabled={!project || state.projects.length <= 1}
          onClick={() => {
            if (project) run(() => onAction({
              title: 'Delete project', name: project.name, destructive: true, run: () => store.deleteActiveProject(),
            }));
          }}>Delete project</button>
        <label className="menu-field">Engine
          <select id="engine-select" value={project?.engine ?? 'pdflatex'}
            onChange={(event) => { const engine = event.target.value; run(() => store.setEngine(engine)); }}>
            <option value="pdflatex">pdfLaTeX</option>
            <option value="xelatex">XeLaTeX</option>
          </select>
        </label>
        <button id="open-log-btn" type="button" disabled={!state.hasLog} onClick={() => run(() => { onView('Code'); store.openLog(); })}>
          Show full log
        </button>
        <div className="phone-tools">
          <div className="phone-zoom-row">
            <span>Zoom</span>
            <span className="phone-zoom-label" id="phone-zoom-label">{state.zoomLabel}</span>
          </div>
          <button type="button" onClick={() => run(() => { showPdf(); store.views.preview?.zoomOut(); })}>Zoom out</button>
          <button type="button" onClick={() => run(() => { showPdf(); store.views.preview?.fit(); })}>Fit width</button>
          <button type="button" onClick={() => run(() => { showPdf(); store.views.preview?.zoomIn(); })}>Zoom in</button>
        </div>
        <div className="menu-info">
          {state.notice && <span>{state.notice}</span>}
          {state.statusText && (state.statusKind === 'error' || !state.notice) && (
            <span>{state.statusText}</span>
          )}
          <a className="privacy-link" href="/privacy" target="_blank" rel="noopener">Privacy</a>
          <a className="phone-home" href="https://enesoglu.com">enesoglu</a>
        </div>
        </div>
      </div>
    </div>
  );
}
