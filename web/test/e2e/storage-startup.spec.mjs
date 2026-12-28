import { expect, test } from '@playwright/test';
import { status, stubApi } from './helpers.mjs';

test('blocked storage at startup offers a retry', async ({ page }) => {
  await page.addInitScript(() => {
    const open = indexedDB.open;
    indexedDB.open = () => {
      indexedDB.open = open;
      const request = {};
      queueMicrotask(() => request.onblocked?.());
      return request;
    };
  });
  await stubApi(page);
  await page.goto('/');
  await expect(status(page)).toContainText('Browser storage is blocked');
  await page.getByRole('button', { name: 'Retry storage' }).click();
  await expect(status(page)).toHaveText('Compiled main.tex successfully');
});
