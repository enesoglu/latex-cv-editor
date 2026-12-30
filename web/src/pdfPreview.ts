import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { t } from './i18n';
import { reasonOf } from './messages';
import { readPreference, savePreference } from './preference';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const STORAGE_ZOOM_KEY = 'latex-cv-editor:pdfZoom';
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3.0;
const ZOOM_STEP = 0.2;

type ZoomMode = 'fit' | number;

interface Layout {
  zoom: ZoomMode;
  fitWidth: number;
}

interface PendingDocument {
  task: pdfjsLib.PDFDocumentLoadingTask;
  pageWidth: number;
  cancel: () => void;
}

interface PreviewDocument {
  task: pdfjsLib.PDFDocumentLoadingTask;
  doc: pdfjsLib.PDFDocumentProxy;
  pageWidth: number;
  layout: Layout;
}

export class PdfPreview {
  private container: HTMLElement;
  private scrollEl: HTMLElement;
  private pagesEl: HTMLElement;
  private messageEl: HTMLElement;
  private zoomLabelEl: HTMLElement;
  private metaEl: HTMLElement;
  private onZoomChange?: (label: string) => void;
  readonly warningSlot: HTMLElement;

  private zoomMode: ZoomMode = 'fit';
  private displayed: PreviewDocument | null = null;
  private pending: PendingDocument | null = null;
  private renderSeq = 0;
  private meta: 'pdf.ready' | 'pdf.error' = 'pdf.ready';
  private emptyMessage = '';
  private resizeTimer: number | null = null;
  private resizeObserver: ResizeObserver;

  constructor(paneEl: HTMLElement, onZoomChange?: (label: string) => void) {
    this.container = paneEl;
    this.onZoomChange = onZoomChange;
    this.zoomMode = loadSavedZoom();

    this.container.innerHTML = `
      <div class="pane-header pdf-header">
        <div class="pdf-controls">
          <button class="plain" id="pdf-zoom-out" type="button">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M1 8h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            </svg>
          </button>
          <button class="plain pdf-zoom-label" id="pdf-zoom-fit" type="button"><span id="pdf-zoom-label"></span></button>
          <button class="plain" id="pdf-zoom-in" type="button">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M1 8h14M8 1v14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            </svg>
          </button>
        </div>
      </div>
      <div class="pdf-warning-slot"></div>
      <div class="pdf-scroll" id="pdf-scroll">
        <div class="preview-placeholder" id="pdf-message"></div>
        <div class="pdf-pages" id="pdf-pages"></div>
        <div class="pdf-meta" id="preview-meta"></div>
      </div>
    `;

    this.warningSlot = this.container.querySelector('.pdf-warning-slot')!;
    this.scrollEl = this.container.querySelector('#pdf-scroll')!;
    this.pagesEl = this.container.querySelector('#pdf-pages')!;
    this.messageEl = this.container.querySelector('#pdf-message')!;
    this.zoomLabelEl = this.container.querySelector('#pdf-zoom-label')!;
    this.metaEl = this.container.querySelector('#preview-meta')!;

    this.container.querySelector('#pdf-zoom-out')!.addEventListener('click', () => {
      this.zoomOut();
    });
    this.container.querySelector('#pdf-zoom-in')!.addEventListener('click', () => {
      this.zoomIn();
    });
    this.container.querySelector('#pdf-zoom-fit')!.addEventListener('click', () => {
      this.fit();
    });
    this.scrollEl.addEventListener('scroll', () => this.updatePageLabel());

    this.refreshLanguage();

    this.resizeObserver = new ResizeObserver(() => {
      if (!this.displayed || this.pending || !this.scrollEl.clientWidth || this.zoomMode !== 'fit') return;
      if (!this.displayed.layout.fitWidth) {
        void this.redraw();
        return;
      }
      if (this.resizeTimer !== null) {
        window.clearTimeout(this.resizeTimer);
      }
      this.resizeTimer = window.setTimeout(() => {
        this.resizeTimer = null;
        void this.redraw();
      }, 120);
    });
    this.resizeObserver.observe(this.scrollEl);
  }

