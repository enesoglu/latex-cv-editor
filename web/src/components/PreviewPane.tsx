import { useEffect, useRef } from 'react';
import { PdfPreview } from '../pdfPreview';
import { useStore } from './useStore';

/**
 * Right pane. PDF.js preview is an imperative module: one PdfPreview per
 * mount, destroyed on cleanup (observer disconnected, document disposed), so
 * StrictMode's remount leaves exactly one live instance.
 */
export function PreviewPane() {
  const store = useStore();
  const paneRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const preview = new PdfPreview(paneRef.current!);
    store.views.preview = preview;
    return () => {
      store.views.preview = null;
      preview.destroy();
    };
  }, [store]);

  return <section className="pane pane-preview" id="pane-preview" ref={paneRef} />;
}
