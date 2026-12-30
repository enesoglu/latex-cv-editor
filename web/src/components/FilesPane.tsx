import { useRef, useState } from 'react';
import { t } from '../i18n';
import { totalProjectBytes } from '../storage';
import { estimateCompileRequestBytes, formatBytes, formatProjectLimits, MAX_FILES } from '../validation';
import type { EditAction } from './ActionDialog';
import { useOutsidePress } from './useOutsidePress';
import { useEditorState, useStore } from './useStore';

export function FilesPane({ onAction, onCode }: {
  onAction: (action: EditAction) => void;
  onCode: () => void;
}) {
  const store = useStore();
  const { activeProject: project, activeFilePath } = useEditorState();
  const upload = useRef<HTMLInputElement>(null);
  const summary = useRef<HTMLElement>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const actionsSummary = useRef<HTMLElement>(null);
  const actionsMenu = useRef<HTMLDetailsElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  useOutsidePress(menu, menuOpen, () => { menu.current!.open = false; });
  useOutsidePress(actionsMenu, actionsOpen, () => { actionsMenu.current!.open = false; });
  const files = [...(project?.files ?? [])].sort((a, b) =>
    a.path === project?.mainFile ? -1 : b.path === project?.mainFile ? 1 : a.path.localeCompare(b.path));
  const isMain = activeFilePath === project?.mainFile;
  const canAdd = !!project && files.length < MAX_FILES;
  const canDelete = !!activeFilePath && files.length > 1;
  const limits = formatProjectLimits(
    files.length,
    project ? totalProjectBytes(project) : 0,
    project ? estimateCompileRequestBytes(project.files, project.engine, project.mainFile) : 0,
  );

  function close() {
    summary.current?.focus();
    if (menu.current) menu.current.open = false;
  }

  function closeActions() {
    actionsSummary.current?.focus();
    if (actionsMenu.current) actionsMenu.current.open = false;
  }

  function receive(files: FileList) {
    void store.addUploadedFiles(files).catch((error) => store.status(String(error), 'error'));
  }

  return (
    <aside className={`pane pane-files${dragOver ? ' drag-over' : ''}`} id="pane-files"
      aria-label={t('files.label')} onDragOver={(event) => { event.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)} onDrop={(event) => {
        event.preventDefault();
        setDragOver(false);
        receive(event.dataTransfer.files);
      }}>
      <div className="file-list" id="file-list">
        {files.map((file) => {
          const fileIsMain = file.path === project?.mainFile;
          return (
            <button key={file.path} type="button" className={`file-item plain${file.path === activeFilePath ? ' active' : ''}`}
              aria-pressed={file.path === activeFilePath}
              data-main={fileIsMain}
              title={`${file.path} · ${formatBytes(file.size)}${fileIsMain ? ` · ${t('files.mainLong')}` : ''}`}
              onClick={() => { store.selectFile(file.path); onCode(); }}>
              <span className="file-name">{file.path}</span>
              {fileIsMain && <>{' '}<span className="file-main">{t('files.main')}</span></>}
            </button>
          );
        })}
        <p className={`file-limits${limits.overLimit ? ' failure' : ''}`} id="file-limits">
          {limits.overLimit && <span aria-hidden="true">⚠ </span>}
          <span id="file-count">{limits.countText}</span>
          {', '}
          <span id="project-size-label">{limits.sizeText}</span>
          {limits.reason && ` · ${limits.reason}`}
        </p>
      </div>
      <div className="file-menus">
        <details className="file-menu file-actions-menu" ref={actionsMenu}
          onToggle={(event) => setActionsOpen(event.currentTarget.open)}
          onBlur={(event) => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }}
          onKeyDown={(event) => { if (event.key === 'Escape' && event.currentTarget.open) closeActions(); }}>
          <summary className="plain file-actions-trigger" ref={actionsSummary} id="file-actions-menu-trigger">{t('files.actions')}</summary>
          <div className="menu-panel">
            {activeFilePath && <p className="menu-info">{activeFilePath}</p>}
            <button id="rename-file-btn" type="button" disabled={!activeFilePath} onClick={() => {
              if (!activeFilePath) return;
              closeActions();
              onAction({ title: t('files.rename'), name: activeFilePath, run: (value) => store.renameFile(value) });
            }}>{t('files.rename')}</button>
            <button id="set-main-btn" type="button" disabled={isMain || !activeFilePath?.toLowerCase().endsWith('.tex')}
              onClick={() => { closeActions(); void store.setMainFile().catch((error) => store.status(String(error), 'error')); }}>
              {t('files.setMain')}
            </button>
            <button id="delete-file-btn" type="button" className="failure" disabled={!canDelete} onClick={() => {
              if (!activeFilePath) return;
              closeActions();
              onAction({ title: t('files.delete'), name: activeFilePath, destructive: true, run: () => store.deleteActiveFile() });
            }}>{t('files.delete')}</button>
          </div>
        </details>
        <details className="file-menu" ref={menu} onToggle={(event) => setMenuOpen(event.currentTarget.open)}
          onBlur={(event) => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }}
          onKeyDown={(event) => { if (event.key === 'Escape' && event.currentTarget.open) close(); }}>
          <summary className="btn" ref={summary} id="file-menu-trigger">{t('files.add')}</summary>
          <div className="menu-panel">
            <button id="new-file-btn" type="button" disabled={!canAdd} onClick={() => {
              close();
              onAction({ title: t('files.new'), name: 'sections/custom.tex', run: (value) => {
                void store.createFile(value).catch((error) => store.status(String(error), 'error'));
              } });
            }}>{t('files.new')}</button>
            <button id="upload-asset-btn" type="button" disabled={!canAdd} onClick={() => {
              if (upload.current) {
                upload.current.value = '';
                upload.current.click();
              }
              close();
            }}>{t('files.upload')}</button>
            <p className="menu-info" id="drop-hint">{t('files.drop')}</p>
          </div>
        </details>
      </div>
      <input id="asset-upload-input" ref={upload} type="file" multiple hidden
        accept=".tex,.cls,.sty,.bib,.png,.jpg,.jpeg,.pdf"
        onChange={(event) => { if (event.target.files) receive(event.target.files); }} />
    </aside>
  );
}
