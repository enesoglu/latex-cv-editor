import { useRef } from 'react';
import { useEditorState, useStore } from './useStore';

/** Top bar: brand, project switcher, project actions, engine, import/export. */
export function Topbar() {
  const store = useStore();
  const state = useEditorState();
  const importInputRef = useRef<HTMLInputElement>(null);
  const hasProject = Boolean(state.activeProject);
  const canDelete = hasProject && state.projects.length > 1;

  const handleImport = () => {
    const input = importInputRef.current;
    if (!input) return;
    input.value = '';
    input.click();
  };

  const handleImportChange = () => {
    const file = importInputRef.current?.files?.[0];
    if (!file) return;
    void store.importProjectFile(file).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      store.status(`Import failed: ${msg}`, 'error');
    });
  };

  return (
    <header className="topbar">
      <div className="topbar-left">
        <span className="brand">LaTeX CV Editor</span>
        <select
          className="select-input project-select"
          id="project-select"
          title="Switch project"
          value={state.activeProject?.id ?? ''}
          onChange={(e) => void store.openProject(e.target.value, true)}
        >
          {state.projects.map((proj) => (
            <option key={proj.id} value={proj.id}>
              {proj.name}
            </option>
          ))}
        </select>
        <button
          className="btn btn-xs"
          id="new-project-btn"
          type="button"
          title="Create a new project from a template"
          onClick={() => store.openTemplateModal()}
        >
          New / Templates
        </button>
        <button
          className="btn btn-xs"
          id="rename-project-btn"
          type="button"
          title="Rename active project"
          disabled={!hasProject}
          onClick={() => {
            const proj = state.activeProject;
            if (!proj) return;
            const next = window.prompt('Rename project:', proj.name)?.trim();
            if (next !== undefined) void store.renameProject(next);
          }}
        >
          Rename
        </button>
        <button
          className="btn btn-xs"
          id="duplicate-project-btn"
          type="button"
          title="Duplicate active project"
          disabled={!hasProject}
          onClick={() => void store.duplicateProject()}
        >
          Duplicate
        </button>
        <button
          className="btn btn-xs btn-danger"
          id="delete-project-btn"
          type="button"
          title="Delete active project"
          disabled={!canDelete}
          onClick={() => {
            const proj = state.activeProject;
            if (!proj) return;
            if (window.confirm(`Delete project "${proj.name}" from browser storage?`)) {
              void store.deleteActiveProject();
            }
          }}
        >
          Delete
        </button>
      </div>
      <div className="topbar-right">
        <label className="engine-picker" title="LaTeX compiler engine">
          <span>Engine</span>
          <select
            className="select-input"
            id="engine-select"
            value={state.activeProject?.engine ?? 'pdflatex'}
            onChange={(e) => void store.setEngine(e.target.value)}
          >
            <option value="pdflatex">pdfLaTeX</option>
            <option value="xelatex">XeLaTeX</option>
          </select>
        </label>
        <button
          className="btn"
          id="import-btn"
          type="button"
          title="Import a .zip or .tex file as a new project"
          onClick={handleImport}
        >
          Import
        </button>
        <button
          className="btn"
          id="export-zip-btn"
          type="button"
          title="Export project as .zip"
          disabled={!hasProject}
          onClick={() => store.exportZip()}
        >
          Export .zip
        </button>
        <button
          className="btn btn-primary"
          id="recompile-btn"
          type="button"
          title="Save & Compile (Ctrl+S)"
          disabled={!hasProject || state.compiling || state.cooldownActive}
          onClick={() => void store.compile.trigger()}
        >
          {state.recompileLabel}
        </button>
      </div>
      <input
        id="project-import-input"
        ref={importInputRef}
        type="file"
        accept=".zip,.tex"
        className="hidden"
        onChange={handleImportChange}
      />
    </header>
  );
}
