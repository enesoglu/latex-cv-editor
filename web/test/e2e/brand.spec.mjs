import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import {
  dbActiveId,
  dbMainText,
  editName,
  failedCompileResult,
  fileItem,
  menuClick,
  okCompileResult,
  openApp,
  readDb,
  status,
  waitForDb,
} from './helpers.mjs';
import { buildPdf, pngBytes, TEMPLATES } from './fixtures.mjs';

test('follows the device until a theme choice and remembers the choice on reload', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await openApp(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Switch theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('keeps a failed save visible across a later validation message', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    window.restorePut = () => { IDBObjectStore.prototype.put = put; };
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'projects') throw new DOMException('Synthetic write failure', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  await page.keyboard.insertText('% unsaved edit');
  await expect(page.locator('.bar-status')).toContainText('Save failed');
  await menuClick(page, 'file', 'new-file-btn');
  await page.locator('.action-dialog input').fill('main.tex');
  await page.getByRole('button', { name: 'Create file' }).click();
  await page.locator('#project-menu-trigger').click();
  await expect(page.locator('#project-menu-panel')).toContainText('File "main.tex" already exists.');
  await expect(status(page)).toContainText('Synthetic write failure');
  await expect(page.locator('.bar-status')).toContainText('Save failed');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.restorePut());
  await page.keyboard.press('Control+s');
  await expect(page.locator('.bar-status')).toContainText('Saved');
  await waitForDb(page, (db) => dbMainText(db).includes('% unsaved edit'));
});

test('deletion requires confirmation, initially focuses Cancel and Escape leaves data intact', async ({ page }) => {
  await openApp(page);
  await menuClick(page, 'project', 'duplicate-project-btn');
  await expect(page.locator('.project-title')).toHaveText('Modern CV (Copy)');
  const before = await readDb(page);
  const id = dbActiveId(before);
  await menuClick(page, 'project', 'delete-project-btn');
  const dialog = page.getByRole('dialog', { name: 'Delete project' });
  await expect(dialog).toContainText('Modern CV (Copy)');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  expect((await readDb(page)).stores.projects.records).toHaveLength(2);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await menuClick(page, 'project', 'delete-project-btn');
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.locator('.project-title')).toHaveText('Modern CV');
  expect((await readDb(page)).stores.projects.records.map(({ key }) => key)).not.toContain(id);
});

test('phone pane switching keeps the live buffer before autosave', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await page.evaluate(() => {
    const editor = document.querySelector('.cm-content');
    editor.focus();
    document.execCommand('insertText', false, '% live phone buffer');
    document.querySelector('.phone-views button:nth-child(2)').click();
    document.querySelector('.phone-views button:nth-child(3)').click();
    document.querySelector('.phone-views button:nth-child(1)').click();
  });
  await expect(page.locator('.cm-content')).toContainText('% live phone buffer');
  await expect(page.locator('.bar-status')).toContainText('Saving');
});

test('uploading a file preserves edits typed while the browser reads it', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      await new Promise((resolve) => { window.finishUpload = resolve; });
      return read.call(this);
    };
  });
  await page.locator('#asset-upload-input').setInputFiles({
    name: 'notes.tex', mimeType: 'text/plain', buffer: Buffer.from('% New notes'),
  });
  await expect.poll(() => page.evaluate(() => typeof window.finishUpload)).toBe('function');
  await page.keyboard.insertText('% edit during upload');
  await page.evaluate(() => window.finishUpload());
  await expect(status(page)).toHaveText('Added 1 file to project');
  await waitForDb(page, (db) => dbMainText(db).includes('% edit during upload'));
});

test('keyboard can open and close the project menu and resize the pane', async ({ page }) => {
  await openApp(page);
  const trigger = page.locator('#project-menu-trigger');
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Tab');
  await expect(page.locator('#project-select')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  const separator = page.getByRole('separator', { name: 'Resize files' });
  await separator.focus();
  await expect(separator).toBeFocused();
  await page.keyboard.press('ArrowRight');
  expect((await page.locator('#pane-files').boundingBox()).width).toBe(236);
});

test('phone renders the PDF at full width after compiling in Code', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await page.locator('#recompile-btn').click();
  await expect(page.locator('#recompile-btn')).toBeEnabled();
  await page.getByRole('button', { name: 'PDF', exact: true }).click();
  await expect(page.locator('#preview-meta')).toHaveText(/^Page 1 of/);
  expect((await page.locator('.pdf-page-wrap').first().boundingBox()).width).toBeGreaterThan(300);
});

