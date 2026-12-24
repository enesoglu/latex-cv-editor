import { expect, test } from '@playwright/test';
import { stubApi } from './helpers.mjs';

test('unmount cancels a PDF worker that is still loading', async ({ page }) => {
  let releaseWorker, workerRequested;
  const hold = new Promise((resolve) => { releaseWorker = resolve; });
  const requested = new Promise((resolve) => { workerRequested = resolve; });
  await stubApi(page);
  await page.addInitScript(() => {
    const terminate = Worker.prototype.terminate;
    window.terminatedWorkers = 0;
    Worker.prototype.terminate = function () {
      window.terminatedWorkers++;
      return terminate.call(this);
    };
  });
  await page.route('**/*pdf.worker*.mjs', async (route) => {
    workerRequested();
    await hold;
    await route.continue().catch(() => {});
  });
  await page.goto('/strict/', { waitUntil: 'domcontentloaded' });
  await requested;
  try {
    await page.evaluate(() => window.__e2e.unmount());
  } finally {
    releaseWorker();
  }
  await expect.poll(() => page.evaluate(() => window.terminatedWorkers)).toBe(1);
});
