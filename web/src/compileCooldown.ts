import { t } from './i18n.ts';

export const DEFAULT_RETRY_AFTER_SEC = 5;

export interface CooldownTimerHost {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export interface CompileCooldownOptions {
  onUpdate?: () => void;
  onRetryReady?: () => void;
  host?: CooldownTimerHost;
}

const defaultHost: CooldownTimerHost = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

/**
 * Parses an HTTP Retry-After header (delta-seconds or HTTP-date) into positive seconds.
 */
export function parseRetryAfterSec(
  raw: string | null | undefined,
  nowMs = Date.now(),
): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  const n = Number(trimmed);
  if (Number.isFinite(n)) {
    return n > 0 ? n : undefined;
  }

  const ts = Date.parse(trimmed);
  if (Number.isFinite(ts)) {
    const deltaSec = Math.ceil((ts - nowMs) / 1000);
    return deltaSec > 0 ? deltaSec : undefined;
  }

  return undefined;
}

/**
 * Returns the cooldown duration in seconds for a failed compile HTTP response, or null.
 */
export function cooldownSecondsForStatus(
  status: number,
  retryAfterSec?: number,
): number | null {
  const validRetry =
    retryAfterSec !== undefined && Number.isFinite(retryAfterSec) && retryAfterSec > 0
      ? retryAfterSec
      : undefined;

  if (status === 429) {
    return validRetry ?? DEFAULT_RETRY_AFTER_SEC;
  }
  if (status === 503) {
    return validRetry ?? null;
  }
  return null;
}

/**
 * Manages Retry-After compile cooldown state, countdown ticks, and single-shot retry re-queuing.
 */
export class CompileCooldown {
  private host: CooldownTimerHost;
  private onUpdate?: () => void;
  private onRetryReady?: () => void;
  private retryUntil = 0;
  private pendingRetry = false;
  private timerHandle: unknown = null;

  constructor(opts: CompileCooldownOptions = {}) {
    this.host = opts.host ?? defaultHost;
    this.onUpdate = opts.onUpdate;
    this.onRetryReady = opts.onRetryReady;
  }

  getRetryUntil(): number {
    return this.isActive() ? this.retryUntil : 0;
  }

  remainingMs(): number {
    return Math.max(0, this.retryUntil - this.host.now());
  }

  remainingSeconds(): number {
    const rem = this.remainingMs();
    return rem > 0 ? Math.ceil(rem / 1000) : 0;
  }

  isActive(): boolean {
    return this.remainingMs() > 0;
  }

  hasPendingRetry(): boolean {
    return this.pendingRetry;
  }

  formatRecompileLabel(compiling: boolean): string {
    if (compiling) return t('bar.compiling');
    const sec = this.remainingSeconds();
    if (sec > 0) return t('bar.retryIn', { seconds: sec });
    return t('bar.compile');
  }

  handleErrorResponse(
    status: number,
    retryAfterSec: number | undefined,
    hadQueuedCompile: boolean,
  ): boolean {
    const sec = cooldownSecondsForStatus(status, retryAfterSec);
    if (sec === null) {
      return false;
    }

    const nextUntil = this.host.now() + sec * 1000;
    if (nextUntil > this.retryUntil) {
      this.retryUntil = nextUntil;
    }
    if (hadQueuedCompile) {
      this.pendingRetry = true;
    }

    this.scheduleTick();
    this.onUpdate?.();
    return true;
  }

  deferCompileIfActive(): boolean {
    if (!this.isActive()) {
      return false;
    }
    this.pendingRetry = true;
    if (this.timerHandle === null) {
      this.scheduleTick();
    }
    return true;
  }

  handleSaveShortcut(
    saveOnly: () => void,
    compile: () => void,
  ): 'saved-only' | 'compiled' {
    if (this.isActive()) {
      saveOnly();
      return 'saved-only';
    }
    compile();
    return 'compiled';
  }

  dispose(): void {
    this.clearTimer();
    this.retryUntil = 0;
    this.pendingRetry = false;
  }

  private clearTimer(): void {
    if (this.timerHandle !== null) {
      this.host.clearTimeout(this.timerHandle);
      this.timerHandle = null;
    }
  }

  private scheduleTick(): void {
    this.clearTimer();
    const remMs = this.remainingMs();
    if (remMs <= 0) {
      this.finishCooldown();
      return;
    }

    const sec = Math.ceil(remMs / 1000);
    const delay = Math.max(1, remMs - (sec - 1) * 1000);
    this.timerHandle = this.host.setTimeout(() => {
      this.timerHandle = null;
      this.onTick();
    }, delay);
  }

  private onTick(): void {
    if (this.remainingMs() <= 0) {
      this.finishCooldown();
      return;
    }
    this.onUpdate?.();
    this.scheduleTick();
  }

  private finishCooldown(): void {
    this.clearTimer();
    this.retryUntil = 0;
    const shouldRetry = this.pendingRetry;
    this.pendingRetry = false;
    this.onUpdate?.();
    if (shouldRetry) {
      this.onRetryReady?.();
    }
  }
}
