import { MAX_FILES } from '../validation';

/**
 * Static app shell: the exact markup main.ts used to write into #app via
 * innerHTML (same ids, classes, strings and titles). Interactive containers
 * such as #file-list, #template-grid and #pane-preview are rendered empty
 * here and filled by the imperative modules or React state owners.
 */
export function AppShell() {
  return (
    <>
      <div className="app-shell">
        <header className="topbar">
          <div className="topbar-left">
            <span className="brand">LaTeX CV Editor</span>
            <select className="select-input project-select" id="project-select" title="Switch project"></select>
            <button className="btn btn-xs" id="new-project-btn" type="button" title="Create a new project from a template">New / Templates</button>
            <button className="btn btn-xs" id="rename-project-btn" type="button" title="Rename active project">Rename</button>
            <button className="btn btn-xs" id="duplicate-project-btn" type="button" title="Duplicate active project">Duplicate</button>
            <button className="btn btn-xs btn-danger" id="delete-project-btn" type="button" title="Delete active project">Delete</button>
          </div>
          <div className="topbar-right">
            <label className="engine-picker" title="LaTeX compiler engine">
              <span>Engine</span>
              <select className="select-input" id="engine-select">
                <option value="pdflatex">pdfLaTeX</option>
                <option value="xelatex">XeLaTeX</option>
              </select>
            </label>
            <button className="btn" id="import-btn" type="button" title="Import a .zip or .tex file as a new project">Import</button>
            <button className="btn" id="export-zip-btn" type="button" title="Export project as .zip">Export .zip</button>
            <button className="btn btn-primary" id="recompile-btn" type="button" title="Save & Compile (Ctrl+S)">Recompile</button>
          </div>
        </header>

        <main className="workspace" id="workspace">
          <aside className="pane pane-files" id="pane-files">
            <div className="pane-header">
              <span>Project Files</span>
              <span id="file-count">0 / {MAX_FILES}</span>
            </div>
            <div className="file-actions">
              <button className="btn btn-xs" id="new-file-btn" type="button" title="Create a new .tex/.sty/.cls/.bib file">+ File</button>
              <button className="btn btn-xs" id="upload-asset-btn" type="button" title="Upload PNG, JPG, PDF, or TeX file">Upload</button>
              <button className="btn btn-xs" id="rename-file-btn" type="button" disabled title="Rename selected file">Rename</button>
              <button className="btn btn-xs" id="set-main-btn" type="button" disabled title="Set selected .tex file as compile entry point">Set Main</button>
              <button className="btn btn-xs btn-danger" id="delete-file-btn" type="button" disabled title="Delete selected file">Delete</button>
            </div>
            <div className="file-list" id="file-list"></div>
            <div className="drop-hint" id="drop-hint">Drop .tex, .png, .jpg, or .pdf files here</div>
          </aside>

          <div className="splitter" id="splitter-left" role="separator" aria-orientation="vertical"></div>

          <section className="pane pane-editor" id="pane-editor">
            <div className="pane-header">
              <span id="active-file-label">Editor</span>
              <span id="editor-hint">Saved locally in browser · Ctrl+S to compile</span>
            </div>
            <div className="editor-host" id="editor-host"></div>
            <div className="asset-viewer hidden" id="asset-viewer"></div>
            <div id="error-panel"></div>
          </section>

          <div className="splitter" id="splitter-right" role="separator" aria-orientation="vertical"></div>

          <section className="pane pane-preview" id="pane-preview"></section>
        </main>

        <footer className="statusbar">
          <div className="status-left">
            <span className="status-msg" id="status-msg">Initializing...</span>
            <span className="compile-meta" id="compile-meta"></span>
            <span className="page-warning hidden" id="page-warning">CV is more than one page</span>
          </div>
          <div className="status-right">
            <span className="project-size" id="project-size-label"></span>
            <button className="btn btn-xs" id="open-log-btn" type="button" disabled title="Inspect last compile log">Log</button>
            <a className="privacy-link" href="/privacy" target="_blank" rel="noopener">Privacy</a>
          </div>
        </footer>
      </div>

      <input id="asset-upload-input" type="file" multiple accept=".tex,.cls,.sty,.bib,.png,.jpg,.jpeg,.pdf" className="hidden" />
      <input id="project-import-input" type="file" accept=".zip,.tex" className="hidden" />

      <div className="modal-backdrop hidden" id="template-modal" role="dialog" aria-modal="true">
        <div className="modal-card modal-wide">
          <div className="modal-header-row">
            <h3 className="modal-title">New CV Project</h3>
            <button className="btn btn-xs" id="template-modal-close" type="button">Close</button>
          </div>
          <label className="modal-field">
            <span>Project name</span>
            <input className="modal-input" id="new-project-name" type="text" placeholder="Software Engineer CV" autoComplete="off" />
          </label>
          <div className="template-grid" id="template-grid"></div>
        </div>
      </div>
    </>
  );
}
