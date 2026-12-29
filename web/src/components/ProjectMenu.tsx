import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { getLanguage, say, t, type Language } from '../i18n';
import { reasonOf } from '../messages';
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
        aria-label={t('menu.label', { name: project?.name ?? t('menu.projects') })}>
        <span className="project-title">{project?.name ?? t('menu.projects')}</span>
        <span className="phone-dots" aria-hidden="true">•••</span>
      </button>
      <div className="menu-panel" id="project-menu-panel" data-open={open}>
        <label className="menu-field" aria-hidden={!open}>{t('menu.project')}
          <select id="project-select" tabIndex={open ? 0 : -1} value={project?.id ?? ''} title={t('menu.switch')}
            onChange={(event) => { const id = event.target.value; run(() => store.openProject(id, true)); }}>
            {state.projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <div className="menu-actions" inert={!open}>
        <button id="new-project-btn" type="button" onClick={() => run(() => store.openTemplateModal())}>{t('project.new')}</button>
        <button id="import-btn" type="button" onClick={() => {
          if (input.current) {
            input.current.value = '';
            input.current.click();
          }
          close();
        }}>{t('menu.import')}</button>
        <input id="project-import-input" ref={input} type="file" accept=".zip,.tex" hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void store.importProjectFile(file).catch((error) => store.status(() => t('project.importFailed', { reason: reasonOf(error) }), 'error'));
          }} />
        <button id="export-zip-btn" type="button" disabled={!project} onClick={() => run(() => store.exportZip())}>{t('menu.export')}</button>
        <button id="rename-project-btn" type="button" disabled={!project} onClick={() => {
          if (project) run(() => onAction({ title: t('project.rename'), name: project.name, run: (value) => {
            void store.renameProject(value).catch((error) => store.status(String(error), 'error'));
          } }));
        }}>{t('project.rename')}</button>
        <button id="duplicate-project-btn" type="button" disabled={!project}
          onClick={() => run(() => store.duplicateProject())}>{t('menu.duplicate')}</button>
        <button id="delete-project-btn" type="button" className="failure" disabled={!project || state.projects.length <= 1}
          onClick={() => {
            if (project) run(() => onAction({
              title: t('project.delete'), name: project.name, destructive: true, run: () => store.deleteActiveProject(),
            }));
          }}>{t('project.delete')}</button>
        <label className="menu-field">{t('menu.engine')}
          <select id="engine-select" value={project?.engine ?? 'pdflatex'}
            onChange={(event) => { const engine = event.target.value; run(() => store.setEngine(engine)); }}>
            <option value="pdflatex">pdfLaTeX</option>
            <option value="xelatex">XeLaTeX</option>
          </select>
        </label>
        <label className="menu-field">{t('menu.language')}
          <select id="language-select" value={getLanguage()}
            onChange={(event) => { const language = event.target.value as Language; run(() => store.setLanguage(language)); }}>
            <option value="en" lang="en">English</option>
            <option value="tr" lang="tr">Türkçe</option>
          </select>
        </label>
        <button id="open-log-btn" type="button" disabled={!state.hasLog} onClick={() => run(() => { onView('Code'); store.openLog(); })}>
          {t('errors.showLog')}
        </button>
        <div className="phone-tools">
          <div className="phone-zoom-row">
            <span>{t('menu.zoom')}</span>
            <span className="phone-zoom-label" id="phone-zoom-label">{state.zoomLabel}</span>
          </div>
          <button type="button" onClick={() => run(() => { showPdf(); store.views.preview?.zoomOut(); })}>{t('pdf.zoomOut')}</button>
          <button type="button" onClick={() => run(() => { showPdf(); store.views.preview?.fit(); })}>{t('pdf.fitWidth')}</button>
          <button type="button" onClick={() => run(() => { showPdf(); store.views.preview?.zoomIn(); })}>{t('pdf.zoomIn')}</button>
        </div>
        <div className="menu-info">
          {state.notice && <span>{say(state.notice)}</span>}
          {state.statusText && (state.statusKind === 'error' || !state.notice) && (
            <span>{say(state.statusText)}</span>
          )}
          <a className="privacy-link" href="/privacy" target="_blank" rel="noopener">{t('menu.privacy')}</a>
          <a className="phone-home" href="https://enesoglu.com">enesoglu</a>
        </div>
        </div>
      </div>
    </div>
  );
}
