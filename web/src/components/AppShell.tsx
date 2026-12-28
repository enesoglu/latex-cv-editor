import { useEffect } from 'react';
import { initSplitters } from '../splitters';
import { EditorPane } from './EditorPane';
import { FilesPane } from './FilesPane';
import { PreviewPane } from './PreviewPane';
import { StatusBar } from './StatusBar';
import { TemplateModal } from './TemplateModal';
import { Topbar } from './Topbar';

/** The whole editor layout: top bar, three panes with splitters, status bar. */
export function AppShell() {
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
    <div className="app-shell">
      <Topbar />
      <main className="workspace" id="workspace">
        <FilesPane />
        <div className="splitter" id="splitter-left" role="separator" aria-orientation="vertical"></div>
        <EditorPane />
        <div className="splitter" id="splitter-right" role="separator" aria-orientation="vertical"></div>
        <PreviewPane />
      </main>
      <StatusBar />
      <TemplateModal />
    </div>
  );
}