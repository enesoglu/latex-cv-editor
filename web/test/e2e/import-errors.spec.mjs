import { expect, test } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { failedCompileResult, openApp, status } from './helpers.mjs';

const bar = (page) => page.locator('.bar-status');
const importFile = (page, buffer) => page.locator('#project-import-input')
  .setInputFiles({ name: 'cv.zip', mimeType: 'application/zip', buffer });

test('a failed import is visible after a failed compile', async ({ page }) => {
  await openApp(page, { compile: () => ({ json: failedCompileResult() }), settle: false });
  await expect(status(page)).toContainText('Compile failed');
  await expect(bar(page)).toContainText(/\d+ errors?/);
  await importFile(page, Buffer.from('not an archive'));
  await expect(bar(page)).toContainText('Import failed');
});

test('an archive that expands too far is refused before it is unpacked', async ({ page }) => {
  await openApp(page);
  const archive = zipSync({ 'photo.png': new Uint8Array(6 * 1024 * 1024), 'main.tex': strToU8('x') });
  // Broken photo data: unpacking it first would report the damage, not the size.
  archive.fill(0xff, 30 + 'photo.png'.length, 200);
  await importFile(page, Buffer.from(archive));
  await expect(status(page)).toHaveText('Import failed: File "photo.png" exceeds the 5 MB per-file limit.');
});
