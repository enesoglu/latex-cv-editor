import { expect, test } from '@playwright/test';
import {
  dbActiveId,
  dbMainText,
  editorText,
  failedCompileResult,
  fileList,
  openApp,
  readDb,
  status,
  statusSeen,
  waitForDb,
} from './helpers.mjs';
import { byteLength, fmtBytes, MAIN_TEX, TEMPLATES } from './fixtures.mjs';

const MAIN_SIZE = byteLength(TEMPLATES[0].files[0].content);
const EXPERIENCE_SIZE = byteLength(TEMPLATES[0].files[1].content);

test.describe('open', () => {
  test('opens the seeded project, lists its files and auto-compiles', async ({ page }) => {
    const api = await openApp(page);

    await expect(page.locator('.brand')).toHaveText('LaTeX CV Editor');
    await expect(page.locator('#project-select option')).toHaveCount(1);
    await expect(page.locator('#project-select option')).toHaveText('Modern CV');

    expect(await fileList(page)).toEqual([
      { name: 'main.tex', main: true, active: true, meta: `${fmtBytes(MAIN_SIZE)} · source` },
      {
        name: 'sections/experience.tex',
        main: false,
        active: false,
        meta: `${fmtBytes(EXPERIENCE_SIZE)} · source`,
      },
    ]);
    await expect(page.locator('#file-count')).toHaveText('2 / 50');
    await expect(page.locator('#active-file-label')).toHaveText('main.tex');
    await expect(page.locator('#editor-hint')).toHaveText('Saved locally in browser · Ctrl+S to compile');
    await expect(page.locator('#engine-select')).toHaveValue('pdflatex');
    await expect(page.locator('#project-size-label')).toHaveText(
      `${fmtBytes(MAIN_SIZE + EXPERIENCE_SIZE)} / 10 MB`,
    );
    expect(await editorText(page)).toBe(MAIN_TEX);

    // Auto-compile result on the status bar and in the preview pane.
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
    await expect(status(page)).toHaveClass('status-msg ok');
    await expect(page.locator('#compile-meta')).toHaveText(
      /pdflatex · .+ \(1\.2s\) · 1 page · 60 MB RSS/,
    );
    await expect(page.locator('#pdf-pages canvas')).toHaveCount(1);
    await expect(page.locator('#preview-meta')).toHaveText('1 page');
    await expect(page.locator('#pdf-download-btn')).toBeEnabled();
    await expect(page.locator('#page-warning')).toBeHidden();
    await expect(page.locator('#pdf-message')).toBeHidden();
    // A successful compile still keeps the log tail, so Log stays available.
    await expect(page.locator('#open-log-btn')).toBeEnabled();
    await expect(page.locator('.privacy-link')).toHaveAttribute('href', '/privacy');
    await expect(page.locator('.privacy-link')).toHaveAttribute('target', '_blank');

    expect(api.requests).toHaveLength(1);
    expect(api.requests[0].manifest).toEqual({
      engine: 'pdflatex',
      mainFile: 'main.tex',
      paths: ['main.tex', 'sections/experience.tex'],
    });
  });

  test('shows the placeholder and stays empty until the first compile', async ({ page }) => {
    // Template fetch works but the auto-compile fails with a plain server error
    // (no Retry-After): the preview must keep its placeholder and stay usable.
    await openApp(page, { settle: 'Internal compiler error', compile: () => ({ status: 500, error: 'Internal compiler error' }) });

    await expect(page.locator('#pdf-message')).toHaveText('Press Ctrl+S or click Recompile to generate a PDF.');
    await expect(page.locator('#pdf-pages canvas')).toHaveCount(0);
    await expect(page.locator('#pdf-download-btn')).toBeDisabled();
    await expect(status(page)).toHaveClass('status-msg error');
    // No cooldown for a 500 without Retry-After: Recompile stays clickable.
    await expect(page.locator('#recompile-btn')).toBeEnabled();
    await expect(page.locator('#recompile-btn')).toHaveText('Recompile');
  });
});