test('phone zooms in from the width that fits', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await page.getByRole('button', { name: 'PDF', exact: true }).click();
  const sheet = page.locator('.pdf-page-wrap').first();
  await expect.poll(async () => (await sheet.boundingBox())?.width ?? 0).toBeGreaterThan(300);
  const fit = (await sheet.boundingBox()).width;
  await page.reload();
  await expect(page.locator('#recompile-btn')).toBeEnabled();
  await page.locator('#project-menu-trigger').click();
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(async () => (await sheet.boundingBox())?.width ?? 0).toBeGreaterThan(fit);
});

test('opens and resizes when the browser blocks storage', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() { throw new DOMException('Blocked', 'SecurityError'); },
    });
  });
  await openApp(page);
  await page.getByRole('separator', { name: 'Resize files' }).focus();
  await page.keyboard.press('ArrowRight');
  expect((await page.locator('#pane-files').boundingBox()).width).toBe(236);
  await page.locator('#pdf-zoom-in').click();
  await expect(page.locator('#pdf-zoom-label')).toHaveText(/%$/);
});

test('closing a dialog returns the focus to its menu', async ({ page }) => {
  await openApp(page);
  for (const [menu, action] of [['project', 'rename-project-btn'], ['project', 'new-project-btn'], ['file', 'new-file-btn']]) {
    await menuClick(page, menu, action);
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.locator(`#${menu}-menu-trigger`)).toBeFocused();
  }
});

test('a press outside closes the menus', async ({ page }) => {
  await openApp(page);
  await page.locator('#project-menu-trigger').click();
  await page.locator('#pdf-scroll').click();
  await expect(page.locator('#project-menu-trigger')).toHaveAttribute('aria-expanded', 'false');
  await page.locator('#file-menu-trigger').click();
  await expect(page.locator('#new-file-btn')).toBeVisible();
  await page.locator('#pdf-scroll').click();
  await expect(page.locator('#new-file-btn')).toBeHidden();
});

for (const width of [360, 390, 768, 1440]) {
  test(`workspace fits ${width}px without horizontal page scroll`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openApp(page);
    if (width < 768) {
      for (const view of ['PDF', 'Files', 'Code']) {
        const button = page.getByRole('button', { name: view, exact: true });
        await button.click();
        expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      }
    } else {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
  });
}

