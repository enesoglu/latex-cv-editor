import {
  ApiError,
  compileProject,
  decodeBase64ToBytes,
  type CompileResult,
} from '../api';
import { CompileCooldown } from '../compileCooldown';
import { getLanguage, say, t, type Text, type TextKey } from '../i18n';
import { rewriteBidi } from '../latex';
import { countErrors, reasonOf, serverText } from '../messages';
import type { EditorStore, StatusKind } from './store';
import { formatDuration } from './updates';

/** The server's exit reasons that a person can act on, in words. */
const LIMIT_REASONS: Record<string, Extract<TextKey, `limit.${string}`> | undefined> = {
  wall_timeout: 'limit.time',
  cpu_limit: 'limit.time',
  as_limit: 'limit.memory',
  fsize_exceeded: 'limit.output',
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
    const save = (confirmation?: Text, kind?: StatusKind) => {
      void store.flushPendingSave(true).then((saved) => {
        if (confirmation && saved && generation === store.generation && selectionVersion === store.selectionVersion) {
          store.confirm(confirmation, kind);
        }
      });
    };
    this.cooldown.handleSaveShortcut(
      () => {
        const seconds = this.cooldown.remainingSeconds();
        save(() => t('save.doneCooldown', { seconds }), 'neutral');
      },
      () => {
        save(store.state.saveError ? () => t('save.done') : undefined);
        void this.trigger();
      },
    );
  }

  syncCooldownState(): void {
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
      store.status(() => t('status.compiling', { file: project.mainFile, engine: project.engine }));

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
            const finished = new Date();
            const shownPdf = {
              bytes: decodeBase64ToBytes(res.pdfBase64),
              filename: current.mainFile.replace(/\.tex$/i, '') + '.pdf',
              details: () => this.formatCompileMeta(res, finished),
              pageWarning: res.pages > 1,
              source: current,
            };
            await store.views.preview.renderBytes(shownPdf.bytes, Boolean(store.state.shownPdf), () => {
              if (isCurrent()) store.set({ shownPdf });
            });
          } catch (err) {
            if (isCurrent()) {
              this.reportError(() => t('pdf.renderFailed', { reason: reasonOf(err) }));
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
          const reason = serverText(err.message);
          const status = displayRetrySec && !/retry in \d+s/i.test(err.message)
            ? () => t('status.retryHint', { reason: say(reason), seconds: displayRetrySec })
            : reason;
          this.reportError(status, reason);
        } else if (isCurrent()) {
          // fetch() rejects with a TypeError, worded by the browser, when it cannot reach the server.
          const reason = err instanceof TypeError ? () => t('status.offline') : reasonOf(err);
          this.reportError(() => t('status.requestFailed', { reason: say(reason) }), reason, reason);
        }
      } finally {
        if (generation === store.generation) {
          store.set({ compiling: false });
          this.syncCooldownState();
        }
      }
    } while (generation === store.generation && this.queued && !this.cooldown.isActive());
  }

  private formatCompileMeta(res: CompileResult, finished: Date): string {
    const now = finished.toLocaleTimeString(getLanguage() === 'tr' ? 'tr' : undefined);
    const dur = formatDuration(res.durationMs);
    const pagesText = res.pages === 0 ? '' : ` · ${res.pages === 1 ? t('status.pageOne') : t('status.pageMany', { count: res.pages })}`;
    const rssText = res.peakRssKb > 0 ? ` · ${t('status.memory', { size: Math.round(res.peakRssKb / 1024) })}` : '';
    return `${res.engine} · ${now} (${dur})${pagesText}${rssText}`;
  }

  private reportError(status: Text, problem = status, log = status): void {
    this.store.status(status, 'error', true);
    this.store.views.errors?.showServerError(log);
    this.store.set({ hasLog: true, compileProblem: { message: problem } });
  }

  private applyResult(res: CompileResult, mainFile: string, bidiRewritten: boolean): void {
    const store = this.store;
    const errCount = res.errors.length;
    const finished = new Date();

    store.set({
      compileProblem: res.ok ? null : {
        message: () => errCount ? countErrors(errCount) : t('status.failed'),
        details: () => this.formatCompileMeta(res, finished),
      },
    });

    if (res.ok) {
      const file = store.state.activeProject?.mainFile ?? 'CV';
      store.status(() => t('status.compiled', { file }), 'ok');
      if (bidiRewritten) {
        store.confirm(() => `${t('status.compiled', { file })}. ${t('status.bidiRewritten')}`);
      }
    } else {
      const limit = LIMIT_REASONS[res.exitReason];
      store.status(
        () => `${limit ? t('status.failedLimit', { reason: t(limit) }) : t('status.failed')}, ${countErrors(errCount)}`,
        'error',
        true,
      );
    }

    store.views.errors?.updateFromCompile(res, Boolean(store.state.shownPdf), mainFile);
    store.set({ hasLog: store.views.errors?.hasLog() ?? false });
  }
}
