import { useEditorState, useStore } from './useStore';
import { ThemeButton } from './ThemeButton';
import { ProjectMenu } from './ProjectMenu';
import type { EditAction } from './ActionDialog';

export type PhoneView = 'Code' | 'PDF' | 'Files';
const views: PhoneView[] = ['Code', 'PDF', 'Files'];

export function Topbar({ view, onView, onAction }: {
  view: PhoneView;
  onView: (view: PhoneView) => void;
  onAction: (action: EditAction) => void;
}) {
  const store = useStore();
  const state = useEditorState();
  const failure = Boolean(state.saveError);
  // A later failure, such as an import, may not hide behind the errors of the last compile.
  const laterError = state.statusKind === 'error' && !state.statusFromCompile ? state.statusText : '';
  const problem = laterError || state.compileProblem || (state.statusKind === 'error' ? state.statusText : '');
  const status = failure ? 'Save failed' : state.cooldownActive ? state.recompileLabel
    : problem || (state.saving ? 'Saving' : state.activeProject ? 'Saved' : state.statusText);

  return (
    <header className="topbar">
      <span className="cv-mark" aria-label="cv" role="img" />
      <nav className="phone-views" aria-label="Workspace">
        {views.map((name) => (
          <button key={name} type="button" className="plain" aria-pressed={view === name}
            onClick={() => onView(name)}>{name}</button>
        ))}
      </nav>
      <ProjectMenu onAction={onAction} onView={onView} />
      <div className="bar-status" data-retrying={state.cooldownActive} data-notice={Boolean(state.notice)}>
        {failure || problem || state.cooldownActive ? (
          <>
            <span className={failure || problem ? 'failure' : ''} title={state.saveError || status}>
              {failure || problem ? <span aria-hidden="true">⚠ </span> : null}
              {status}
            </span>
            {failure && state.cooldownActive && <span>{state.recompileLabel}</span>}
            {problem && !failure && !state.cooldownActive && state.saving && <span>Saving</span>}
            {state.notice && <span className="bar-notice" title={state.notice}>{state.notice}</span>}
          </>
        ) : state.notice ? (
          <span className="bar-notice" title={state.notice}>{state.notice}</span>
        ) : (
          <span title={status}>
            {status === 'Saved' ? <span aria-hidden="true">✓ </span> : null}
            {status}
          </span>
        )}
      </div>
      {!state.ready && state.statusKind === 'error' && (
        <button className="btn retry-storage" type="button" onClick={() => void store.init()}>Retry storage</button>
      )}
      <button className="btn" id="pdf-download-btn" type="button" disabled={!state.hasCompiledOnce}
        onClick={() => store.views.preview?.downloadCurrentPdf()}>Download PDF</button>
      <button className="btn btn-primary" id="recompile-btn" type="button" title="Save & compile (Ctrl+S)"
        disabled={!state.activeProject || state.compiling || state.cooldownActive}
        onClick={() => void store.compile.trigger()}>{state.recompileLabel}</button>
      <ThemeButton />
      <a className="home-link" href="https://enesoglu.com">enesoglu</a>
      <span className={`status-msg ${failure ? 'error' : state.liveKind}`} id="status-msg" role="status">
        {failure
          ? (state.notice
              ? <span key={state.liveId}>{`${state.notice} · ${state.saveError}`}</span>
              : <span key={state.liveId}>{state.saveError}</span>)
          : (state.liveText ? <span key={state.liveId}>{state.liveText}</span> : null)}
      </span>
    </header>
  );
}