test('wraps long lines in the LaTeX editor', async ({ page }) => {
  await openApp(page);
  const singleLineHeight = (await page.locator('.cm-content .cm-line').first().boundingBox()).height;
  await page.locator('.cm-content').click();
  await page.keyboard.insertText(`${'longword '.repeat(60)}\n`);
  await expect(page.locator('.cm-content')).toHaveClass(/cm-lineWrapping/);
  const wrappedLineHeight = await page.evaluate(() => {
    const lines = Array.from(document.querySelectorAll('.cm-content .cm-line'));
    return Math.max(...lines.map((line) => line.getBoundingClientRect().height));
  });
  expect(wrappedLineHeight).toBeGreaterThan(singleLineHeight * 1.5);
  const overflow = await page.evaluate(() => {
    const scroller = document.querySelector('.cm-scroller');
    return scroller.scrollWidth - scroller.clientWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test('separates Add file from File actions and returns focus on dialog close', async ({ page }) => {
  await openApp(page);
  const addTrigger = page.locator('#file-menu-trigger');
  const actionsTrigger = page.locator('#file-actions-menu-trigger');
  await expect(addTrigger).toHaveText('Add file');
  await expect(actionsTrigger).toHaveText('File actions');

  await addTrigger.click();
  await expect(page.locator('#new-file-btn')).toBeVisible();
  await expect(page.locator('#upload-asset-btn')).toBeVisible();
  await expect(page.locator('#rename-file-btn')).toBeHidden();
  await expect(page.locator('#set-main-btn')).toBeHidden();
  await expect(page.locator('#delete-file-btn')).toBeHidden();

  await actionsTrigger.click();
  await expect(page.locator('#rename-file-btn')).toBeVisible();
  await expect(page.locator('#set-main-btn')).toBeVisible();
  await expect(page.locator('#delete-file-btn')).toBeVisible();
  await expect(page.locator('#new-file-btn')).toBeHidden();

  await page.locator('#rename-file-btn').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(actionsTrigger).toBeFocused();
});

test('shows quiet main label on the main file for sighted users and screen readers', async ({ page }) => {
  await openApp(page);
  const mainBtn = page.getByRole('button', { name: 'main.tex main' });
  await expect(mainBtn).toBeVisible();
  await expect(mainBtn.locator('.file-main')).toBeVisible();
  await expect(mainBtn.locator('.file-main')).toHaveText('main');
  await expect(fileItem(page, 'sections/experience.tex').locator('.file-main')).toHaveCount(0);

  await fileItem(page, 'sections/experience.tex').click();
  await menuClick(page, 'file-actions', 'set-main-btn');
  await expect(page.getByRole('button', { name: 'sections/experience.tex main' })).toBeVisible();
  await expect(fileItem(page, 'main.tex').locator('.file-main')).toHaveCount(0);
});

test('shows multi-page CV warning without opening the log, keeps it on failed recompile, and hides it for one page', async ({ page }) => {
  await openApp(page, {
    compile: ({ manifest, index }) => {
      if (index === 0) return { json: okCompileResult({ manifest, pages: 2 }) };
      if (index === 1) return { json: failedCompileResult() };
      return { json: okCompileResult({ manifest, pages: 1 }) };
    },
  });
  await expect(page.locator('#error-panel-body')).toBeHidden();
  await expect(page.locator('#page-warning')).toBeVisible();
  await expect(page.locator('#page-warning')).toContainText('⚠');
  await expect(page.locator('#page-warning')).toContainText('CV is more than one page');
  await expect(page.locator('#compile-meta')).toContainText('2 pages');

  await page.locator('#recompile-btn').click();
  await expect(page.locator('#recompile-btn')).toBeEnabled();
  await expect(page.locator('#page-warning')).toBeVisible();
  // The failed run's own details, not the ones of the PDF that is still shown.
  await expect(page.locator('#compile-meta')).toHaveText(/\(2\.3s\) · 20 MB RSS$/);

  await page.locator('#recompile-btn').click();
  await expect(page.locator('#recompile-btn')).toBeEnabled();
  await expect(page.locator('#page-warning')).toBeHidden();
  await expect(page.locator('#compile-meta')).toContainText('1 page');
});

test('shows file count and size limits at the end of the file list and flags when passed', async ({ page }) => {
  await openApp(page);
  const limits = page.locator('#file-list #file-limits');
  await expect(limits).toBeVisible();
  await expect(limits).toContainText('2 of 50 files');
  await expect(limits).toContainText('of 10 MB');
  await expect(limits).not.toHaveClass(/failure/);

  const chunk = Buffer.alloc(4 * 1024 * 1024, 1);
  await page.setInputFiles('#asset-upload-input', [
    { name: 'a.pdf', mimeType: 'application/pdf', buffer: chunk },
    { name: 'b.pdf', mimeType: 'application/pdf', buffer: chunk },
    { name: 'c.pdf', mimeType: 'application/pdf', buffer: chunk },
  ]);
  await expect(limits).toHaveClass(/failure/);
  await expect(limits).toContainText('5 of 50 files');
  await expect(limits).toContainText('12.0 of 10 MB');
  await expect(limits).toContainText('Over size limit');
});

test('error and log panel opens and closes anytime on desktop and shows last PDF details when closed', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page);

  const toggle = page.locator('#toggle-error-panel-btn');
  await expect(page.locator('#error-panel-body')).toBeHidden();
  await expect(page.locator('#compile-meta')).toBeVisible();
  await expect(page.locator('#compile-meta')).toHaveText(/pdflatex · .+ \(1\.2s\) · 1 page/);
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(await toggle.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#error-panel-body')).toBeVisible();
  await expect(page.locator('#full-log-view')).toBeVisible();

  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#error-panel-body')).toBeHidden();

  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#error-panel-body')).toBeVisible();
});

test('preserves expand and collapse choices made while a compile is running', async ({ page }) => {
  let releaseFirst;
  let releaseSecond;
  const holdFirst = new Promise((resolve) => { releaseFirst = resolve; });
  const holdSecond = new Promise((resolve) => { releaseSecond = resolve; });

  await openApp(page, {
    compile: ({ manifest, index }) => {
      if (index === 1) return { hold: holdFirst, then: { json: okCompileResult({ manifest }) } };
      if (index === 2) return { hold: holdSecond, then: { json: failedCompileResult() } };
      return { json: okCompileResult({ manifest }) };
    },
  });

  const toggle = page.locator('#toggle-error-panel-btn');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');

  // Expand while a successful compile is in flight: stays expanded on completion.
  await page.locator('#recompile-btn').click();
  await expect(page.locator('#recompile-btn')).toBeDisabled();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  releaseFirst();
  await expect(page.locator('#recompile-btn')).toBeEnabled();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#error-panel-body')).toBeVisible();
  await expect(page.locator('#full-log-view')).toBeVisible();

  // Collapse while a failing compile is in flight: stays collapsed on completion.
  await page.locator('#recompile-btn').click();
  await expect(page.locator('#recompile-btn')).toBeDisabled();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  releaseSecond();
  await expect(page.locator('#recompile-btn')).toBeEnabled();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#error-panel-body')).toBeHidden();
  await expect(page.locator('#error-count-badge')).toHaveText('2 errors');
});

test('shows visible confirmations for actions, announces once per action with repeat and expiry, and keeps errors', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openApp(page);
  const bar = page.locator('.bar-status');

  await page.evaluate(() => {
    const el = document.getElementById('status-msg');
    window.__liveUpdates = [];
    new MutationObserver(() => {
      window.__liveUpdates.push(el.textContent);
    }).observe(el, { childList: true, characterData: true, subtree: true });
  });

  // Autosave emits a timed and announced confirmation after persistence.
  await page.keyboard.insertText('% saved check\n');
  await waitForDb(page, (db) => dbMainText(db).includes('% saved check'));
  await expect(bar).toHaveAttribute('data-notice', 'true');
  await expect(bar).toContainText('Saved locally');
  await expect(status(page)).toHaveText('Saved locally');

  // Engine changed
  await page.locator('#project-menu-trigger').click();
  await page.selectOption('#engine-select', 'xelatex');
  await expect(bar).toContainText('Switched engine to xelatex');

  // File added
  await editName(page, 'file', 'new-file-btn', 'sections/skills.tex');
  await expect(bar).toContainText('Created sections/skills.tex');

  // File renamed
  await editName(page, 'file-actions', 'rename-file-btn', 'sections/tech.tex');
  await expect(bar).toContainText('Renamed sections/skills.tex to sections/tech.tex');

  // Main file set
  await menuClick(page, 'file-actions', 'set-main-btn');
  await expect(bar).toContainText('Set sections/tech.tex as main entry file');

  // File deleted
  await menuClick(page, 'file-actions', 'delete-file-btn');
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(bar).toContainText('Deleted sections/tech.tex');

  // Project exported
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    menuClick(page, 'project', 'export-zip-btn'),
  ]);
  expect(download.suggestedFilename()).toBe('modern-cv.zip');
  await expect(bar).toContainText('Exported modern-cv.zip');

  // Snippet copied + exact single live update per action + repeat + expiry + independent errors
  await page.setInputFiles('#asset-upload-input', {
    name: 'photo.png', mimeType: 'image/png', buffer: pngBytes(4, 4),
  });
  await expect(bar).toContainText('Added 1 file to project');
  await expect(page.locator('#asset-viewer h4')).toHaveText('photo.png');
  await waitForDb(page, (db) =>
    db.stores.projects.records.some((r) => r.value.files.some((f) => f.path === 'photo.png')),
  );
  await expect(page.locator('[role="status"]')).toHaveCount(1);

  await page.clock.install();
  await page.evaluate(() => { window.__liveUpdates = []; });
  await page.evaluate(() => {
    document.querySelector('#asset-viewer button').click();
  });
  await expect(bar).toContainText('Copied snippet for photo.png');
  await expect.poll(() => page.evaluate(() => window.__liveUpdates)).toEqual([
    'Copied snippet for photo.png',
  ]);
  await expect(page.locator('#project-menu-panel')).toContainText('Copied snippet for photo.png');

  // Repeat the same copy before expiry: produces one fresh live update.
  await page.evaluate(() => {
    document.querySelector('#asset-viewer button').click();
  });
  await expect.poll(() => page.evaluate(() => window.__liveUpdates)).toEqual([
    'Copied snippet for photo.png',
    'Copied snippet for photo.png',
  ]);

  // Expiry clears top-bar notice, Project menu confirmation, and live region.
  await page.clock.runFor(4100);
  await expect(bar).not.toContainText('Copied snippet for photo.png');
  await expect(bar).toHaveAttribute('data-notice', 'false');
  await expect(bar).toContainText('Saved');
  await expect(page.locator('#project-menu-panel')).not.toContainText('Copied snippet for photo.png');
  await expect(status(page)).toHaveText('');
  await expect.poll(() => page.evaluate(() => window.__liveUpdates)).toEqual([
    'Copied snippet for photo.png',
    'Copied snippet for photo.png',
    '',
  ]);

  // Repeat copy after expiry: produces one fresh live update again.
  await page.evaluate(() => {
    document.querySelector('#asset-viewer button').click();
  });
  await expect(bar).toContainText('Copied snippet for photo.png');
  await expect.poll(() => page.evaluate(() => window.__liveUpdates)).toEqual([
    'Copied snippet for photo.png',
    'Copied snippet for photo.png',
    '',
    'Copied snippet for photo.png',
  ]);

  await page.clock.runFor(4100);
  await expect(bar).toHaveAttribute('data-notice', 'false');

  // Project rename keeps its status-only behavior without adding a top-bar notice.
  await editName(page, 'project', 'rename-project-btn', 'Updated CV');
  await expect(status(page)).toHaveText('Renamed project to "Updated CV"');
  await expect(bar).toHaveAttribute('data-notice', 'false');

  // Mixed upload keeps the skipped-file error alongside the upload confirmation and through expiry.
  await page.setInputFiles('#asset-upload-input', [
    { name: 'bad.xyz', mimeType: 'text/plain', buffer: Buffer.from('bad') },
    { name: 'extra.tex', mimeType: 'text/x-tex', buffer: Buffer.from('% extra\n') },
  ]);
  await expect(bar).toContainText('Skipped "bad.xyz"');
  await expect(bar).toContainText('Added 1 file to project');
  await page.clock.runFor(4100);
  await expect(bar).not.toContainText('Added 1 file to project');
  await expect(bar).toContainText('Skipped "bad.xyz"');
  await expect(page.locator('#project-menu-panel')).toContainText('Skipped "bad.xyz"');

  await page.setInputFiles('#project-import-input', {
    name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a cv'),
  });
  await expect(bar).toContainText('Import failed:');
  await page.clock.runFor(5000);
  await expect(bar).toContainText('Import failed:');
});

