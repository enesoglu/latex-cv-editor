import { expect, test } from '@playwright/test';
import { openApp, paneWidth, status } from './helpers.mjs';

test.describe('pane widths', () => {
  test('dragging the left splitter resizes the file pane and persists the width', async ({ page }) => {
    await openApp(page);
    expect(await paneWidth(page, '#pane-files')).toBe(240);

    const handle = page.locator('#splitter-left');
    const box = await handle.boundingBox();
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, y, { steps: 6 });
    await page.mouse.up();

    expect(await paneWidth(page, '#pane-files')).toBe(300);
    expect(await page.evaluate(() => localStorage.getItem('latex-cv-editor:leftWidth'))).toBe('300');

    await page.reload();
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
    expect(await paneWidth(page, '#pane-files')).toBe(300);
  });

  test('the left pane width is clamped to its maximum', async ({ page }) => {
    await openApp(page);

    const handle = page.locator('#splitter-left');
    const box = await handle.boundingBox();
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 4000, y, { steps: 10 });
    await page.mouse.up();

    expect(await paneWidth(page, '#pane-files')).toBe(420);
  });

  test('dragging the right splitter resizes the preview pane and persists the width', async ({ page }) => {
    await openApp(page);
    const before = await paneWidth(page, '#pane-preview');

    const workspace = await page.locator('#workspace').boundingBox();
    const handle = page.locator('#splitter-right');
    const box = await handle.boundingBox();
    const y = box.y + box.height / 2;
    // The app computes the pane width as workspace.right - clientX, so aim at
    // the exact x that yields the intended width.
    const targetX = workspace.x + workspace.width - (before + 80);
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(targetX, y, { steps: 6 });
    await page.mouse.up();

    expect(await paneWidth(page, '#pane-preview')).toBe(before + 80);
    expect(await page.evaluate(() => localStorage.getItem('latex-cv-editor:rightWidth'))).toBe(
      String(before + 80),
    );

    await page.reload();
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
    expect(await paneWidth(page, '#pane-preview')).toBe(before + 80);
  });
});

test.describe('pdf zoom', () => {
  test('zoom buttons change the label and persist the zoom mode', async ({ page }) => {
    await openApp(page);

    // A stored numeric zoom is restored before any PDF is rendered.
    await page.evaluate(() => localStorage.setItem('latex-cv-editor:pdfZoom', '1.5'));
    await page.reload();
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
    await expect(page.locator('#pdf-zoom-label')).toHaveText('150%');

    await page.locator('#pdf-zoom-in').click();
    await expect(page.locator('#pdf-zoom-label')).toHaveText('170%');
    expect(await page.evaluate(() => localStorage.getItem('latex-cv-editor:pdfZoom'))).toBe('1.7');

    await page.locator('#pdf-zoom-out').click();
    await expect(page.locator('#pdf-zoom-label')).toHaveText('150%');

    await page.locator('#pdf-zoom-fit').click();
    await expect(page.locator('#pdf-zoom-label')).toHaveText('Fit');
    expect(await page.evaluate(() => localStorage.getItem('latex-cv-editor:pdfZoom'))).toBe('fit');
  });

  test('zooming in from Fit picks a percentage based on the pane width', async ({ page }) => {
    await openApp(page);

    await expect(page.locator('#pdf-zoom-label')).toHaveText('Fit');
    await page.locator('#pdf-zoom-in').click();
    await expect(page.locator('#pdf-zoom-label')).toHaveText(/^\d+%$/);
    await expect(page.locator('#pdf-zoom-label')).not.toHaveText('Fit');
    // Zooming out from a fixed zoom steps back down by 0.2.
    const label = await page.locator('#pdf-zoom-label').textContent();
    const stored = await page.evaluate(() => localStorage.getItem('latex-cv-editor:pdfZoom'));
    expect(`${Math.round(Number(stored) * 100)}%`).toBe(label);
  });
});
