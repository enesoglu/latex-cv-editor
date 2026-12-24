import { useEffect, useState } from 'react';
import { initSplitters } from '../splitters';
import { EditorPane } from './EditorPane';
import { FilesPane } from './FilesPane';
import { PreviewPane } from './PreviewPane';
import { ActionDialog, type EditAction } from './ActionDialog';
import { TemplateModal } from './TemplateModal';
import { Topbar, type PhoneView } from './Topbar';
import { useEditorState, useStore } from './useStore';

/** Keep all three pane instances mounted when switching phone views. */
export function AppShell() {
  const store = useStore();
  const state = useEditorState();
  const [view, setView] = useState<PhoneView>('Code');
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
        <div className="save-warning" id="save-warning">
          <span className="failure"><span aria-hidden="true">⚠ </span>Unsaved changes</span>
          <span className="save-warning-hint">Could not save in browser. Press Ctrl+S or try again.</span>
          <button className="plain save-retry-btn" id="retry-save-btn" type="button"
            onClick={() => void store.flushPendingSave()}>
            Try again
          </button>
        </div>
      )}
      <main className="workspace" id="workspace">
        <FilesPane onAction={setAction} onCode={() => setView('Code')} />
        <div className="splitter" id="splitter-left" role="separator" aria-label="Resize files" aria-orientation="vertical" tabIndex={0}></div>
        <EditorPane />
        <div className="splitter" id="splitter-right" role="separator" aria-label="Resize PDF" aria-orientation="vertical" tabIndex={0}></div>
        <PreviewPane />
      </main>
      <TemplateModal />
      {action && <ActionDialog action={action} close={() => setAction(null)} />}
    </div>
  );
}
