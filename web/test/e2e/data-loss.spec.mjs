import { expect, test } from '@playwright/test';
import { openApp, readDb, status, waitForDb } from './helpers.mjs';

const editor = (page) => page.locator('.cm-content');
const sources = (db) => db.stores.projects.records.map((record) => ({
  name: record.value.name,
  text: record.value.files.map((file) => file.text ?? '').join(''),
}));

async function type(page, marker) {
  await editor(page).focus();
  await page.keyboard.insertText(`%% ${marker}\n`);
}

test('text typed just before a reload survives it', async ({ page }) => {
  await openApp(page);
  page.on('dialog', (dialog) => void dialog.accept());
  await type(page, 'JUST BEFORE RELOAD');
  await page.reload();
  await expect(editor(page)).toContainText('JUST BEFORE RELOAD');
});

test('two tabs editing one project keep both versions', async ({ page, context }) => {
  await openApp(page);
  const second = await context.newPage();
  await openApp(second);
  await type(page, 'FROM THE FIRST TAB');
  await waitForDb(page, (db) => sources(db).some((p) => p.text.includes('FROM THE FIRST TAB')));
  await type(second, 'FROM THE SECOND TAB');
  await expect(status(second)).toContainText('was changed in another tab');
  await waitForDb(second, (db) => sources(db).some((p) => p.text.includes('FROM THE SECOND TAB')));
  const saved = sources(await readDb(page));
  expect(saved).toHaveLength(2);
  expect(saved.filter((p) => p.text.includes('FROM THE FIRST TAB'))).toHaveLength(1);
  expect(saved.find((p) => p.text.includes('FROM THE SECOND TAB')).name).toBe('Modern CV (this tab)');

  // Further edits stay in the copy.
  await type(second, 'MORE FROM THE SECOND TAB');
  await waitForDb(second, (db) => sources(db).some((p) => p.text.includes('MORE FROM THE SECOND TAB')));
  expect(sources(await readDb(page))).toHaveLength(2);
});