test('shows visible Unsaved changes warning with keyboard Try again, announces save, and restores focus', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    window.restorePut = () => { IDBObjectStore.prototype.put = put; };
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'projects') throw new DOMException('Synthetic write failure', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });

  await page.keyboard.insertText('% unsaved visible');
  const warning = page.locator('#save-warning');
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('Unsaved changes');
  await expect(page.locator('#retry-save-btn')).toBeVisible();

  await page.evaluate(() => window.restorePut());
  await page.locator('#retry-save-btn').focus();
  await page.keyboard.press('Enter');
  await expect(warning).toBeHidden();
  await expect(page.locator('.bar-status')).toHaveAttribute('data-notice', 'true');
  await expect(page.locator('.bar-status')).toContainText('Saved locally');
  await expect(status(page)).toHaveText('Saved locally');
  await expect(page.locator('.cm-content')).toBeFocused();
  await waitForDb(page, (db) => dbMainText(db).includes('% unsaved visible'));
});

test('keeps export confirmation visible and announced alongside a save error on mobile views', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'projects') throw new DOMException('Synthetic write failure', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });

  await page.locator('.cm-content').click();
  await page.keyboard.insertText('% mobile unsaved');
  await expect(page.locator('#save-warning')).toBeVisible();

  await page.getByRole('button', { name: 'Files', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    menuClick(page, 'project', 'export-zip-btn'),
  ]);
  expect(download.suggestedFilename()).toBe('modern-cv.zip');
  await expect(page.locator('#save-warning')).toBeVisible();
  await expect(page.locator('.bar-status')).toBeVisible();
  await expect(page.locator('.bar-status')).toContainText('Exported modern-cv.zip');
  await expect(status(page)).toContainText('Exported modern-cv.zip');
  await expect(status(page)).toContainText('Synthetic write failure');

  await page.getByRole('button', { name: 'PDF', exact: true }).click();
  await expect(page.locator('.bar-status')).toBeVisible();
  await expect(page.locator('.bar-status')).toContainText('Exported modern-cv.zip');
});

