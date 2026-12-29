import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getLanguage, say, t } from '../i18n';
import { PdfPreview } from '../pdfPreview';
import { isOutdated } from '../state/updates';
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

  const language = getLanguage();
  const { activeProject, compiling, compileProblem, shownPdf } = state;
  useEffect(() => {
    store.views.preview?.setEmptyMessage(
      compiling ? t('pdf.waiting')
        : compileProblem?.details ? t('pdf.hasError')
        : compileProblem ? t('pdf.none', { reason: say(compileProblem.message) })
        : t('pdf.start'),
    );
  }, [store, compiling, compileProblem, language]);

  const outdated = shownPdf && activeProject && isOutdated(shownPdf.source, activeProject);

  return (
    <section className="pane pane-preview" id="pane-preview" ref={paneRef}>
      {warningSlot && createPortal(
        <>
          <p className="page-warning" id="pdf-outdated" hidden={!outdated}>
            {t('pdf.outdated')}
          </p>
          <p className="page-warning" id="page-warning" hidden={!shownPdf?.pageWarning}>
            <span aria-hidden="true">⚠ </span>{t('pdf.long')}
          </p>
        </>,
        warningSlot,
      )}
    </section>
  );
}