  async renderBytes(bytes: Uint8Array, preserveScroll: boolean, accept: () => void): Promise<void> {
    const seq = ++this.renderSeq;
    if (!this.displayed) this.showMessage(t('pdf.rendering'));

    let pending: PendingDocument | undefined;
    try {
      const task = pdfjsLib.getDocument({ data: new Uint8Array(bytes) });
      // Destroying a PDF.js task can leave its document promise unsettled.
      const controller = new AbortController();
      const cancelled = new Promise<null>((resolve) => {
        controller.signal.addEventListener('abort', () => resolve(null), { once: true });
      });
      pending = { task, pageWidth: 0, cancel: () => controller.abort() };
      this.pending = pending;
      const doc = await Promise.race([task.promise, cancelled]);
      if (!doc || seq !== this.renderSeq) return;
      const firstPage = await Promise.race([doc.getPage(1), cancelled]);
      if (!firstPage) return;
      pending.pageWidth = firstPage.getViewport({ scale: 1 }).width;
      while (seq === this.renderSeq) {
        const layout = this.getLayout();
        const pages = await Promise.race([this.renderPages(doc, seq, layout), cancelled]);
        if (!pages || seq !== this.renderSeq) return;
        // A zoom or resize during rendering changes the layout, not the candidate.
        if (!sameLayout(layout, this.getLayout())) continue;

        const previous = this.displayed;
        this.displayed = { task, doc, pageWidth: pending.pageWidth, layout };
        this.showPages(pages, layout, seq, preserveScroll);
        accept();
        disposeTask(previous?.task);
        return;
      }
    } catch (err) {
      if (seq !== this.renderSeq) return;
      if (!this.displayed) {
        this.showMeta('pdf.error');
        this.showMessage(t('pdf.renderFailed', { reason: reasonOf(err) }));
      }
      throw err;
    } finally {
      if (pending && this.pending === pending) {
        this.pending = null;
        if (this.displayed?.task !== pending.task) {
          disposeTask(pending.task);
          void this.redraw();
        }
      }
    }
  }

  refreshLanguage(): void {
    for (const [id, key] of [['out', 'pdf.zoomOut'], ['fit', 'pdf.fitWidth'], ['in', 'pdf.zoomIn']] as const) {
      this.container.querySelector(`#pdf-zoom-${id}`)!.setAttribute('aria-label', t(key));
    }
    this.updateZoomLabel();
    this.showMeta(this.meta);
    this.updatePageLabel();
  }

  private showMeta(meta: typeof this.meta): void {
    this.meta = meta;
    this.metaEl.textContent = t(meta);
  }

  zoomOut(): void { this.stepZoom(-ZOOM_STEP); }
  zoomIn(): void { this.stepZoom(ZOOM_STEP); }
  fit(): void { this.setZoom('fit'); }

  /** Text for the pane while it has no PDF. */
  setEmptyMessage(message: string): void {
    this.emptyMessage = message;
    if (!this.displayed && !this.pending) this.showMessage(message);
  }

  clear(): void {
    this.disposeDocuments();
    this.pagesEl.replaceChildren();
    this.showMessage(this.emptyMessage);
    this.showMeta('pdf.ready');
  }

  destroy(): void {
    this.resizeObserver.disconnect();
    if (this.resizeTimer !== null) {
      window.clearTimeout(this.resizeTimer);
    }
    this.disposeDocuments();
  }

  private disposeDocuments(): void {
    this.renderSeq++;
    this.pending?.cancel();
    disposeTask(this.pending?.task);
    if (this.displayed?.task !== this.pending?.task) disposeTask(this.displayed?.task);
    this.pending = null;
    this.displayed = null;
  }

  private stepZoom(delta: number): void {
    const pageWidth = this.displayed?.pageWidth ?? this.pending?.pageWidth ?? 0;
    const base = this.zoomMode === 'fit' ? fitScale(pageWidth, this.fitWidth()) : this.zoomMode;
    const next = clamp(Math.round((base + delta) * 100) / 100, MIN_ZOOM, MAX_ZOOM);
    this.setZoom(next);
  }

  private fitWidth(): number {
    if (!this.scrollEl.clientWidth) return 0;
    const padding = parseFloat(getComputedStyle(this.scrollEl).paddingInlineStart);
    return Math.max(this.scrollEl.clientWidth - 2 * padding, 1);
  }

  private getLayout(): Layout {
    return { zoom: this.zoomMode, fitWidth: this.zoomMode === 'fit' ? this.fitWidth() : 0 };
  }

  private setZoom(mode: ZoomMode): void {
    this.zoomMode = mode;
    saveZoom(mode);
    this.updateZoomLabel();
    void this.redraw();
  }

  private updateZoomLabel(): void {
    const label = this.zoomMode === 'fit' ? t('pdf.fit') : t('pdf.percent', { value: Math.round(this.zoomMode * 100) });
    this.zoomLabelEl.textContent = label;
    this.onZoomChange?.(label);
  }

  private showMessage(text: string): void {
    this.messageEl.textContent = text;
    this.messageEl.classList.remove('hidden');
  }

  private hideMessage(): void {
    this.messageEl.classList.add('hidden');
  }

