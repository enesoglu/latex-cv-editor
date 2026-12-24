import { expect, test } from '@playwright/test';
import { dbActiveId, menuClick, openApp, readDb, status } from './helpers.mjs';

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
