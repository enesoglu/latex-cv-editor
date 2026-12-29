import { say, t } from '../i18n';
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
  const statusText = say(state.statusText);
  const notice = say(state.notice);
  const laterError = state.statusKind === 'error' && !state.statusFromCompile ? statusText : '';
  const problem = laterError || say(state.compileProblem?.message ?? '') || (state.statusKind === 'error' ? statusText : '');
  const saved = !state.saving && Boolean(state.activeProject);
  const status = failure ? t('bar.saveFailed') : state.cooldownActive ? state.recompileLabel
    : problem || (state.saving ? t('bar.saving') : saved ? t('bar.saved') : statusText);
  const pdf = state.shownPdf;
  const stalePdf = pdf && (state.compileProblem
    || (state.activeProject && isOutdated(pdf.source, state.activeProject)));

  return (
    <header className="topbar">
      <span className="cv-mark" aria-label="cv" role="img" />
      <nav className="phone-views" aria-label={t('view.nav')}>
        {views.map((name) => (
          <button key={name} type="button" className="plain" aria-pressed={view === name}
            onClick={() => onView(name)}>{t(`view.${name}`)}</button>
        ))}
      </nav>
      <ProjectMenu onAction={onAction} onView={onView} />
      <div className="bar-status" data-retrying={state.cooldownActive} data-notice={Boolean(state.notice)}>
        {failure || problem || state.cooldownActive ? (
          <>
            <span className={failure || problem ? 'failure' : ''} title={say(state.saveError) || status}>
              {failure || problem ? <span aria-hidden="true">⚠ </span> : null}
              {status}
            </span>
            {(failure || state.cooldownActive) && laterError &&
              <span className="failure bar-problem" title={laterError}>{laterError}</span>}
            {failure && state.cooldownActive && <span>{state.recompileLabel}</span>}
            {problem && !failure && !state.cooldownActive && state.saving && <span>{t('bar.saving')}</span>}
            {state.notice && <span className="bar-notice" title={notice}>{notice}</span>}
          </>
        ) : state.notice ? (
          <span className="bar-notice" title={notice}>{notice}</span>
        ) : (
          <span title={status}>
            {saved ? <span aria-hidden="true">✓ </span> : null}
            {status}
          </span>
        )}
      </div>
      {!state.ready && state.statusKind === 'error' && (
        <button className="btn retry-storage" type="button" onClick={() => void store.init()}>{t('bar.retryStorage')}</button>
      )}
      <button className="btn" id="pdf-download-btn" type="button" disabled={!pdf}
        onClick={() => {
          if (!pdf) return;
          const download = () => downloadPdf(pdf.bytes, pdf.filename);
          if (!stalePdf) return download();
          onAction({
            title: t('bar.downloadLast'),
            name: pdf.filename,
            message: t('dialog.lastPdf'),
            run: download,
          });
        }}>{stalePdf ? t('bar.downloadLast') : t('bar.download')}</button>
      <button className="btn btn-primary" id="recompile-btn" type="button" title={t('bar.compileHint')}
        disabled={!state.activeProject || state.compiling || state.cooldownActive}
        onClick={() => void store.compile.trigger()}>{state.recompileLabel}</button>
      <ThemeButton />
      <a className="home-link" href="https://enesoglu.com">enesoglu</a>
      <span className={`status-msg ${failure ? 'error' : state.liveKind}`} id="status-msg" role="status" aria-atomic="false">
        {state.liveText && <span key={`status-${state.liveId}`}>{say(state.liveText)}</span>}
        {state.liveNoticeId !== null && <span key={`notice-${state.liveNoticeId}`}>{notice}</span>}
        {state.saveError && <span>{say(state.saveError)}</span>}
      </span>
    </header>
  );
}