test('reports clipboard failure instead of confirming Copied', async ({ page }) => {
  await openApp(page);
  await page.setInputFiles('#asset-upload-input', {
    name: 'photo.png', mimeType: 'image/png', buffer: pngBytes(4, 4),
  });
  await expect(page.locator('#asset-viewer h4')).toHaveText('photo.png');

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')) },
    });
  });
  await page.getByRole('button', { name: 'Copy LaTeX snippet' }).click();
  await expect(page.locator('.bar-status')).toContainText('Could not copy snippet for photo.png');
  await expect(page.locator('.bar-status')).not.toContainText('Copied');
  await expect(status(page)).toContainText('Could not copy snippet for photo.png');
});

test('clears a previous project notice when opening another project', async ({ page }) => {
  await openApp(page);
  await menuClick(page, 'project', 'duplicate-project-btn');
  await expect(page.locator('.project-title')).toHaveText('Modern CV (Copy)');

  await page.locator('#project-menu-trigger').click();
  await page.selectOption('#engine-select', 'xelatex');
  await expect(page.locator('.bar-status')).toContainText('Switched engine to xelatex');

  await page.locator('#project-menu-trigger').click();
  await page.selectOption('#project-select', { label: 'Modern CV' });
  await expect(page.locator('.project-title')).toHaveText('Modern CV');
  await expect(page.locator('.bar-status')).not.toContainText('Switched engine to xelatex');
  await expect(page.locator('.bar-status')).toHaveAttribute('data-notice', 'false');
});

