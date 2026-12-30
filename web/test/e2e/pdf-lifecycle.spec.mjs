import { expect, test } from '@playwright/test';
import { menuClick, openApp, status, stubApi } from './helpers.mjs';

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

test('switching projects compiles again after cancelling a pending PDF load', async ({ page }) => {
  const api = await openApp(page);
  await page.evaluate(() => {
    const postMessage = Worker.prototype.postMessage;
    // Hold the next PDF document before its worker sends back the loaded document.
    Worker.prototype.postMessage = function (message, ...args) {
      if (message.action === 'Ready') {
        Worker.prototype.postMessage = postMessage;
        window.pdfLoadHeld = true;
        return;
      }
      return postMessage.call(this, message, ...args);
    };
  });

  await menuClick(page, 'project', 'duplicate-project-btn');
  await page.waitForFunction(() => window.pdfLoadHeld);
  await expect(page.locator('.project-title')).toHaveText('Modern CV (Copy)');
  await expect(page.locator('#recompile-btn')).toBeDisabled();
  await page.locator('#project-menu-trigger').click();
  await page.selectOption('#project-select', { label: 'Modern CV' });
  await expect(page.locator('.project-title')).toHaveText('Modern CV');
  await expect.poll(() => api.requests.length).toBe(3);
  await expect(status(page)).toHaveText('Compiled main.tex successfully');
  await expect(page.locator('#pdf-download-btn')).toBeEnabled();
});
