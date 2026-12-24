import { useRef, useState } from 'react';
import { formatBytes, MAX_FILES } from '../validation';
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
  const [dragOver, setDragOver] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  useOutsidePress(menu, menuOpen, () => { menu.current!.open = false; });
  const files = [...(project?.files ?? [])].sort((a, b) =>
    a.path === project?.mainFile ? -1 : b.path === project?.mainFile ? 1 : a.path.localeCompare(b.path));
  const isMain = activeFilePath === project?.mainFile;
  const canAdd = !!project && files.length < MAX_FILES;
  const canDelete = !!activeFilePath && files.length > 1;

  function close() {
    summary.current?.focus();
    if (menu.current) menu.current.open = false;
  }

  function receive(files: FileList) {
    void store.addUploadedFiles(files).catch((error) => store.status(String(error), 'error'));
  }

  return (
    <aside className={`pane pane-files${dragOver ? ' drag-over' : ''}`} id="pane-files"
      aria-label="Project files" onDragOver={(event) => { event.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)} onDrop={(event) => {
        event.preventDefault();
        setDragOver(false);
        receive(event.dataTransfer.files);
      }}>
      <span className="sr-only" id="file-count">{files.length} / {MAX_FILES}</span>
      <div className="file-list" id="file-list">
        {files.map((file) => (
          <button key={file.path} type="button" className={`file-item plain${file.path === activeFilePath ? ' active' : ''}`}
            aria-pressed={file.path === activeFilePath}
            data-main={file.path === project?.mainFile}
            title={`${file.path} · ${formatBytes(file.size)}${file.path === project?.mainFile ? ' · Main file' : ''}`}
            onClick={() => { store.selectFile(file.path); onCode(); }}>
            <span className="file-name">{file.path}</span>
          </button>
        ))}
      </div>
      <details className="file-menu" ref={menu} onToggle={(event) => setMenuOpen(event.currentTarget.open)}
        onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
        }}
        onKeyDown={(event) => { if (event.key === 'Escape' && event.currentTarget.open) close(); }}>
        <summary className="btn" ref={summary} id="file-menu-trigger">Add file</summary>
        <div className="menu-panel">
          <button id="new-file-btn" type="button" disabled={!canAdd} onClick={() => {
            close();
            onAction({ title: 'New file', name: 'sections/custom.tex', run: (value) => store.createFile(value) });
          }}>New file</button>
          <button id="upload-asset-btn" type="button" disabled={!canAdd} onClick={() => {
            if (upload.current) {
              upload.current.value = '';
              upload.current.click();
            }
            close();
          }}>Upload files</button>
          {activeFilePath && <p className="menu-info">{activeFilePath}</p>}
          <button id="rename-file-btn" type="button" disabled={!activeFilePath} onClick={() => {
            if (!activeFilePath) return;
            close();
            onAction({ title: 'Rename file', name: activeFilePath, run: (value) => store.renameFile(value) });
          }}>Rename file</button>
          <button id="set-main-btn" type="button" disabled={isMain || !activeFilePath?.toLowerCase().endsWith('.tex')}
            onClick={() => { close(); void store.setMainFile().catch((error) => store.status(String(error), 'error')); }}>
            Set as main file
          </button>
          <button id="delete-file-btn" type="button" className="failure" disabled={!canDelete} onClick={() => {
            if (!activeFilePath) return;
            close();
            onAction({ title: 'Delete file', name: activeFilePath, destructive: true, run: () => store.deleteActiveFile() });
          }}>Delete file</button>
          <p className="menu-info" id="drop-hint">You can also drop files here.</p>
        </div>
      </details>
      <input id="asset-upload-input" ref={upload} type="file" multiple hidden
        accept=".tex,.cls,.sty,.bib,.png,.jpg,.jpeg,.pdf"
        onChange={(event) => { if (event.target.files) receive(event.target.files); }} />
    </aside>
  );
}