test.describe('edit and autosave', () => {
  test('saves edits locally and restores them after a reload', async ({ page }) => {
    await openApp(page);

    await page.keyboard.insertText('%% TOP MARKER\n');
    await waitForDb(page, (db) => dbMainText(db).includes('%% TOP MARKER'));
    expect(await editorText(page)).toContain('%% TOP MARKER');

    await page.reload();
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
    expect(await editorText(page)).toContain('%% TOP MARKER');

    // The same project stays active across reloads.
    const db = await readDb(page);
    expect(dbActiveId(db)).toBeTruthy();
  });
});

test.describe('compile', () => {
  test('queues a compile requested while one is running', async ({ page }) => {
    // A long first compile keeps the queueing window wide open, so all extra
    // presses deterministically land while a compile is running.
    const api = await openApp(page, {
      compile: (entry) => (entry.index === 0 ? {} : { delay: 2000 }),
    });

    await page.keyboard.press('Control+s');
    await expect(status(page)).toHaveText('Compiling main.tex with pdflatex...');
    await expect(page.locator('#recompile-btn')).toHaveText('Compiling...');
    await expect(page.locator('#recompile-btn')).toBeDisabled();

    // Two more presses while compiling: both coalesce into one queued run.
    await page.keyboard.press('Control+s');
    await page.keyboard.press('Control+s');
    await expect.poll(() => api.requests.length).toBe(3); // auto + first + queued run
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
  });

  test('shows compile errors, the log, and jumps to the error line', async ({ page }) => {
    await openApp(page, {
      settle: 'Compile failed (timeout) — 2 errors',
      compile: () => ({ json: failedCompileResult() }),
    });

    await expect(status(page)).toHaveText('Compile failed (timeout) — 2 errors');
    await expect(status(page)).toHaveClass('status-msg error');
    await expect(page.locator('#compile-meta')).toHaveText(
      /pdflatex · .+ \(2\.3s\) · 0 pages · 20 MB RSS/,
    );
    await expect(page.locator('#page-warning')).toBeHidden();

    const items = page.locator('#error-panel .error-item');
    await expect(items).toHaveCount(2);
    await expect(items.first()).toHaveClass('error-item clickable');
    await expect(items.first().locator('.error-line')).toHaveText('Line 4');
    await expect(items.first().locator('.error-message')).toHaveText('Undefined control sequence.');
    await expect(items.nth(1).locator('.error-line')).toHaveText('General');
    await expect(items.nth(1)).not.toHaveClass(/clickable/);
    await expect(page.locator('#error-count-badge')).toHaveText('2 errors');

    await items.first().click();
    await expect(page.locator('.cm-activeLine')).toHaveText('\\section*{Alex Morgan}');

    await page.locator('#toggle-full-log-btn').click();
    await expect(page.locator('#full-log-view')).toHaveText('LOG TAIL LINE ONE\nLOG TAIL TWO');
    await expect(page.locator('#error-list')).toBeHidden();

    await page.locator('#toggle-error-panel-btn').click();
    await expect(page.locator('#error-panel-body')).toBeHidden();
    await expect(page.locator('#toggle-error-panel-btn')).toHaveText('Expand');

    await page.locator('#open-log-btn').click();
    await expect(page.locator('#error-panel-body')).toBeVisible();
    await expect(page.locator('#full-log-view')).toBeVisible();
  });

  test('fails softly when the compile request cannot reach the server', async ({ page }) => {
    await openApp(page, {
      settle: 'Compile request failed: Failed to fetch',
      compile: () => ({ abort: true }),
    });

    await expect(status(page)).toHaveClass('status-msg error');
    await expect(page.locator('#error-panel')).toBeVisible();
    await expect(page.locator('#error-panel .error-message').first()).toHaveText('Failed to fetch');
    await expect(page.locator('#open-log-btn')).toBeEnabled();
  });
});