test('template cards name their engine in quiet text and phone menu shows zoom level', async ({ page }) => {
  await openApp(page);
  await menuClick(page, 'project', 'new-project-btn');
  const cards = page.locator('.template-card');
  await expect(cards.nth(0).locator('.template-engine')).toBeVisible();
  await expect(cards.nth(0).locator('.template-engine')).toHaveText('pdfLaTeX');
  await expect(cards.nth(1).locator('.template-engine')).toBeVisible();
  await expect(cards.nth(1).locator('.template-engine')).toHaveText('XeLaTeX');
  await page.keyboard.press('Escape');

  await page.setViewportSize({ width: 390, height: 844 });
  const menuPanel = page.locator('#project-menu-panel');
  await page.locator('#project-menu-trigger').click();
  await expect(page.locator('#phone-zoom-label')).toBeVisible();
  await expect(page.locator('#phone-zoom-label')).toHaveText('Fit');

  await menuPanel.getByRole('button', { name: 'Zoom in' }).click();
  await page.locator('#project-menu-trigger').click();
  await expect(page.locator('#phone-zoom-label')).toHaveText(/^\d+%$/);

  await menuPanel.getByRole('button', { name: 'Fit width' }).click();
  await page.locator('#project-menu-trigger').click();
  await expect(page.locator('#phone-zoom-label')).toHaveText('Fit');
});

test('accepts the first PDF when zoom changes during rendering', async ({ page }) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      if (type === '2d' && !window.zoomedDuringRender && document.querySelector('#pdf-zoom-in')) {
        const scroll = document.querySelector('#pdf-scroll');
        const padding = parseFloat(getComputedStyle(scroll).paddingInlineStart);
        const fitScale = (scroll.clientWidth - 2 * padding) / 595;
        window.zoomedDuringRender = `${Math.round((fitScale + 0.2) * 100)}%`;
        document.querySelector('#pdf-zoom-in').click();
      }
      return getContext.call(this, type, ...args);
    };
  });

  await openApp(page, { compile: () => ({ json: okCompileResult({ pages: 2 }) }) });
  const zoom = await page.evaluate(() => window.zoomedDuringRender);
  expect(zoom).toMatch(/^\d+%$/);
  await expect(page.locator('#pdf-pages canvas')).toHaveCount(2);
  await expect(page.locator('#pdf-zoom-label')).toHaveText(zoom);
  await expect(page.locator('#pdf-download-btn')).toBeEnabled();
  await expect(page.locator('#compile-meta')).toContainText('2 pages');
  await expect(page.locator('#page-warning')).toBeVisible();
});

test('accepts a replacement PDF when fit width changes during rendering', async ({ page }) => {
  await page.addInitScript(() => {
    const Observer = window.ResizeObserver;
    window.ResizeObserver = class extends Observer {
      constructor(callback) {
        super(callback);
        this.notify = () => callback([]);
      }
      observe(el, ...args) {
        if (el.id === 'pdf-scroll') window.notifyPdfResize = this.notify;
        else super.observe(el, ...args);
      }
    };
  });
  await openApp(page, {
    compile: ({ index }) => ({ json: okCompileResult({ pages: index === 0 ? 1 : 2 }) }),
  });

  await page.evaluate(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...args) {
      HTMLCanvasElement.prototype.getContext = getContext;
      document.querySelector('#pdf-scroll').style.width = '280px';
      // Deliver the fit-width resize debounce before the in-flight render completes.
      const setTimeout = window.setTimeout;
      window.setTimeout = (fn, delay, ...args) => {
        if (delay !== 120) return setTimeout(fn, delay, ...args);
        fn();
        return 0;
      };
      try {
        window.notifyPdfResize();
      } finally {
        window.setTimeout = setTimeout;
      }
      return getContext.apply(this, args);
    };
  });
  await page.locator('#recompile-btn').click();
  await expect(page.locator('#recompile-btn')).toBeEnabled();
  await expect(page.locator('#pdf-pages canvas')).toHaveCount(2);
  await expect.poll(async () => (await page.locator('.pdf-page-wrap').first().boundingBox()).width)
    .toBeLessThan(280);
  await expect(page.locator('#compile-meta')).toContainText('2 pages');
  await expect(page.locator('#page-warning')).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#pdf-download-btn').click(),
  ]);
  expect(await readFile(await download.path())).toEqual(buildPdf(2));
});

