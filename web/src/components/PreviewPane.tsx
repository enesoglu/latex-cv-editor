import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PdfPreview } from '../pdfPreview';
import { useEditorState, useStore } from './useStore';

/**
 * Right pane. PDF.js preview is an imperative module: one PdfPreview per
 * mount, destroyed on cleanup (observer disconnected, document disposed), so
 * StrictMode's remount leaves exactly one live instance.
 */
export function PreviewPane() {
  const store = useStore();
  const state = useEditorState();
  const paneRef = useRef<HTMLElement>(null);
  const [warningSlot, setWarningSlot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const preview = new PdfPreview(paneRef.current!, (zoomLabel) => store.setZoomLabel(zoomLabel));
    store.views.preview = preview;
    setWarningSlot(preview.warningSlot);
    return () => {
      store.views.preview = null;
      preview.destroy();
    };
  }, [store]);

  const { activeProject, compiling, compileProblem, shownPdf } = state;
  useEffect(() => {
    store.views.preview?.setEmptyMessage(
      compiling ? 'Compiling your CV...'
        : compileProblem?.details ? 'Your CV has an error, so there is no PDF yet. Fix it and click Recompile.'
        : compileProblem ? `There is no PDF yet. ${compileProblem.message}`
        : 'Press Ctrl+S or click Recompile to generate a PDF.',
    );
  }, [store, compiling, compileProblem]);

  const outdated = shownPdf && activeProject && (
    shownPdf.source.files !== activeProject.files
    || shownPdf.source.engine !== activeProject.engine
    || shownPdf.source.mainFile !== activeProject.mainFile
  );

  return (
    <section className="pane pane-preview" id="pane-preview" ref={paneRef}>
      {warningSlot && createPortal(
        <>
          <p className="page-warning" id="pdf-outdated" hidden={!outdated}>
            PDF is out of date
          </p>
          <p className="page-warning" id="page-warning" hidden={!shownPdf?.pageWarning}>
            <span aria-hidden="true">⚠ </span>CV is more than one page
          </p>
        </>,
        warningSlot,
      )}
    </section>
  );
}
