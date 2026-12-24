import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LatexEditor } from '../editor';
import { ErrorPanel } from '../errorPanel';
import { totalProjectBytes } from '../storage';
import { formatBytes } from '../validation';
import { AssetViewer } from './AssetViewer';
import { useEditorState, useStore } from './useStore';

/**
 * Center pane. The CodeMirror editor and the error panel are imperative
 * modules: created once per mount in effects, destroyed on cleanup, and
 * registered on the store so actions can drive them. React owns only the
 * pane chrome, the visibility toggle and the asset viewer.
 */
export function EditorPane() {
  const store = useStore();
  const state = useEditorState();
  const editorHostRef = useRef<HTMLDivElement>(null);
  const errorPanelRef = useRef<HTMLDivElement>(null);
  const [logDetails, setLogDetails] = useState<HTMLElement | null>(null);

  const project = state.activeProject;
  const activeFile = project?.files.find((f) => f.path === state.activeFilePath);
  const isBinary = activeFile?.kind === 'binary';

  useEffect(() => {
    const editor = new LatexEditor({
      parent: editorHostRef.current!,
      onChange: (content) => store.updateActiveFileText(content),
      onSave: () => store.compile.saveShortcut(),
    });
    store.views.editor = editor;
    return () => {
      store.views.editor = null;
      editor.destroy();
    };
  }, [store]);

  useEffect(() => {
    const panel = new ErrorPanel({
      rootEl: errorPanelRef.current!,
      onJumpToLine: (line) => store.jumpToLine(line),
    });
    store.views.errors = panel;
    setLogDetails(panel.logDetails);
    return () => {
      store.views.errors = null;
    };
  }, [store]);

  return (
    <section className="pane pane-editor" id="pane-editor">
      <div className="editor-header">
        <span id="active-file-label">{state.activeFilePath ?? 'Editor'}</span>
        <span className="sr-only" id="editor-hint">
          {state.saveError ? 'Unsaved changes · Ctrl+S to retry' : 'Saved locally in browser · Ctrl+S to compile'}
        </span>
      </div>
      <div
        className={isBinary ? 'editor-host hidden' : 'editor-host'}
        id="editor-host"
        ref={editorHostRef}
      ></div>
      <div className={isBinary ? 'asset-viewer' : 'asset-viewer hidden'} id="asset-viewer">
        {isBinary && activeFile ? <AssetViewer file={activeFile} /> : null}
      </div>
      <div id="error-panel" ref={errorPanelRef}></div>
      {logDetails && createPortal(
        <>
          <span id="compile-meta">{state.compileMetaText}</span>
          <span id="page-warning" hidden={!state.pageWarning}>CV is more than one page</span>
          <span id="project-size-label">{project && `${formatBytes(totalProjectBytes(project))} / 10 MB`}</span>
        </>,
        logDetails,
      )}
    </section>
  );
}