test('keeps the last PDF and its download bytes when a replacement cannot render', async ({ page }) => {
  await openApp(page, {
    compile: ({ index }) => ({
      json: index === 0 ? okCompileResult({ pages: 2 }) : {
        ...okCompileResult(),
        pdfBase64: Buffer.from('Invalid PDF data').toString('base64'),
      },
    }),
  });

  await page.locator('#recompile-btn').click();
  await expect(page.locator('#recompile-btn')).toBeEnabled();
  await expect(status(page)).toContainText('Failed to render PDF');
  await expect(page.locator('#pdf-pages canvas')).toHaveCount(2);
  await expect(page.locator('#compile-meta')).toHaveText('');
  await expect(page.locator('#page-warning')).toBeVisible();
  const sheet = page.locator('.pdf-page-wrap').first();
  const width = (await sheet.boundingBox()).width;
  await page.locator('#pdf-zoom-in').click();
  await expect.poll(async () => (await sheet.boundingBox())?.width ?? 0).toBeGreaterThan(width);
  await page.locator('#pdf-download-btn').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.action-dialog').getByRole('button', { name: 'Download' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('main.pdf');
  expect(await readFile(await download.path())).toEqual(buildPdf(2));
});

test('Ctrl+S announces a successful save retry once and expires its confirmation', async ({ page }) => {
  let finishCompile;
  const hold = new Promise((resolve) => { finishCompile = resolve; });
  const api = await openApp(page, { compile: ({ index }) => index === 1 ? { hold } : {} });
  await failProjectSaves(page);
  await page.keyboard.insertText('% retry with Ctrl+S');
  await expect(page.locator('#save-warning')).toBeVisible();

  await page.clock.install();
  await observeLiveAdditions(page);
  await page.evaluate(() => window.restorePut());
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-warning')).toBeHidden();
  await expect(page.locator('.bar-status .bar-notice')).toHaveText('Saved locally');
  await expect.poll(() => liveAdditions(page)).toContain('Saved locally');
  await waitForDb(page, (db) => dbMainText(db).includes('% retry with Ctrl+S'));
  await expect.poll(() => api.requests.length).toBe(2);
  finishCompile();
  await expect(page.locator('#recompile-btn')).toBeEnabled();
  await page.clock.runFor(4100);
  await expect(page.locator('.bar-status .bar-notice')).toHaveCount(0);
  expect((await liveAdditions(page)).filter((text) => text === 'Saved locally')).toHaveLength(1);
});

test('shows and announces a failed copy alongside a save error and clears the old copy confirmation', async ({ page }) => {
  await openApp(page);
  await failProjectSaves(page);
  await page.keyboard.insertText('% unsaved before copy');
  await expect(page.locator('#save-warning')).toBeVisible();
  await page.setInputFiles('#asset-upload-input', [
    { name: 'portrait.png', mimeType: 'image/png', buffer: pngBytes(4, 4) },
    { name: 'photo.png', mimeType: 'image/png', buffer: pngBytes(4, 4) },
  ]);

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.resolve() },
    });
  });
  const copy = page.getByRole('button', { name: 'Copy LaTeX snippet' });
  await copy.click();
  await expect(page.locator('.bar-status .bar-notice')).toHaveText('Copied snippet for photo.png');
  await fileItem(page, 'portrait.png').click();
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException('Denied', 'NotAllowedError'));
  });
  await copy.click();
  await expect(page.locator('.bar-status')).toContainText('Could not copy snippet for portrait.png');
  await expect(page.locator('.bar-status')).not.toContainText('Copied snippet');
  await expect(page.locator('#save-warning')).toBeVisible();
  await expect(status(page)).toContainText('Could not copy snippet for portrait.png');
  await expect(status(page)).toContainText('Synthetic write failure');
  await expect(status(page)).not.toContainText('Copied snippet');
});

test('announces a skipped file last in a mixed upload and announces the confirmation only once if saving fails', async ({ page }) => {
  await openApp(page);
  await observeLiveAdditions(page);

  await page.setInputFiles('#asset-upload-input', [
    { name: 'extra.tex', mimeType: 'text/x-tex', buffer: Buffer.from('% extra\n') },
    { name: 'bad.xyz', mimeType: 'text/plain', buffer: Buffer.from('bad') },
  ]);
  const bar = page.locator('.bar-status');
  await expect(bar).toContainText('Added 1 file to project');
  await expect(bar).toContainText('Skipped "bad.xyz"');
  await expect(status(page)).toContainText('Skipped "bad.xyz"');
  await expect.poll(async () => (await liveAdditions(page))
    .filter((text) => text.includes('Added 1 file to project'))).toEqual(['Added 1 file to project']);

  await waitForDb(page, (db) => db.stores.projects.records[0].value.files.some((file) => file.path === 'extra.tex'));
  await failProjectSaves(page);
  await page.keyboard.insertText('% fail while the upload confirmation is visible');
  await expect(page.locator('#save-warning')).toBeVisible();
  await expect(bar).toContainText('Added 1 file to project');
  await expect(status(page)).toContainText('Synthetic write failure');
  await expect.poll(async () => (await liveAdditions(page))
    .filter((text) => text.includes('Added 1 file to project'))).toEqual(['Added 1 file to project']);
});

