import {
  ApiError,
  compileProject,
  decodeBase64ToBytes,
  type CompileResult,
} from '../api';
import { CompileCooldown } from '../compileCooldown';
import { rewriteBidi } from '../latex';
import type { EditorStore, StatusKind } from './store';
import { formatDuration } from './updates';

/** The server's exit reasons that a person can act on, in words. */
const LIMIT_REASONS: Record<string, string | undefined> = {
  wall_timeout: 'took too long',
  cpu_limit: 'took too long',
  as_limit: 'ran out of memory',
  fsize_exceeded: 'output too large',
};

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
    const store = this.store;
    if (!store.state.activeProject) return;
    const { generation, selectionVersion } = store;
    const save = (confirmation?: string, kind?: StatusKind) => {
      void store.flushPendingSave(true).then((saved) => {
        if (confirmation && saved && generation === store.generation && selectionVersion === store.selectionVersion) {
          store.confirm(confirmation, kind);
        }
      });
    };
    this.cooldown.handleSaveShortcut(
      () => save(`Saved locally (retry compile in ${this.cooldown.remainingSeconds()}s)`, 'neutral'),
      () => {
        save(store.state.saveError ? 'Saved locally' : undefined);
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

      store.set({ compiling: true });
      store.views.errors?.beginCompile();
      this.syncCooldownState();
      store.status(`Compiling ${project.mainFile} with ${project.engine}...`);

      try {
        await store.flushPendingSave(true);
        if (!isCurrent()) continue;
        const current = store.state.activeProject!;
        // babel's bidi=basic stops XeLaTeX; the API copy runs bidi=bidi instead.
        const main = current.files.find((f) => f.path === current.mainFile);
        const text = main?.kind === 'text' ? main.text ?? '' : undefined;
        const bidiRewritten = text !== undefined && rewriteBidi(text, current.engine) !== text;

        const res = await compileProject(current);
        if (!isCurrent()) continue;

        this.applyResult(res, current.mainFile, bidiRewritten);

        if (res.pdfBase64 && store.views.preview) {
          try {
            const shownPdf = {
              bytes: decodeBase64ToBytes(res.pdfBase64),
              filename: current.mainFile.replace(/\.tex$/i, '') + '.pdf',
              details: this.formatCompileMeta(res),
              pageWarning: res.pages > 1,
              source: current,
            };
            await store.views.preview.renderBytes(shownPdf.bytes, Boolean(store.state.shownPdf), () => {
              if (isCurrent()) store.set({ shownPdf });
            });
          } catch (err) {
            if (isCurrent()) {
              const message = `Failed to render PDF: ${err instanceof Error ? err.message : String(err)}`;
              this.reportError(message);
            }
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
          this.reportError(msg, err.message);
        } else if (isCurrent()) {
          const msg = err instanceof Error ? err.message : String(err);
          this.reportError(`Compile request failed: ${msg}`, msg, msg);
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
    const pagesText = res.pages === 0 ? '' : res.pages === 1 ? ' · 1 page' : ` · ${res.pages} pages`;
    const rssText = res.peakRssKb > 0 ? ` · ${Math.round(res.peakRssKb / 1024)} MB RSS` : '';
    return `${res.engine} · ${now} (${dur})${pagesText}${rssText}`;
  }

  private reportError(status: string, problem = status, log = status): void {
    this.store.status(status, 'error', true);
    this.store.views.errors?.showServerError(log);
    this.store.set({ hasLog: true, compileProblem: { message: problem } });
  }

  private applyResult(res: CompileResult, mainFile: string, bidiRewritten = false): void {
    const store = this.store;

    store.set({
      compileProblem: res.ok ? null : {
        message: res.errors.length ? `${res.errors.length} error${res.errors.length === 1 ? '' : 's'}` : 'Compile failed',
        details: this.formatCompileMeta(res),
      },
    });

    if (res.ok) {
      const note = bidiRewritten ? '. bidi=basic needs LuaLaTeX, so bidi=bidi was used.' : '';
      store.status(`Compiled ${store.state.activeProject?.mainFile ?? 'CV'} successfully${note}`, 'ok');
    } else {
      const errCount = res.errors.length;
      const limit = LIMIT_REASONS[res.exitReason];
      store.status(
        `Compile failed${limit ? ` (${limit})` : ''}, ${errCount} error${errCount === 1 ? '' : 's'}`,
        'error',
        true,
      );
    }

    store.views.errors?.updateFromCompile(res, Boolean(store.state.shownPdf), mainFile);
    store.set({ hasLog: store.views.errors?.hasLog() ?? false });
  }
}
