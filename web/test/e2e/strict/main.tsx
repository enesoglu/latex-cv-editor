/**
 * StrictMode harness. This entry is built in development mode (React's dev
 * build, where StrictMode double-invokes effects) and served under /strict/
 * by the e2e preview server. It mounts the real EditorApp in <StrictMode> and
 * exposes counters on window.__e2e so the suite can verify that CodeMirror
 * and PDF.js are created once per live mount and destroyed on unmount:
 *
 * - created counters: DOM insertions of .cm-editor / #pdf-scroll (one per
 *   construction of LatexEditor / PdfPreview)
 * - destroyed counters: patched LatexEditor.prototype.destroy /
 *   PdfPreview.prototype.destroy
 * - unmount()/remount(): drive the root lifecycle from the test
 */
import '../../../src/styles.css';
import { StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorApp } from '../../../src/components/EditorApp';
import { LatexEditor } from '../../../src/editor';
import { PdfPreview } from '../../../src/pdfPreview';

interface E2eHarness {
  created: { editor: number; preview: number };
  destroyed: { editor: number; preview: number };
  unmount: () => void;
  remount: () => void;
}

const harness: E2eHarness = {
  created: { editor: 0, preview: 0 },
  destroyed: { editor: 0, preview: 0 },
  unmount: () => {},
  remount: () => {},
};
(window as unknown as { __e2e: E2eHarness }).__e2e = harness;

const originalEditorDestroy = LatexEditor.prototype.destroy;
LatexEditor.prototype.destroy = function (this: LatexEditor) {
  harness.destroyed.editor++;
  return originalEditorDestroy.call(this);
};

const originalPreviewDestroy = PdfPreview.prototype.destroy;
PdfPreview.prototype.destroy = function (this: PdfPreview) {
  harness.destroyed.preview++;
  return originalPreviewDestroy.call(this);
};

const creationObserver = new MutationObserver((records) => {
  for (const record of records) {
    for (const node of record.addedNodes) {
      if (!(node instanceof HTMLElement)) continue;
      if (node.classList.contains('cm-editor')) harness.created.editor++;
      if (node.id === 'pdf-scroll') harness.created.preview++;
    }
  }
});
creationObserver.observe(document.documentElement, { childList: true, subtree: true });

const host = document.getElementById('app');
if (!host) {
  throw new Error('Missing #app element');
}

let root: Root | null = null;

function mount(): void {
  root = createRoot(host);
  root.render(
    <StrictMode>
      <EditorApp />
    </StrictMode>,
  );
}

harness.remount = mount;
harness.unmount = () => {
  root?.unmount();
  root = null;
};

mount();
