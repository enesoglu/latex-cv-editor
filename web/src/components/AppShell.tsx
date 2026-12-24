import { useEffect, useState } from 'react';
import { initSplitters } from '../splitters';
import { EditorPane } from './EditorPane';
import { FilesPane } from './FilesPane';
import { PreviewPane } from './PreviewPane';
import { ActionDialog, type EditAction } from './ActionDialog';
import { TemplateModal } from './TemplateModal';
import { Topbar, type PhoneView } from './Topbar';

/** Keep all three pane instances mounted when switching phone views. */
export function AppShell() {
  const [view, setView] = useState<PhoneView>('Code');
  const [action, setAction] = useState<EditAction | null>(null);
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
    <div className="app-shell" data-view={view}>
      <Topbar view={view} onView={setView} onAction={setAction} />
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
