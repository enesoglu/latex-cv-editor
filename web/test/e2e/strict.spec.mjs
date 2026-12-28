import { expect, test } from '@playwright/test';
import { editorText, status, stubApi, waitForDb, dbMainText } from './helpers.mjs';

/**
 * Runs against the development-mode bundle under /strict/, where React's
 * StrictMode double-invokes effects: mount -> simulated unmount -> mount.
 * The imperative modules must survive that cycle with exactly one live
 * instance each, and be fully destroyed on real unmount.
 */
test('StrictMode leaves one live editor and preview and destroys them on unmount', async ({ page }) => {
  await stubApi(page, {});
  await page.goto('/strict/');

  // The app fully works after the StrictMode double mount: project opens and
  // auto-compiles.
  await expect(status(page)).toHaveText(/Compiled .* successfully/);
  await expect(page.locator('#file-list .file-item')).toHaveCount(2);

  const counters = () =>
    page.evaluate(() => ({
      editorCreated: window.__e2e.created.editor,
      editorDestroyed: window.__e2e.destroyed.editor,
      previewCreated: window.__e2e.created.preview,
      previewDestroyed: window.__e2e.destroyed.preview,
    }));

  // Exactly one live CodeMirror and one live PDF preview after the cycle.
  // created >= 2 proves the development build really double-invoked the
  // effects; a production bundle would show created == 1 and the test would
  // be vacuous.
  let counts = await counters();
  expect(counts.editorCreated).toBeGreaterThanOrEqual(2);
  expect(counts.previewCreated).toBeGreaterThanOrEqual(2);
  expect(counts.editorCreated - counts.editorDestroyed).toBe(1);
  expect(counts.previewCreated - counts.previewDestroyed).toBe(1);
  await expect(page.locator('.cm-editor')).toHaveCount(1);
  await expect(page.locator('#pdf-scroll')).toHaveCount(1);
  await expect(page.locator('.pdf-header')).toHaveCount(1);

  // A double mount would duplicate the imperative modules' inner ids.
  const ids = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[id]')).map((el) => el.id),
  );
  expect(new Set(ids).size, `duplicate ids: ${ids.join(', ')}`).toBe(ids.length);

  // The surviving editor is functional: typing autosaves and compiles.
  await page.keyboard.insertText('%% STRICTMODE EDIT\n');
  await waitForDb(page, (db) => dbMainText(db).includes('%% STRICTMODE EDIT'));
  expect(await editorText(page)).toContain('%% STRICTMODE EDIT');
  await page.keyboard.press('Control+s');
  await expect(status(page)).toHaveText(/Compiled .* successfully/);

  // Unmounting destroys every instance; nothing leaks.
  await page.evaluate(() => window.__e2e.unmount());
  await expect(page.locator('.cm-editor')).toHaveCount(0);
  await expect(page.locator('#pdf-scroll')).toHaveCount(0);
  counts = await counters();
  expect(counts.editorCreated).toBe(counts.editorDestroyed);
  expect(counts.previewCreated).toBe(counts.previewDestroyed);
});
