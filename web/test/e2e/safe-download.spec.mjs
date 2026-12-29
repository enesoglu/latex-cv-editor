import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { failedCompileResult, okCompileResult, openApp, status } from './helpers.mjs';
import { buildPdf, zipBytes } from './fixtures.mjs';

const downloadBtn = (page) => page.locator('#pdf-download-btn');
const dialog = (page) => page.locator('.action-dialog');

function countDownloads(page) {
  const seen = [];
  page.on('download', (download) => seen.push(download));
  return seen;
}

async function importTex(page, text) {
  await page.locator('#project-import-input').setInputFiles({
    name: 'my-cv.tex',
    mimeType: 'application/x-tex',
    buffer: Buffer.from(text),
  });
  await expect(page.locator('#project-select option:checked')).toHaveText('my-cv');
}

test('a fresh PDF downloads in one click', async ({ page }) => {
  await openApp(page);
  await expect(downloadBtn(page)).toHaveText('Download PDF');
  const [download] = await Promise.all([page.waitForEvent('download'), downloadBtn(page).click()]);
  expect(download.suggestedFilename()).toBe('main.pdf');
  await expect(dialog(page)).toHaveCount(0);
});

test('an outdated PDF needs a confirmation until the next good compile', async ({ page }) => {
  await openApp(page, { compile: ({ index }) => ({ json: okCompileResult({ pages: index + 1 }) }) });
  const downloads = countDownloads(page);
  await page.keyboard.insertText('% edited\n');
  await expect(downloadBtn(page)).toHaveText('Download last working PDF');

  await downloadBtn(page).click();
  await expect(dialog(page)).toContainText('may not match your current source');
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(downloads).toHaveLength(0);

  await downloadBtn(page).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog(page).getByRole('button', { name: 'Download' }).click(),
  ]);
  expect(await readFile(await download.path())).toEqual(buildPdf(1));
  await expect(dialog(page)).toHaveCount(0);

  await page.locator('#recompile-btn').click();
  await expect(downloadBtn(page)).toHaveText('Download PDF');
});

test('a failed compile makes the PDF need a confirmation, even with the same source', async ({ page }) => {
  await openApp(page, { compile: ({ index }) => (index === 0 ? {} : { json: failedCompileResult() }) });
  const downloads = countDownloads(page);
  await page.locator('#recompile-btn').click();
  await expect(status(page)).toContainText('Compile failed');
  await expect(downloadBtn(page)).toHaveText('Download last working PDF');
  await downloadBtn(page).click();
  await expect(dialog(page)).toBeVisible();
  expect(downloads).toHaveLength(0);
});

test('an error in an included file names the file and opens it', async ({ page }) => {
  await openApp(page, {
    settle: 'Compile failed, 2 errors',
    compile: () => ({
      json: {
        ...failedCompileResult(),
        errors: [
          { file: 'main.tex', line: 4, message: 'Missing $ inserted.' },
          { file: 'sections/experience.tex', line: 2, message: 'Undefined control sequence.' },
        ],
      },
    }),
  });
  const items = page.locator('#error-panel .error-item');
  await expect(items.first()).toHaveText('Line 4Missing $ inserted.');
  await expect(items.nth(1)).toHaveText('Line 2sections/experience.tex: Undefined control sequence.');
  await items.nth(1).click();
  await expect(page.locator('#active-file-label')).toHaveText('sections/experience.tex');
  await expect(page.locator('.cm-activeLine')).toHaveText('Lead engineer at Example Corp.');
  await items.first().click();
  await expect(page.locator('#active-file-label')).toHaveText('main.tex');
});

test('import picks the engine from the main file', async ({ page }) => {
  await openApp(page);
  await importTex(page, '\\documentclass{article}\n\\usepackage{fontspec}\n\\begin{document}\nAlex Morgan\n\\end{document}\n');
  await expect(page.locator('#engine-select')).toHaveValue('xelatex');

  await page.locator('#project-import-input').setInputFiles({
    name: 'zipped.zip',
    mimeType: 'application/zip',
    buffer: zipBytes({
      'main.tex': '% !TEX program = xelatex\n\\documentclass{article}\n',
      'other.tex': 'Other\n',
    }),
  });
  await expect(page.locator('#project-select option:checked')).toHaveText('zipped');
  await expect(page.locator('#engine-select')).toHaveValue('xelatex');
});

test('warns about text cut off by an unescaped %, without blocking the compile', async ({ page }) => {
  const api = await openApp(page);
  const warning = page.locator('#percent-warning');
  await expect(warning).toBeHidden();
  await importTex(page, '\\documentclass{article}\n\\begin{document}\nAr-Ge ekibinde %40 hızlanma sağladım\n\\end{document}\n');
  await expect(warning).toHaveText('⚠ Text after % on line 3 will not appear. Write \\% instead.');
  await expect.poll(() => api.requests.length).toBe(2);
  await expect(downloadBtn(page)).toHaveText('Download PDF');

  await page.locator('.cm-line', { hasText: 'Ar-Ge' }).click();
  await page.keyboard.press('Home');
  await page.keyboard.insertText('\\%5, ');
  await expect(warning).toBeVisible();
  await page.keyboard.press('Shift+End');
  await page.keyboard.insertText('Ar-Ge ekibinde \\%40 hızlanma sağladım');
  await expect(warning).toBeHidden();
});

test('does not warn about a % that the bundled style prints', async ({ page }) => {
  await openApp(page);
  const warning = page.locator('#percent-warning');
  const body = '\\begin{document}\nHataları %60 azalttı\n\\end{document}\n';
  await importTex(page, `\\documentclass{article}\n${body}`);
  await expect(warning).toBeVisible();
  await importTex(page, `\\documentclass{article}\n\\usepackage[design=simple]{cvstyle}\n${body}`);
  await expect(page.locator('.cm-content')).toContainText('cvstyle');
  await expect(warning).toBeHidden();
});
