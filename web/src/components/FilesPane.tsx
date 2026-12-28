import { useRef, useState } from 'react';
import { formatBytes, MAX_FILES } from '../validation';
import { useEditorState, useStore } from './useStore';

/** Left pane: file actions, the file list and the drop zone. */
export function FilesPane() {
  const store = useStore();
  const state = useEditorState();
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  const proj = state.activeProject;
  const activeFile = proj?.files.find((f) => f.path === state.activeFilePath) ?? null;
  const fileCount = proj ? proj.files.length : 0;

  const sorted = proj
    ? [...proj.files].sort((a, b) => {
        if (a.path === proj.mainFile) return -1;
        if (b.path === proj.mainFile) return 1;
        return a.path.localeCompare(b.path);
      })
    : [];

  const handleUpload = () => {
    const input = uploadInputRef.current;
    if (!input) return;
    input.value = '';
    input.click();
  };

  return (
    <aside
      className={dragOver ? 'pane pane-files drag-over' : 'pane pane-files'}
      id="pane-files"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer?.files) {
          void store.addUploadedFiles(e.dataTransfer.files);
        }
      }}
    >
      <div className="pane-header">
        <span>Project Files</span>
        <span id="file-count">{`${fileCount} / ${MAX_FILES}`}</span>
      </div>
      <div className="file-actions">
        <button
          className="btn btn-xs"
          id="new-file-btn"
          type="button"
          title="Create a new .tex/.sty/.cls/.bib file"
          disabled={!proj || proj.files.length >= MAX_FILES}
          onClick={() => {
            const raw = window.prompt(
              'Enter relative path (e.g. sections/skills.tex):',
              'sections/custom.tex',
            );
            if (raw) void store.createFile(raw);
          }}
        >
          + File
        </button>
        <button
          className="btn btn-xs"
          id="upload-asset-btn"
          type="button"
          title="Upload PNG, JPG, PDF, or TeX file"
          disabled={!proj || proj.files.length >= MAX_FILES}
          onClick={handleUpload}
        >
          Upload
        </button>
        <button
          className="btn btn-xs"
          id="rename-file-btn"
          type="button"
          disabled={!activeFile}
          title="Rename selected file"
          onClick={() => {
            if (!activeFile) return;
            const next = window.prompt('Rename file path:', activeFile.path)?.trim();
            if (next) void store.renameFile(next);
          }}
        >
          Rename
        </button>
        <button
          className="btn btn-xs"
          id="set-main-btn"
          type="button"
          disabled={
            !proj ||
            !activeFile ||
            !activeFile.path.toLowerCase().endsWith('.tex') ||
            activeFile.path === proj.mainFile
          }
          title="Set selected .tex file as compile entry point"
          onClick={() => void store.setMainFile()}
        >
          Set Main
        </button>
        <button
          className="btn btn-xs btn-danger"
          id="delete-file-btn"
          type="button"
          disabled={!proj || !activeFile || proj.files.length <= 1}
          title="Delete selected file"
          onClick={() => {
            if (!activeFile) return;
            if (window.confirm(`Delete "${activeFile.path}" from project?`)) {
              void store.deleteActiveFile();
            }
          }}
        >
          Delete
        </button>
      </div>
      <div className="file-list" id="file-list">
        {sorted.map((file) => {
          const isActive = file.path === state.activeFilePath;
          const isMain = file.path === proj?.mainFile;
          return (
            <button
              key={file.path}
              type="button"
              className={isActive ? 'file-item active' : 'file-item'}
              onClick={() => store.selectFile(file.path)}
            >
              <div className="file-item-main">
                <div className="file-name-row">
                  <span className="file-name">{file.path}</span>
                  {isMain ? <span className="main-badge">MAIN</span> : null}
                </div>
                <span className="file-meta">{`${formatBytes(file.size)} · ${
                  file.kind === 'text' ? 'source' : 'asset'
                }`}</span>
              </div>
            </button>
          );
        })}
      </div>
      <div className="drop-hint" id="drop-hint">
        Drop .tex, .png, .jpg, or .pdf files here
      </div>
      <input
        id="asset-upload-input"
        ref={uploadInputRef}
        type="file"
        multiple
        accept=".tex,.cls,.sty,.bib,.png,.jpg,.jpeg,.pdf"
        className="hidden"
        onChange={() => {
          const files = uploadInputRef.current?.files;
          if (files) void store.addUploadedFiles(files);
        }}
      />
    </aside>
  );
}
