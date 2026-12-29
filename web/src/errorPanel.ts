import type { CompileResult } from './api';
import { say, t, type Text } from './i18n';
import { countErrors, latexHint, serverText } from './messages';

export interface ErrorPanelOptions {
  rootEl: HTMLElement;
  onJumpToLine: (line: number, file?: string) => void;
}

export class ErrorPanel {
  private rootEl: HTMLElement;
  private onJumpToLine: (line: number, file?: string) => void;
  private countBadgeEl: HTMLElement;
  private toggleLogBtn: HTMLButtonElement;
  private toggleCollapseBtn: HTMLButtonElement;
  private bodyEl: HTMLElement;
  private listEl: HTMLElement;
  private logEl: HTMLPreElement;
  private lastPreviewEl: HTMLElement;
  readonly logDetails: HTMLElement;

  private collapsed = true;
  private userChoseCollapse = false;
  private showFullLog = false;
  private lastLog: Text = '';
  private currentErrors: Array<{ file?: string; line: number; message: Text }> = [];
  private mainFile = '';
  private showLastPreview = false;

  constructor(opts: ErrorPanelOptions) {
    this.rootEl = opts.rootEl;
    this.onJumpToLine = opts.onJumpToLine;

    this.rootEl.className = 'error-panel collapsed';
    this.rootEl.innerHTML = `
      <div class="error-panel-header">
        <div class="error-panel-title">
          <span class="error-count-badge ok" id="error-count-badge"></span>
          <span class="log-details"></span>
        </div>
        <div class="error-panel-actions">
          <button class="btn btn-xs" id="toggle-full-log-btn" type="button" disabled></button>
          <button class="btn btn-xs" id="toggle-error-panel-btn" type="button" aria-controls="error-panel-body" aria-expanded="false"></button>
        </div>
      </div>
      <div class="error-panel-body hidden" id="error-panel-body">
        <div class="error-list" id="error-list"></div>
        <pre class="full-log-view hidden" id="full-log-view" lang="en"></pre>
        <p class="last-preview hidden"></p>
      </div>
    `;

    this.countBadgeEl = this.rootEl.querySelector('#error-count-badge')!;
    this.toggleLogBtn = this.rootEl.querySelector('#toggle-full-log-btn')!;
    this.toggleCollapseBtn = this.rootEl.querySelector('#toggle-error-panel-btn')!;
    this.bodyEl = this.rootEl.querySelector('#error-panel-body')!;
    this.listEl = this.rootEl.querySelector('#error-list')!;
    this.logEl = this.rootEl.querySelector('#full-log-view')!;
    this.lastPreviewEl = this.rootEl.querySelector('.last-preview')!;
    this.logDetails = this.rootEl.querySelector('.log-details')!;

    this.toggleLogBtn.addEventListener('click', () => {
      if (this.collapsed) {
        this.collapsed = false;
        this.showFullLog = true;
        this.userChoseCollapse = true;
      } else {
        this.showFullLog = !this.showFullLog;
      }
      this.render();
    });

    this.toggleCollapseBtn.addEventListener('click', () => {
      this.collapsed = !this.collapsed;
      this.userChoseCollapse = true;
      this.render();
    });

    this.render();
  }

  beginCompile(): void {
    this.userChoseCollapse = false;
  }

  updateFromCompile(res: CompileResult, hasPreview: boolean, mainFile: string): void {
    this.mainFile = mainFile;
    this.currentErrors = res.errors ?? [];
    this.lastLog = res.fullLog || res.logTail || '';
    this.showLastPreview = !res.ok && hasPreview;
    const preserveCollapsed = this.userChoseCollapse;
    this.userChoseCollapse = false;

    if (!res.ok || this.currentErrors.length > 0) {
      if (!preserveCollapsed) this.collapsed = false;
      this.showFullLog = false;
    } else {
      if (!preserveCollapsed) this.collapsed = true;
      this.showFullLog = this.hasLog();
    }
    this.render();
  }

  showServerError(message: Text): void {
    const preserveCollapsed = this.userChoseCollapse;
    this.userChoseCollapse = false;
    this.showLastPreview = false;
    this.currentErrors = [{ line: 0, message }];
    this.lastLog = message;
    if (!preserveCollapsed) this.collapsed = false;
    this.showFullLog = false;
    this.render();
  }

  openLogManually(): void {
    if (!this.lastLog) return;
    this.collapsed = false;
    this.showFullLog = true;
    this.userChoseCollapse = true;
    this.render();
  }

  clear(): void {
    this.currentErrors = [];
    this.lastLog = '';
    this.showFullLog = false;
    this.collapsed = true;
    this.userChoseCollapse = false;
    this.showLastPreview = false;
    this.render();
  }

  hasLog(): boolean {
    return Boolean(this.lastLog);
  }

  refreshLanguage(): void {
    this.render();
  }

  private render(): void {
    const count = this.currentErrors.length;
    this.countBadgeEl.textContent =
      count === 0 ? t('errors.none') : countErrors(count);
    this.countBadgeEl.className =
      count === 0 ? 'error-count-badge ok' : 'error-count-badge';

    this.rootEl.classList.toggle('collapsed', this.collapsed);
    this.toggleLogBtn.textContent = !this.collapsed && this.showFullLog ? t('errors.showErrors') : t('errors.showLog');
    this.toggleLogBtn.disabled = !this.lastLog;
    this.toggleCollapseBtn.textContent = this.collapsed ? t('errors.expand') : t('errors.collapse');
    this.toggleCollapseBtn.setAttribute('aria-expanded', String(!this.collapsed));

    this.bodyEl.classList.toggle('hidden', this.collapsed);
    this.lastPreviewEl.textContent = t('errors.lastPreview');
    this.lastPreviewEl.classList.toggle('hidden', !this.showLastPreview);

    if (this.showFullLog) {
      this.listEl.classList.add('hidden');
      this.logEl.classList.remove('hidden');
      this.logEl.textContent = say(this.lastLog) || t('errors.noLog');
    } else {
      this.logEl.classList.add('hidden');
      this.listEl.classList.remove('hidden');
      this.renderErrorList();
    }
  }

  private renderErrorList(): void {
    this.listEl.replaceChildren();
    if (this.currentErrors.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'error-empty';
      empty.textContent = t('errors.empty');
      this.listEl.appendChild(empty);
      return;
    }

    for (const err of this.currentErrors) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = err.line > 0 ? 'error-item clickable' : 'error-item';

      const lineEl = document.createElement('span');
      lineEl.className = 'error-line';
      lineEl.textContent = err.line > 0 ? t('errors.line', { line: err.line }) : t('errors.general');

      const msgEl = document.createElement('span');
      msgEl.className = 'error-message';
      const known = typeof err.message === 'string' ? serverText(err.message) : err.message;
      msgEl.textContent = (err.file && err.file !== this.mainFile ? `${err.file}: ` : '') + say(known);
      if (typeof known === 'string') msgEl.lang = 'en';
      const hint = typeof known === 'string' ? latexHint(known, say(this.lastLog)) : '';
      const textEl = document.createElement('span');
      textEl.className = 'error-text';
      textEl.appendChild(msgEl);
      if (hint) {
        const hintEl = document.createElement('span');
        hintEl.className = 'error-hint';
        hintEl.textContent = hint;
        textEl.appendChild(hintEl);
      }

      btn.appendChild(lineEl);
      btn.appendChild(textEl);

      if (err.line > 0) {
        btn.addEventListener('click', () => {
          this.onJumpToLine(err.line, err.file);
        });
      }

      this.listEl.appendChild(btn);
    }
  }
}
