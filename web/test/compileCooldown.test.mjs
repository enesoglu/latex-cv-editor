import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CompileCooldown,
  DEFAULT_RETRY_AFTER_SEC,
  cooldownSecondsForStatus,
  parseRetryAfterSec,
} from '../src/compileCooldown.ts';

function createFakeClock(initialNow = 1_000_000) {
  let nowMs = initialNow;
  let nextId = 1;
  /** @type {Map<number, { runAt: number, fn: () => void }>} */
  const timers = new Map();

  const host = {
    now: () => nowMs,
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { runAt: nowMs + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout(handle) {
      timers.delete(handle);
    },
  };

  function advanceBy(ms) {
    const target = nowMs + ms;
    while (true) {
      let earliestId = null;
      let earliestRunAt = Infinity;
      for (const [id, entry] of timers.entries()) {
        if (entry.runAt <= target && entry.runAt < earliestRunAt) {
          earliestRunAt = entry.runAt;
          earliestId = id;
        }
      }
      if (earliestId === null) {
        break;
      }
      const entry = timers.get(earliestId);
      timers.delete(earliestId);
      nowMs = entry.runAt;
      entry.fn();
    }
    nowMs = target;
  }

  return { host, advanceBy, now: () => nowMs };
}

describe('parseRetryAfterSec', () => {
  it('parses numeric seconds, decimals, and whitespace', () => {
    assert.equal(parseRetryAfterSec('5'), 5);
    assert.equal(parseRetryAfterSec('  12 '), 12);
    assert.equal(parseRetryAfterSec('2.5'), 2.5);
  });

  it('returns undefined for missing, zero, negative, or garbage values', () => {
    assert.equal(parseRetryAfterSec(null), undefined);
    assert.equal(parseRetryAfterSec(undefined), undefined);
    assert.equal(parseRetryAfterSec(''), undefined);
    assert.equal(parseRetryAfterSec('   '), undefined);
    assert.equal(parseRetryAfterSec('0'), undefined);
    assert.equal(parseRetryAfterSec('-3'), undefined);
    assert.equal(parseRetryAfterSec('not-a-number'), undefined);
  });

  it('parses future and past HTTP-dates relative to nowMs', () => {
    const base = Date.UTC(2026, 0, 1, 0, 0, 0);
    const now = base + 500;
    const future = new Date(base + 8000).toUTCString();
    const past = new Date(base - 5000).toUTCString();
    assert.equal(parseRetryAfterSec(future, now), 8);
    assert.equal(parseRetryAfterSec(past, now), undefined);
  });
});

describe('cooldownSecondsForStatus', () => {
  it('handles 429 with explicit header or 5s fallback, and 503 only with Retry-After', () => {
    assert.equal(cooldownSecondsForStatus(429, 9), 9);
    assert.equal(cooldownSecondsForStatus(429, undefined), DEFAULT_RETRY_AFTER_SEC);
    assert.equal(cooldownSecondsForStatus(503, 4), 4);
    assert.equal(cooldownSecondsForStatus(503, undefined), null);
    assert.equal(cooldownSecondsForStatus(500, 10), null);
    assert.equal(cooldownSecondsForStatus(400, 10), null);
  });
});

describe('CompileCooldown', () => {
  it('sets retryUntil = now + Retry-After on 429 and counts down to Recompile without re-queuing when nothing was queued', () => {
    const clock = createFakeClock(10_000);
    const labels = [];
    let retryReadyCalls = 0;

    const cooldown = new CompileCooldown({
      host: clock.host,
      onUpdate: () => labels.push(cooldown.formatRecompileLabel(false)),
      onRetryReady: () => {
        retryReadyCalls++;
      },
    });

    const entered = cooldown.handleErrorResponse(429, 7, false);
    assert.equal(entered, true);
    assert.equal(cooldown.isActive(), true);
    assert.equal(cooldown.getRetryUntil(), 17_000);
    assert.equal(cooldown.remainingSeconds(), 7);
    assert.equal(cooldown.formatRecompileLabel(false), 'Retry in 7s');

    clock.advanceBy(1000);
    assert.equal(cooldown.remainingSeconds(), 6);
    assert.equal(cooldown.formatRecompileLabel(false), 'Retry in 6s');

    clock.advanceBy(5000);
    assert.equal(cooldown.remainingSeconds(), 1);
    assert.equal(cooldown.formatRecompileLabel(false), 'Retry in 1s');

    clock.advanceBy(1000);
    assert.equal(cooldown.isActive(), false);
    assert.equal(cooldown.getRetryUntil(), 0);
    assert.equal(cooldown.formatRecompileLabel(false), 'Recompile');
    assert.equal(retryReadyCalls, 0);
    assert.deepEqual(labels, [
      'Retry in 7s',
      'Retry in 6s',
      'Retry in 5s',
      'Retry in 4s',
      'Retry in 3s',
      'Retry in 2s',
      'Retry in 1s',
      'Recompile',
    ]);
  });

  it('falls back to 5s on 429 when Retry-After is missing', () => {
    const clock = createFakeClock(5_000);
    const cooldown = new CompileCooldown({ host: clock.host });

    const entered = cooldown.handleErrorResponse(429, undefined, false);
    assert.equal(entered, true);
    assert.equal(cooldown.getRetryUntil(), 10_000);
    assert.equal(cooldown.remainingSeconds(), 5);
    assert.equal(cooldown.formatRecompileLabel(false), 'Retry in 5s');

    clock.advanceBy(4999);
    assert.equal(cooldown.isActive(), true);
    assert.equal(cooldown.remainingSeconds(), 1);

    clock.advanceBy(1);
    assert.equal(cooldown.isActive(), false);
    assert.equal(cooldown.formatRecompileLabel(false), 'Recompile');
  });

  it('honors Retry-After on 503 busy and ignores 503 without Retry-After', () => {
    const clock = createFakeClock(20_000);
    const cooldown = new CompileCooldown({ host: clock.host });

    assert.equal(cooldown.handleErrorResponse(503, undefined, true), false);
    assert.equal(cooldown.isActive(), false);
    assert.equal(cooldown.hasPendingRetry(), false);

    assert.equal(cooldown.handleErrorResponse(503, 3, false), true);
    assert.equal(cooldown.isActive(), true);
    assert.equal(cooldown.getRetryUntil(), 23_000);
    assert.equal(cooldown.formatRecompileLabel(false), 'Retry in 3s');

    clock.advanceBy(3000);
    assert.equal(cooldown.isActive(), false);
  });

  it('does not start cooldown for 400, 500, or 502 responses', () => {
    const clock = createFakeClock(1_000);
    const cooldown = new CompileCooldown({ host: clock.host });

    for (const status of [400, 500, 502]) {
      assert.equal(cooldown.handleErrorResponse(status, 10, true), false);
      assert.equal(cooldown.isActive(), false);
      assert.equal(cooldown.getRetryUntil(), 0);
    }
  });

  it('makes Ctrl+S save only without queueing compile during cooldown, and compiles once cooldown ends', () => {
    const clock = createFakeClock(1_000);
    let saves = 0;
    let compiles = 0;
    let retries = 0;

    const cooldown = new CompileCooldown({
      host: clock.host,
      onRetryReady: () => {
        retries++;
      },
    });

    cooldown.handleErrorResponse(429, 5, false);

    const during = cooldown.handleSaveShortcut(
      () => {
        saves++;
      },
      () => {
        compiles++;
      },
    );
    assert.equal(during, 'saved-only');
    assert.equal(saves, 1);
    assert.equal(compiles, 0);
    assert.equal(cooldown.hasPendingRetry(), false);

    clock.advanceBy(5000);
    assert.equal(retries, 0);
    assert.equal(cooldown.isActive(), false);

    const after = cooldown.handleSaveShortcut(
      () => {
        saves++;
      },
      () => {
        compiles++;
      },
    );
    assert.equal(after, 'compiled');
    assert.equal(saves, 1);
    assert.equal(compiles, 1);
  });

  it('drops queued compile during cooldown and re-queues it to fire once when cooldown ends', () => {
    const clock = createFakeClock(50_000);
    let retries = 0;

    const cooldown = new CompileCooldown({
      host: clock.host,
      onRetryReady: () => {
        retries++;
      },
    });

    cooldown.handleErrorResponse(429, 4, true);
    assert.equal(cooldown.hasPendingRetry(), true);
    assert.equal(retries, 0);

    clock.advanceBy(3999);
    assert.equal(retries, 0);

    clock.advanceBy(1);
    assert.equal(retries, 1);
    assert.equal(cooldown.hasPendingRetry(), false);
    assert.equal(cooldown.isActive(), false);
  });

  it('coalesces multiple dropped compile attempts during cooldown and avoids infinite retry loops', () => {
    const clock = createFakeClock(100_000);
    let retries = 0;

    const cooldown = new CompileCooldown({
      host: clock.host,
      onRetryReady: () => {
        retries++;
        // Simulate that the retried compile gets another 429 without any new queued compile
        cooldown.handleErrorResponse(429, 2, false);
      },
    });

    cooldown.handleErrorResponse(503, 3, false);
    assert.equal(cooldown.deferCompileIfActive(), true);
    assert.equal(cooldown.deferCompileIfActive(), true);
    assert.equal(cooldown.deferCompileIfActive(), true);
    assert.equal(cooldown.hasPendingRetry(), true);

    clock.advanceBy(3000);
    assert.equal(retries, 1);
    assert.equal(cooldown.isActive(), true);
    assert.equal(cooldown.remainingSeconds(), 2);
    assert.equal(cooldown.hasPendingRetry(), false);

    clock.advanceBy(2000);
    assert.equal(retries, 1);
    assert.equal(cooldown.isActive(), false);
  });

  it('formats Compiling... while compiling regardless of cooldown', () => {
    const clock = createFakeClock(0);
    const cooldown = new CompileCooldown({ host: clock.host });

    assert.equal(cooldown.formatRecompileLabel(true), 'Compiling...');
    assert.equal(cooldown.formatRecompileLabel(false), 'Recompile');

    cooldown.handleErrorResponse(429, 5, false);
    assert.equal(cooldown.formatRecompileLabel(true), 'Compiling...');
    assert.equal(cooldown.formatRecompileLabel(false), 'Retry in 5s');
  });
});
