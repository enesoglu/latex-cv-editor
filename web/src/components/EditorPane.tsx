import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LatexEditor } from '../editor';
import { ErrorPanel } from '../errorPanel';
import { findPercentCuts, printsPercent } from '../latex';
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
  const percentCuts = useMemo(
    () => {
      const files = project?.files ?? [];
      if (printsPercent(files.find((file) => file.path === project?.mainFile)?.text ?? '')) return [];
      return files.flatMap((file) => file.path.toLowerCase().endsWith('.tex')
        ? findPercentCuts(file.text ?? '').map((line) =>
          `${file.path === project?.mainFile ? '' : `${file.path}: `}Text after % on line ${line} will not appear. Write \\% instead.`)
        : []);
    },
    [project?.files, project?.mainFile],
  );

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
      onJumpToLine: (line, file) => store.jumpToLine(line, file),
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
      <p className="page-warning" id="percent-warning" hidden={!percentCuts.length}>
        <span aria-hidden="true">⚠ </span>{percentCuts[0]}
        {percentCuts.length > 1 && ` (${percentCuts.length - 1} more)`}
      </p>
      <div id="error-panel" ref={errorPanelRef}></div>
      {logDetails && createPortal(
        <span id="compile-meta">{(state.compileProblem ?? state.shownPdf)?.details}</span>,
        logDetails,
      )}
    </section>
  );
}