test.describe('retry countdown', () => {
  test('counts down after 429, saves only on Ctrl+S, and retries the deferred compile', async ({ page }) => {
    const api = await openApp(page, {
      settle: 'Rate limit exceeded (retry in 5s)',
      compile: (entry) => (entry.index === 0 ? { status: 429, retryAfter: 5, error: 'Rate limit exceeded' } : {}),
    });

    await expect(status(page)).toHaveText('Rate limit exceeded (retry in 5s)', { timeout: 10_000 });
    await expect(status(page)).toHaveClass('status-msg error');
    await expect(page.locator('#recompile-btn')).toBeDisabled();
    await expect(page.locator('#recompile-btn')).toHaveText(/Retry in [1-5]s/);

    // Ctrl+S during the cooldown saves without queueing a compile.
    await page.keyboard.press('Control+s');
    await statusSeen(page, /Saved locally \(retry compile in [1-5]s\)/);
    expect(api.requests).toHaveLength(1);

    // Creating a project during the cooldown defers its auto-compile.
    await page.locator('#new-project-btn').click();
    await expect(page.locator('#template-modal')).toBeVisible();
    await page.locator('#new-project-name').fill('Cooldown CV');
    await page.locator('.template-card', { hasText: 'Classic CV' }).click();
    await expect(status(page)).toContainText('Loaded project "Cooldown CV"');
    expect(api.requests).toHaveLength(1); // deferred, not sent

    // When the cooldown ends the deferred compile fires on its own.
    await expect(status(page)).toHaveText('Compiled cv.tex successfully', { timeout: 10_000 });
    expect(api.requests).toHaveLength(2);
    expect(api.requests[1].manifest.mainFile).toBe('cv.tex');
    await expect(page.locator('#recompile-btn')).toBeEnabled();
    await expect(page.locator('#recompile-btn')).toHaveText('Recompile');
  });
});

test('loses no keystroke when autosave and compile overlap', async ({ page }) => {
  const api = await openApp(page);

  // Replace the compile route with one that answers only when released.
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  await page.unroute('**/api/compile');
  await page.route('**/api/compile', async (route) => {
    const body = route.request().postDataBuffer()?.toString('utf8') ?? '';
    api.requests.push({ body, index: api.requests.length });
    await gate;
    const manifest = JSON.parse(/name="manifest"\r\n\r\n(\{[\s\S]*?\})\r\n/.exec(body)[1]);
    return route.fulfill({
      json: { ok: true, jobId: 'job-e2e', engine: manifest.engine, durationMs: 1234, pages: 1, passes: 2, peakRssKb: 61440, exitReason: 'ok', errors: [], logTail: 'log', pdfBase64: '' },
    });
  });

  // Type, then immediately recompile: the pending save must be flushed into
  // the request, and keystrokes typed while compiling must survive.
  await page.keyboard.insertText('ALPHA-MARKER\n');
  await page.locator('#recompile-btn').click();
  await expect(status(page)).toHaveText('Compiling main.tex with pdflatex...');
  await expect.poll(() => api.requests.length).toBe(2); // the request must be captured
  expect(api.requests[1].body).toContain('ALPHA-MARKER');

  await page.locator('.cm-content').click();
  await page.keyboard.insertText('BETA-MARKER\n');
  await waitForDb(page, (db) => dbMainText(db).includes('BETA-MARKER'));
  expect(api.requests[1].body).not.toContain('BETA-MARKER'); // snapshot at click time

  release();
  await expect(status(page)).toHaveText('Compiled main.tex successfully');

  await page.reload();
  await expect(status(page)).toHaveText('Compiled main.tex successfully');
  const text = await editorText(page);
  expect(text).toContain('ALPHA-MARKER');
  expect(text).toContain('BETA-MARKER');
});
