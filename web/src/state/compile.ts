import {
  ApiError,
  compileProject,
  decodeBase64ToBytes,
  type CompileResult,
} from '../api';
import { CompileCooldown } from '../compileCooldown';
import { estimateCompileRequestBytes, formatBytes, MAX_REQUEST_BYTES } from '../validation';
import type { EditorStore } from './store';
import { formatDuration } from './updates';

/**
 * Drives the compile pipeline: queueing while a compile is running,
 * Retry-After cooldowns, status/meta updates and PDF rendering. State that
 * React renders (compiling, labels, warnings) lives in the store; the
 * cooldown instance and the queue flag are internal.
 *
 * The store's generation counter makes in-flight work from a disposed store
 * (StrictMode remount, unmount) fall silent instead of writing stale state.
 */
export class CompileController {
  private store: EditorStore;
  private cooldown: CompileCooldown;
  private queued = false;

  constructor(store: EditorStore) {
    this.store = store;
    this.cooldown = new CompileCooldown({
      onUpdate: () => this.syncCooldownState(),
      onRetryReady: () => {
        void this.trigger();
      },
    });
  }

  isActive(): boolean {
    return this.cooldown.isActive();
  }

  dispose(): void {
    this.cooldown.dispose();
    this.queued = false;
  }

  /** Ctrl+S: save-only during a cooldown, otherwise save + compile. */
  saveShortcut(): void {
    if (!this.store.state.activeProject) return;
    this.cooldown.handleSaveShortcut(
      () => {
        const rem = this.cooldown.remainingSeconds();
        const { generation, selectionVersion } = this.store;
        void this.store.flushPendingSave(true).then((saved) => {
          if (saved && generation === this.store.generation && selectionVersion === this.store.selectionVersion) {
            this.store.confirm(`Saved locally (retry compile in ${rem}s)`, 'neutral');
          }
        });
      },
      () => {
        void this.store.flushPendingSave(true);
        void this.trigger();
      },
    );
  }

  private syncCooldownState(): void {
    this.store.setCooldownState(
      this.cooldown.isActive(),
      this.cooldown.formatRecompileLabel(this.store.state.compiling),
    );
  }

  async trigger(): Promise<void> {
    const store = this.store;
    if (!store.state.activeProject) return;

    if (this.cooldown.deferCompileIfActive()) {
      return;
    }

    if (store.state.compiling) {
      this.queued = true;
      return;
    }

    const generation = store.generation;
    do {
      this.queued = false;
      const selection = store.selectionVersion;
      const isCurrent = () => generation === store.generation && selection === store.selectionVersion;
      const project = store.state.activeProject;
      if (!project) break;

      const total = estimateCompileRequestBytes(project.files, project.engine, project.mainFile);
      if (total > MAX_REQUEST_BYTES) {
        const message = `Project size (${formatBytes(total)}) exceeds 10 MB limit`;
        store.set({ compileProblem: message });
        store.status(message, 'error', true);
        break;
      }

      store.set({ compiling: true });
      store.views.errors?.beginCompile();
      this.syncCooldownState();
      store.status(`Compiling ${project.mainFile} with ${project.engine}...`);

      try {
        await store.flushPendingSave(true);
        if (!isCurrent()) continue;
        const current = store.state.activeProject!;

        const res = await compileProject(current);
        if (!isCurrent()) continue;

        this.applyResult(res);

        if (res.pdfBase64) {
          const bytes = decodeBase64ToBytes(res.pdfBase64);
          const rendered = store.views.preview
            ? await store.views.preview.renderBytes(bytes, current.mainFile, store.state.hasCompiledOnce)
            : true;
          if (!isCurrent()) continue;
          if (rendered) {
            store.set({
              hasCompiledOnce: true,
              compileMetaText: this.formatCompileMeta(res),
              pageWarning: res.pages > 1,
            });
          } else {
            store.set({ pageWarning: false });
          }
        }
      } catch (err) {
        if (generation !== store.generation) return;
        if (err instanceof ApiError) {
          const hadQueued = this.queued;
          const enteredCooldown = this.cooldown.handleErrorResponse(
            err.status,
            err.retryAfterSec,
            hadQueued,
          );
          if (enteredCooldown) {
            this.queued = false;
          }
          this.syncCooldownState();
          if (!isCurrent()) continue;
          const displayRetrySec = enteredCooldown
            ? this.cooldown.remainingSeconds()
            : err.retryAfterSec;
          const retryHint =
            displayRetrySec && !/retry in \d+s/i.test(err.message)
              ? ` (retry in ${displayRetrySec}s)`
              : '';
          const msg = `${err.message}${retryHint}`;
          store.status(msg, 'error', true);
          store.views.errors?.showServerError(msg);
          store.set({ hasLog: true, compileProblem: err.message });
        } else if (isCurrent()) {
          const msg = err instanceof Error ? err.message : String(err);
          store.status(`Compile request failed: ${msg}`, 'error', true);
          store.views.errors?.showServerError(msg);
          store.set({ hasLog: true, compileProblem: msg });
        }
      } finally {
        if (generation === store.generation) {
          store.set({ compiling: false });
          this.syncCooldownState();
        }
      }
    } while (generation === store.generation && this.queued && !this.cooldown.isActive());
  }

  private formatCompileMeta(res: CompileResult): string {
    const now = new Date().toLocaleTimeString();
    const dur = formatDuration(res.durationMs);
    const pagesText = res.pages === 1 ? '1 page' : `${res.pages} pages`;
    const rssText = res.peakRssKb > 0 ? ` · ${Math.round(res.peakRssKb / 1024)} MB RSS` : '';
    return `${res.engine} · ${now} (${dur}) · ${pagesText}${rssText}`;
  }

  private applyResult(res: CompileResult): void {
    const store = this.store;

    store.set({
      compileProblem: res.ok ? '' : res.errors.length === 1 ? '1 error' : res.errors.length ? `${res.errors.length} errors` : 'Compile failed',
      ...(!store.state.hasCompiledOnce && !res.pdfBase64
        ? { compileMetaText: this.formatCompileMeta(res), pageWarning: false }
        : {}),
    });

    if (res.ok) {
      store.status(`Compiled ${store.state.activeProject?.mainFile ?? 'CV'} successfully`, 'ok');
    } else {
      const errCount = res.errors.length;
      store.status(
        `Compile failed (${res.exitReason}) — ${errCount} error${errCount === 1 ? '' : 's'}`,
        'error',
        true,
      );
    }

    store.views.errors?.updateFromCompile(res, store.state.hasCompiledOnce);
    store.set({ hasLog: store.views.errors?.hasLog() ?? false });
  }
}