  private updatePageLabel(): void {
    const pages = this.pagesEl.children;
    if (pages.length === 0) return;
    const edge = this.scrollEl.getBoundingClientRect().top;
    let current = 1;
    while (current < pages.length && pages[current - 1].getBoundingClientRect().bottom <= edge) current++;
    const label = t('pdf.page', { page: current, count: pages.length });
    if (this.metaEl.textContent !== label) this.metaEl.textContent = label;
  }

  private async redraw(): Promise<void> {
    const displayed = this.displayed;
    if (!displayed || this.pending || !this.scrollEl.clientWidth) return;
    const layout = this.getLayout();
    const seq = ++this.renderSeq;
    if (sameLayout(layout, displayed.layout)) return;
    try {
      const pages = await this.renderPages(displayed.doc, seq, layout);
      if (!pages) return;
      displayed.layout = layout;
      this.showPages(pages, layout, seq, true);
    } catch (err) {
      if (seq === this.renderSeq) {
        this.showMessage(t('pdf.renderFailed', { reason: reasonOf(err) }));
      }
    }
  }

  private async renderPages(
    doc: pdfjsLib.PDFDocumentProxy,
    seq: number,
    layout: Layout,
  ): Promise<DocumentFragment | undefined> {
    const dpr = Math.max(window.devicePixelRatio || 1, 1);
    const fragment = document.createDocumentFragment();
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      if (seq !== this.renderSeq) return;

      const baseViewport = page.getViewport({ scale: 1 });
      const scale = layout.zoom === 'fit' ? fitScale(baseViewport.width, layout.fitWidth) : layout.zoom;

      const cssViewport = page.getViewport({ scale });
      const renderViewport = page.getViewport({ scale: scale * dpr });

      const wrap = document.createElement('div');
      wrap.className = 'pdf-page-wrap';
      wrap.style.width = `${Math.floor(cssViewport.width)}px`;
      wrap.style.height = `${Math.floor(cssViewport.height)}px`;

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(renderViewport.width));
      canvas.height = Math.max(1, Math.floor(renderViewport.height));
      canvas.style.width = `${Math.floor(cssViewport.width)}px`;
      canvas.style.height = `${Math.floor(cssViewport.height)}px`;

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Could not get 2D canvas context');
      }

      await page.render({ canvas, canvasContext: ctx, viewport: renderViewport }).promise;
      if (seq !== this.renderSeq) return;

      wrap.appendChild(canvas);
      fragment.appendChild(wrap);
    }

    return fragment;
  }

  private showPages(pages: DocumentFragment, layout: Layout, seq: number, preserveScroll: boolean): void {
    // A hidden fit-width pane has no width yet. Its document has already rendered
    // successfully and will be drawn at the actual width when the pane opens.
    if (layout.zoom === 'fit' && !layout.fitWidth) {
      this.pagesEl.replaceChildren();
      this.showMeta('pdf.ready');
      return;
    }
    const prevTop = preserveScroll ? this.scrollEl.scrollTop : 0;
    const prevLeft = preserveScroll ? this.scrollEl.scrollLeft : 0;
    this.hideMessage();
    this.pagesEl.replaceChildren(pages);
    this.scrollEl.scrollTop = prevTop;
    this.scrollEl.scrollLeft = prevLeft;
    this.updatePageLabel();
    window.requestAnimationFrame(() => {
      if (seq === this.renderSeq) {
        this.scrollEl.scrollTop = prevTop;
        this.scrollEl.scrollLeft = prevLeft;
      }
    });
  }
}

export function downloadPdf(bytes: Uint8Array, filename: string): void {
  const copy = new Uint8Array(bytes);
  const blob = new Blob([copy.buffer], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function disposeTask(task?: pdfjsLib.PDFDocumentLoadingTask | null): void {
  // PDF.js owns the document and worker; destruction can reject on a failed load.
  void task?.destroy().catch(() => {});
}

function sameLayout(a: Layout, b: Layout): boolean {
  return a.zoom === b.zoom && a.fitWidth === b.fitWidth;
}

function fitScale(pageWidth: number, width: number): number {
  return pageWidth && width ? Math.min(width / pageWidth, MAX_ZOOM) : 1;
}

function loadSavedZoom(): ZoomMode {
  const raw = readPreference(STORAGE_ZOOM_KEY);
  if (!raw || raw === 'fit') return 'fit';
  const num = Number(raw);
  if (Number.isFinite(num) && num >= MIN_ZOOM && num <= MAX_ZOOM) {
    return num;
  }
  return 'fit';
}

function saveZoom(mode: ZoomMode): void {
  savePreference(STORAGE_ZOOM_KEY, mode === 'fit' ? 'fit' : String(mode));
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}
