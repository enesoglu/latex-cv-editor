import { useEditorState, useStore } from './useStore';
import { ThemeButton } from './ThemeButton';
import { ProjectMenu } from './ProjectMenu';
import type { EditAction } from './ActionDialog';
import { downloadPdf } from '../pdfPreview';
import { isOutdated } from '../state/updates';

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
  const problem = laterError || state.compileProblem?.message || (state.statusKind === 'error' ? state.statusText : '');
  const status = failure ? 'Save failed' : state.cooldownActive ? state.recompileLabel
    : problem || (state.saving ? 'Saving' : state.activeProject ? 'Saved' : state.statusText);
  const pdf = state.shownPdf;
  const stalePdf = pdf && (state.compileProblem
    || (state.activeProject && isOutdated(pdf.source, state.activeProject)));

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
            {(failure || state.cooldownActive) && laterError &&
              <span className="failure bar-problem" title={laterError}>{laterError}</span>}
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
      <button className="btn" id="pdf-download-btn" type="button" disabled={!pdf}
        onClick={() => {
          if (!pdf) return;
          const download = () => downloadPdf(pdf.bytes, pdf.filename);
          if (!stalePdf) return download();
          onAction({
            title: 'Download last working PDF',
            name: pdf.filename,
            message: 'This PDF is from the last compile that worked. It may not match your current source.',
            run: download,
          });
        }}>{stalePdf ? 'Download last working PDF' : 'Download PDF'}</button>
      <button className="btn btn-primary" id="recompile-btn" type="button" title="Save & compile (Ctrl+S)"
        disabled={!state.activeProject || state.compiling || state.cooldownActive}
        onClick={() => void store.compile.trigger()}>{state.recompileLabel}</button>
      <ThemeButton />
      <a className="home-link" href="https://enesoglu.com">enesoglu</a>
      <span className={`status-msg ${failure ? 'error' : state.liveKind}`} id="status-msg" role="status" aria-atomic="false">
        {state.liveText && <span key={`status-${state.liveId}`}>{state.liveText}</span>}
        {state.liveNoticeId !== null && <span key={`notice-${state.liveNoticeId}`}>{state.notice}</span>}
        {state.saveError && <span>{state.saveError}</span>}
      </span>
    </header>
  );
}
