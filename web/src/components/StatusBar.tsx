import { totalProjectBytes } from '../storage';
import { formatBytes } from '../validation';
import { useEditorState, useStore } from './useStore';

/** Bottom bar: status message, compile meta, page warning, size, log. */
export function StatusBar() {
  const store = useStore();
  const state = useEditorState();

  const sizeText = state.activeProject
    ? `${formatBytes(totalProjectBytes(state.activeProject))} / 10 MB`
    : '';

  return (
    <footer className="statusbar">
      <div className="status-left">
        <span
          className={state.statusKind === 'neutral' ? 'status-msg' : `status-msg ${state.statusKind}`}
          id="status-msg"
        >
          {state.statusText}
        </span>
        <span className="compile-meta" id="compile-meta">
          {state.compileMetaText}
        </span>
        <span
          className={state.pageWarning ? 'page-warning' : 'page-warning hidden'}
          id="page-warning"
        >
          CV is more than one page
        </span>
      </div>
      <div className="status-right">
        <span className="project-size" id="project-size-label">
          {sizeText}
        </span>
        <button
          className="btn btn-xs"
          id="open-log-btn"
          type="button"
          disabled={!state.hasLog}
          title="Inspect last compile log"
          onClick={() => store.openLog()}
        >
          Log
        </button>
        <a className="privacy-link" href="/privacy" target="_blank" rel="noopener">
          Privacy
        </a>
      </div>
    </footer>
  );
}
