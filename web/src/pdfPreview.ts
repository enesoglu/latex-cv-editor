import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { readPreference, savePreference } from './preference';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const STORAGE_ZOOM_KEY = 'latex-cv-editor:pdfZoom';
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3.0;
const ZOOM_STEP = 0.2;

type ZoomMode = 'fit' | number;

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
  private pageWidth = 0;
  /** A document arrived while the pane was hidden (phone); it renders when the pane shows. */
  private renderOnShow = false;
  private currentLoadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
  private currentDoc: pdfjsLib.PDFDocumentProxy | null = null;
  private currentPdfBytes: Uint8Array | null = null;
  private currentFilename = 'cv.pdf';
  private renderSeq = 0;
  private resizeTimer: number | null = null;
  private resizeObserver: ResizeObserver;

  constructor(paneEl: HTMLElement, onZoomChange?: (label: string) => void) {
    this.container = paneEl;
    this.onZoomChange = onZoomChange;
    this.zoomMode = loadSavedZoom();

    this.container.innerHTML = `
      <div class="pane-header pdf-header">
        <div class="pdf-controls">
          <button class="plain" id="pdf-zoom-out" aria-label="Zoom out" type="button">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M1 8h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            </svg>
          </button>
          <button class="plain pdf-zoom-label" id="pdf-zoom-fit" aria-label="Fit width" type="button"><span id="pdf-zoom-label">Fit</span></button>
          <button class="plain" id="pdf-zoom-in" aria-label="Zoom in" type="button">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M1 8h14M8 1v14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            </svg>
          </button>
        </div>
      </div>
      <div class="pdf-warning-slot"></div>
      <div class="pdf-scroll" id="pdf-scroll">
        <div class="preview-placeholder" id="pdf-message">Press Ctrl+S or click Recompile to generate a PDF.</div>
        <div class="pdf-pages" id="pdf-pages"></div>
        <div class="pdf-meta" id="preview-meta">Ready</div>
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

    this.updateZoomLabel();

    this.resizeObserver = new ResizeObserver(() => {
      if (!this.currentDoc || !this.scrollEl.clientWidth) return;
      if (this.renderOnShow) {
        void this.renderDocument(this.currentDoc, true);
        return;
      }
      if (this.zoomMode !== 'fit') return;
      if (this.resizeTimer !== null) {
        window.clearTimeout(this.resizeTimer);
      }
      this.resizeTimer = window.setTimeout(() => {
        this.resizeTimer = null;
        if (this.currentDoc) {
          void this.renderDocument(this.currentDoc, true);
        }
      }, 120);
    });
    this.resizeObserver.observe(this.scrollEl);
  }

  async renderBytes(bytes: Uint8Array, filename: string, preserveScroll: boolean): Promise<boolean> {
    const seq = ++this.renderSeq;
    this.disposeCurrentDoc();
    const prevTop = preserveScroll ? this.scrollEl.scrollTop : 0;
    const prevLeft = preserveScroll ? this.scrollEl.scrollLeft : 0;

    this.currentPdfBytes = new Uint8Array(bytes);
    this.currentFilename = filename.replace(/\.tex$/i, '') + '.pdf';

    if (!preserveScroll) {
      this.pagesEl.replaceChildren();
      this.showMessage('Rendering PDF...');
    }

    try {
      const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(bytes) });
      this.currentLoadingTask = loadingTask;
      const doc = await loadingTask.promise;
      if (seq !== this.renderSeq) return false;

      this.currentDoc = doc;

      await this.renderDocumentInternal(doc, seq, prevTop, prevLeft);
      return seq === this.renderSeq;
    } catch (err) {
      if (seq !== this.renderSeq) return false;
      this.disposeCurrentDoc();
      const msg = err instanceof Error ? err.message : String(err);
      this.pagesEl.replaceChildren();
      this.metaEl.textContent = 'Error';
      this.showMessage(`Failed to render PDF: ${msg}`);
      return false;
    }
  }

  hasPdf(): boolean {
    return this.currentPdfBytes !== null && this.currentPdfBytes.byteLength > 0;
  }

  zoomOut(): void { this.stepZoom(-ZOOM_STEP); }
  zoomIn(): void { this.stepZoom(ZOOM_STEP); }
  fit(): void { this.setZoom('fit'); }

  downloadCurrentPdf(): void {
    if (!this.currentPdfBytes) return;
    const copy = new Uint8Array(this.currentPdfBytes);
    const blob = new Blob([copy.buffer], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = this.currentFilename || 'cv.pdf';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  clear(message = 'Press Ctrl+S or click Recompile to generate a PDF.'): void {
    this.renderSeq++;
    this.currentPdfBytes = null;
    this.disposeCurrentDoc();
    this.pagesEl.replaceChildren();
    this.showMessage(message);
    this.metaEl.textContent = 'Ready';
  }

  destroy(): void {
    this.renderSeq++;
    this.resizeObserver.disconnect();
    if (this.resizeTimer !== null) {
      window.clearTimeout(this.resizeTimer);
    }
    this.disposeCurrentDoc();
  }

  private disposeCurrentDoc(): void {
    const task = this.currentLoadingTask;
    this.currentLoadingTask = null;
    this.currentDoc = null;
    // PDF.js owns the document and worker; destruction can reject on a failed load.
    void task?.destroy().catch(() => {});
  }

  private stepZoom(delta: number): void {
    const base = this.zoomMode === 'fit' ? this.fitScale(this.pageWidth) : this.zoomMode;
    const next = clamp(Math.round((base + delta) * 100) / 100, MIN_ZOOM, MAX_ZOOM);
    this.setZoom(next);
  }

  private fitScale(pageWidth: number): number {
    if (!pageWidth || !this.scrollEl.clientWidth) return 1;
    const padding = parseFloat(getComputedStyle(this.scrollEl).paddingInlineStart);
    return Math.min(Math.max(this.scrollEl.clientWidth - 2 * padding, 1) / pageWidth, MAX_ZOOM);
  }

  private setZoom(mode: ZoomMode): void {
    this.zoomMode = mode;
    saveZoom(mode);
    this.updateZoomLabel();
    if (this.currentDoc) {
      void this.renderDocument(this.currentDoc, true);
    }
  }

  private updateZoomLabel(): void {
    const label = this.zoomMode === 'fit' ? 'Fit' : `${Math.round(this.zoomMode * 100)}%`;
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
    const label = `Page ${current} of ${pages.length}`;
    if (this.metaEl.textContent !== label) this.metaEl.textContent = label;
  }

  private async renderDocument(doc: pdfjsLib.PDFDocumentProxy, preserveScroll: boolean): Promise<void> {
    const seq = ++this.renderSeq;
    const prevTop = preserveScroll ? this.scrollEl.scrollTop : 0;
    const prevLeft = preserveScroll ? this.scrollEl.scrollLeft : 0;
    try {
      await this.renderDocumentInternal(doc, seq, prevTop, prevLeft);
    } catch (err) {
      if (seq === this.renderSeq) {
        this.showMessage(`Failed to render PDF: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  private async renderDocumentInternal(
    doc: pdfjsLib.PDFDocumentProxy,
    seq: number,
    prevTop: number,
    prevLeft: number,
  ): Promise<void> {
    const numPages = doc.numPages;
    const dpr = Math.max(window.devicePixelRatio || 1, 1);
    const firstPage = await doc.getPage(1);
    if (seq !== this.renderSeq) return;
    this.pageWidth = firstPage.getViewport({ scale: 1 }).width;
    this.renderOnShow = !this.scrollEl.clientWidth;
    if (this.renderOnShow) return;

    const fragment = document.createDocumentFragment();
    for (let pageNum = 1; pageNum <= numPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      if (seq !== this.renderSeq) return;

      const baseViewport = page.getViewport({ scale: 1 });
      const scale = this.zoomMode === 'fit' ? this.fitScale(baseViewport.width) : this.zoomMode;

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

    if (seq !== this.renderSeq) return;
    this.hideMessage();
    this.pagesEl.replaceChildren(fragment);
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
