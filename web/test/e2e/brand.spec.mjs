import { expect, test } from '@playwright/test';
import { dbActiveId, dbMainText, menuClick, openApp, readDb, status, waitForDb } from './helpers.mjs';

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
