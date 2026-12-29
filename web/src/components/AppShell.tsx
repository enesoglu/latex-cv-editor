import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { initSplitters } from '../splitters';
import { EditorPane } from './EditorPane';
import { FilesPane } from './FilesPane';
import { PreviewPane } from './PreviewPane';
import { ActionDialog, type EditAction } from './ActionDialog';
import { TemplateModal } from './TemplateModal';
import { Topbar, type PhoneView } from './Topbar';
import { useEditorState, useStore } from './useStore';

function isVisibleFocusable(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if ('disabled' in el && (el as HTMLButtonElement).disabled) return false;
  return el.getClientRects().length > 0;
}

function focusControlInView(view: PhoneView): void {
  const candidates: Array<HTMLElement | null> =
    view === 'Files'
      ? [
          document.querySelector<HTMLElement>('#file-list .file-item.active'),
          document.querySelector<HTMLElement>('#file-list .file-item'),
          document.getElementById('file-menu-trigger'),
        ]
      : view === 'PDF'
        ? [
            document.getElementById('pdf-download-btn'),
            document.getElementById('pdf-zoom-fit'),
            document.querySelector<HTMLElement>('.phone-views button[aria-pressed="true"]'),
          ]
        : [
            document.querySelector<HTMLElement>('#asset-viewer:not(.hidden) button'),
            document.querySelector<HTMLElement>('#editor-host:not(.hidden) .cm-content'),
            document.getElementById('recompile-btn'),
          ];

  for (const el of candidates) {
    if (isVisibleFocusable(el)) {
      el.focus();
      return;
    }
  }
  const fallback = document.getElementById('project-menu-trigger');
  if (isVisibleFocusable(fallback)) fallback.focus();
}

function SaveWarning({ onRetry, viewRef }: {
  onRetry: () => void;
  viewRef: { current: PhoneView };
}) {
  const retryBtnRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    return () => {
      if (document.activeElement === retryBtnRef.current) {
        focusControlInView(viewRef.current);
      }
    };
  }, [viewRef]);

  return (
    <div className="save-warning" id="save-warning">
      <span className="failure"><span aria-hidden="true">⚠ </span>{t('save.unsaved')}</span>
      <span className="save-warning-hint">{t('save.hint')}</span>
      <button ref={retryBtnRef} className="plain save-retry-btn" id="retry-save-btn" type="button"
        onClick={onRetry}>
        {t('save.retry')}
      </button>
    </div>
  );
}

/** Keep all three pane instances mounted when switching phone views. */
export function AppShell() {
  const store = useStore();
  const state = useEditorState();
  const [view, setView] = useState<PhoneView>('Code');
  const viewRef = useRef<PhoneView>(view);
  viewRef.current = view;
  const [action, setAction] = useState<EditAction | null>(null);
  const hasSaveError = Boolean(state.saveError);
  useEffect(() => {
    const dispose = initSplitters({
      workspace: document.getElementById('workspace')!,
      leftPane: document.getElementById('pane-files')!,
      rightPane: document.getElementById('pane-preview')!,
      leftHandle: document.getElementById('splitter-left')!,
      rightHandle: document.getElementById('splitter-right')!,
    });
    return dispose;
  }, []);

  return (
    <div className="app-shell" data-view={view} data-save-error={hasSaveError || undefined}>
      <Topbar view={view} onView={setView} onAction={setAction} />
      {hasSaveError && (
        <SaveWarning onRetry={() => void store.flushPendingSave()} viewRef={viewRef} />
      )}
      <main className="workspace" id="workspace">
        <FilesPane onAction={setAction} onCode={() => setView('Code')} />
        <div className="splitter" id="splitter-left" role="separator" aria-label={t('pane.resizeFiles')} aria-orientation="vertical" tabIndex={0}></div>
        <EditorPane />
        <div className="splitter" id="splitter-right" role="separator" aria-label={t('pane.resizePdf')} aria-orientation="vertical" tabIndex={0}></div>
        <PreviewPane />
      </main>
      <TemplateModal />
      {action && <ActionDialog action={action} close={() => setAction(null)} />}
    </div>
  );
}