test('sends near-limit projects to the server and reports its size rejection', async ({ page }) => {
  const api = await openApp(page, {
    compile: ({ index }) => index === 2 ? { status: 413, error: 'Request too large' } : {},
  });
  const max = 10 * 1024 * 1024;
  const existingBytes = TEMPLATES[0].files.reduce((total, file) => total + Buffer.byteLength(file.content), 0);
  const first = 5 * 1024 * 1024;
  await page.setInputFiles('#asset-upload-input', [
    { name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(first) },
    { name: 'b.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(max - first - existingBytes - 900) },
  ]);
  await expect(page.locator('.bar-status')).toContainText('Added 2 files to project');
  await expect(page.locator('#file-limits')).toContainText('Over size limit (includes request overhead)');
  await page.locator('#recompile-btn').click();
  await expect.poll(() => api.requests.length).toBe(2);
  expect(Buffer.byteLength(api.requests[1].body)).toBeLessThanOrEqual(max);
  await expect(page.locator('#recompile-btn')).toBeEnabled();
  await page.locator('#recompile-btn').click();
  await expect(status(page)).toHaveText('Request too large');
  expect(api.requests).toHaveLength(3);
});

test('the empty preview says what is going on', async ({ page }) => {
  let finishCompile;
  const hold = new Promise((resolve) => { finishCompile = resolve; });
  await openApp(page, {
    settle: false,
    compile: ({ index }) => index === 0 ? { hold, then: { json: failedCompileResult() } } : {},
  });
  const message = page.locator('#pdf-message');
  await expect(message).toHaveText('Compiling your CV...');
  finishCompile();
  await expect(message).toHaveText('Your CV has an error, so there is no PDF yet. Fix it and click Recompile.');
  await expect(status(page)).toHaveText('Compile failed, 2 errors');
  await page.locator('#recompile-btn').click();
  await expect(page.locator('#pdf-pages canvas')).toHaveCount(1);
  await expect(message).toBeHidden();
});

test('says when the PDF is older than the source', async ({ page }) => {
  await openApp(page, {
    compile: ({ index }) => ({ json: index === 1 ? failedCompileResult() : okCompileResult() }),
  });
  const outdated = page.locator('#pdf-outdated');
  await expect(outdated).toBeHidden();
  await page.locator('.cm-content').click();
  await page.keyboard.insertText('% newer');
  await expect(outdated).toBeVisible();
  await page.locator('#recompile-btn').click();
  await expect(status(page)).toHaveText('Compile failed, 2 errors');
  await expect(outdated).toBeVisible();
  await page.locator('#recompile-btn').click();
  await expect(outdated).toBeHidden();
});

test('a new CV opens at the top', async ({ page }) => {
  const long = Array.from({ length: 200 }, (_, i) => `% template line ${i}`).join('\n');
  const [first, ...rest] = TEMPLATES;
  await openApp(page, {
    templates: [{ ...first, files: first.files.map((file) => ({ ...file, content: `${file.content}\n${long}` })) }, ...rest],
  });
  await page.locator('.cm-content').click();
  await page.keyboard.insertText('% old cv\n');
  await page.keyboard.press('Control+End');
  const scrollTop = () => page.locator('.cm-scroller').evaluate((el) => el.scrollTop);
  await expect.poll(scrollTop).toBeGreaterThan(500);
  await page.locator('#project-menu-trigger').click();
  await page.locator('#new-project-btn').click();
  await page.locator('#new-project-name').fill('New CV');
  await page.locator('#template-modal button[type="submit"]').first().click();
  await expect(page.locator('.project-title')).toHaveText('New CV');
  await expect(page.locator('.cm-content')).not.toContainText('% old cv');
  await expect(page.locator('#recompile-btn')).toBeEnabled();
  expect(await scrollTop()).toBe(0);
});

test('the privacy page follows the chosen theme and leads back to the editor', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/privacy.html');
  const paper = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(await paper()).toBe('rgb(14, 14, 14)');
  await page.evaluate(() => localStorage.setItem('latex-cv-editor:theme', 'light'));
  await page.reload();
  expect(await paper()).toBe('rgb(255, 255, 255)');
  await expect(page.getByRole('link', { name: 'Back to the editor', exact: true })).toHaveAttribute('href', '/');
});

function failProjectSaves(page) {
  return page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    window.restorePut = () => { IDBObjectStore.prototype.put = put; };
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'projects') throw new DOMException('Synthetic write failure', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
}

function observeLiveAdditions(page) {
  return page.evaluate(() => {
    const status = document.getElementById('status-msg');
    window.liveAdditions = [];
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) window.liveAdditions.push(node.textContent);
      }
    }).observe(status, { childList: true, subtree: true });
  });
}

function liveAdditions(page) {
  return page.evaluate(() => window.liveAdditions);
}
