import type { CompileError, CompileResult } from './api';

export interface ErrorPanelOptions {
  rootEl: HTMLElement;
  onJumpToLine: (line: number) => void;
}

export class ErrorPanel {
  private rootEl: HTMLElement;
  private onJumpToLine: (line: number) => void;
  private countBadgeEl: HTMLElement;
  private toggleLogBtn: HTMLButtonElement;
  private toggleCollapseBtn: HTMLButtonElement;
  private bodyEl: HTMLElement;
  private listEl: HTMLElement;
  private logEl: HTMLPreElement;
  readonly logDetails: HTMLElement;

  private collapsed = false;
  private showFullLog = false;
  private lastLog = '';
  private currentErrors: CompileError[] = [];

  constructor(opts: ErrorPanelOptions) {
    this.rootEl = opts.rootEl;
    this.onJumpToLine = opts.onJumpToLine;

    this.rootEl.className = 'error-panel hidden';
    this.rootEl.innerHTML = `
      <div class="error-panel-header">
        <div class="error-panel-title">
          <span class="error-count-badge" id="error-count-badge">0</span>
        </div>
        <div class="error-panel-actions">
          <button class="btn btn-xs" id="toggle-full-log-btn" type="button">Show full log</button>
          <button class="btn btn-xs" id="toggle-error-panel-btn" type="button">Collapse</button>
        </div>
      </div>
      <div class="error-panel-body" id="error-panel-body">
        <div class="error-list" id="error-list"></div>
        <div class="log-details hidden"></div>
        <pre class="full-log-view hidden" id="full-log-view"></pre>
      </div>
      <p class="last-preview hidden">The page shows the last version that compiled.</p>
    `;

    this.countBadgeEl = this.rootEl.querySelector('#error-count-badge')!;
    this.toggleLogBtn = this.rootEl.querySelector('#toggle-full-log-btn')!;
    this.toggleCollapseBtn = this.rootEl.querySelector('#toggle-error-panel-btn')!;
    this.bodyEl = this.rootEl.querySelector('#error-panel-body')!;
    this.listEl = this.rootEl.querySelector('#error-list')!;
    this.logEl = this.rootEl.querySelector('#full-log-view')!;
    this.logDetails = this.rootEl.querySelector('.log-details')!;

    this.toggleLogBtn.addEventListener('click', () => {
      this.showFullLog = !this.showFullLog;
      if (this.showFullLog && this.collapsed) {
        this.collapsed = false;
      }
      this.render();
    });

    this.toggleCollapseBtn.addEventListener('click', () => {
      this.collapsed = !this.collapsed;
      this.render();
    });
  }

  updateFromCompile(res: CompileResult, hasPreview: boolean): void {
    this.currentErrors = res.errors ?? [];
    this.lastLog = res.fullLog || res.logTail || '';
    this.rootEl.querySelector('.last-preview')!.classList.toggle('hidden', res.ok || !hasPreview);

    if (!res.ok || this.currentErrors.length > 0) {
      this.collapsed = false;
      this.showFullLog = false;
      this.rootEl.classList.remove('hidden');
      this.render();
    } else {
      this.showFullLog = false;
      this.collapsed = false;
      this.rootEl.classList.add('hidden');
      this.render();
    }
  }

  showServerError(message: string): void {
    this.rootEl.querySelector('.last-preview')!.classList.add('hidden');
    this.currentErrors = [{ line: 0, message }];
    this.lastLog = message;
    this.collapsed = false;
    this.showFullLog = false;
    this.rootEl.classList.remove('hidden');
    this.render();
  }

  openLogManually(): void {
    if (!this.lastLog) return;
    this.rootEl.classList.remove('hidden');
    this.collapsed = false;
    this.showFullLog = true;
    this.render();
  }

  clear(): void {
    this.currentErrors = [];
    this.lastLog = '';
    this.showFullLog = false;
    this.collapsed = false;
    this.rootEl.classList.add('hidden');
    this.render();
  }

  hasLog(): boolean {
    return this.lastLog.length > 0;
  }

  private render(): void {
    const count = this.currentErrors.length;
    this.countBadgeEl.textContent =
      count === 0 ? 'No errors' : count === 1 ? '1 error' : `${count} errors`;
    this.countBadgeEl.className =
      count === 0 ? 'error-count-badge ok' : 'error-count-badge';

    this.toggleLogBtn.textContent = this.showFullLog ? 'Show errors' : 'Show full log';
    this.toggleLogBtn.disabled = !this.lastLog;
    this.toggleCollapseBtn.textContent = this.collapsed ? 'Expand' : 'Collapse';

    this.bodyEl.classList.toggle('hidden', this.collapsed);
    this.logDetails.classList.toggle('hidden', !this.showFullLog);

    if (this.showFullLog) {
      this.listEl.classList.add('hidden');
      this.logEl.classList.remove('hidden');
      this.logEl.textContent = this.lastLog || '(No log output)';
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
      empty.textContent = 'No LaTeX errors.';
      this.listEl.appendChild(empty);
      return;
    }

    for (const err of this.currentErrors) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = err.line > 0 ? 'error-item clickable' : 'error-item';

      const lineEl = document.createElement('span');
      lineEl.className = 'error-line';
      lineEl.textContent = err.line > 0 ? `Line ${err.line}` : 'General';

      const msgEl = document.createElement('span');
      msgEl.className = 'error-message';
      msgEl.textContent = err.message;

      btn.appendChild(lineEl);
      btn.appendChild(msgEl);

      if (err.line > 0) {
        btn.addEventListener('click', () => {
          this.onJumpToLine(err.line);
        });
      }

      this.listEl.appendChild(btn);
    }
  }
}
