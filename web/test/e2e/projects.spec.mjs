import { readFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { expect, test } from '@playwright/test';
import {
  acceptPrompt,
  dismissDialog,
  editorText,
  fileItem,
  fileList,
  openApp,
  status,
  statusSeen,
} from './helpers.mjs';
import { byteLength, CLASSIC_TEX, fmtBytes, MAIN_TEX, pngBytes, TEMPLATES, zipBytes } from './fixtures.mjs';

const MAIN_SIZE = byteLength(TEMPLATES[0].files[0].content);

async function selectedProjectName(page) {
  return page.$eval('#project-select', (el) => el.selectedOptions[0].textContent);
}

const IMPORT_MAIN_TEX = [
  '\\documentclass{article}',
  '\\begin{document}',
  'Imported zip CV.',
  '\\end{document}',
  '',
].join('\n');

test.describe('templates', () => {
  test('seeds the offline fallback template when the API is down', async ({ page }) => {
    await openApp(page, {
      templatesFail: true,
      loaded: 'Loaded project "Minimal ATS Resume"',
      settle: 'Compiled main.tex successfully',
    });

    await expect(page.locator('#project-select option')).toHaveText('Minimal ATS Resume');
    expect(await editorText(page)).toContain('\\documentclass[11pt,a4paper]{article}');

    await page.locator('#new-project-btn').click();
    const cards = page.locator('.template-card');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('Minimal ATS Resume');
    await expect(cards.first()).toContainText('pdflatex');
    await expect(cards.first()).toContainText('Clean single-page engineering resume (offline fallback).');
  });

  test('modal opens focused and closes via button and backdrop', async ({ page }) => {
    await openApp(page);

    await page.locator('#new-project-btn').click();
    await expect(page.locator('#template-modal')).toBeVisible();
    await expect(page.locator('#new-project-name')).toBeFocused();
    const cards = page.locator('.template-card');
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0)).toContainText('Modern CV');
    await expect(cards.nth(0)).toContainText('pdflatex');
    await expect(cards.nth(1)).toContainText('Classic CV');
    await expect(cards.nth(1)).toContainText('xelatex');

    await page.locator('#template-modal-close').click();
    await expect(page.locator('#template-modal')).toBeHidden();

    await page.locator('#new-project-btn').click();
    await page.locator('#template-modal').click({ position: { x: 8, y: 8 } }); // backdrop
    await expect(page.locator('#template-modal')).toBeHidden();
  });

  test('creates a project from a template with a custom name and compiles it', async ({ page }) => {
    const api = await openApp(page);

    await page.locator('#new-project-btn').click();
    await page.locator('#new-project-name').fill('Test CV');
    await page.locator('.template-card', { hasText: 'Classic CV' }).click();

    await expect(page.locator('#template-modal')).toBeHidden();
    await expect(status(page)).toHaveText('Compiled cv.tex successfully');
    await expect(page.locator('#project-select option')).toHaveText(['Test CV', 'Modern CV']);
    expect(await selectedProjectName(page)).toBe('Test CV');
    await expect(page.locator('#engine-select')).toHaveValue('xelatex');
    await expect(page.locator('#active-file-label')).toHaveText('cv.tex');
    expect(await editorText(page)).toBe(CLASSIC_TEX);
    expect(api.requests.at(-1).manifest.mainFile).toBe('cv.tex');
  });
});

test.describe('project actions', () => {
  test('renames the active project and persists it', async ({ page }) => {
    await openApp(page);

    acceptPrompt(page, 'Renamed CV');
    await page.locator('#rename-project-btn').click();
    await expect(status(page)).toHaveText('Renamed project to "Renamed CV"');
    await expect(status(page)).toHaveClass('status-msg ok');
    await expect(page.locator('#project-select option')).toHaveText('Renamed CV');

    await page.reload();
    await expect(page.locator('#project-select option')).toHaveText('Renamed CV');
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
  });

  test('keeps the name when the rename prompt is dismissed', async ({ page }) => {
    await openApp(page);

    dismissDialog(page);
    await page.locator('#rename-project-btn').click();
    await expect(page.locator('#project-select option')).toHaveText('Modern CV');
  });

  test('duplicates the active project as an independent copy', async ({ page }) => {
    await openApp(page);

    await page.locator('#duplicate-project-btn').click();
    // The duplicate's open sequence is the sync point: after it, the file
    // list, selection and editor content belong to the copy.
    await statusSeen(page, 'Loaded project "Modern CV (Copy)"');
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
    await expect(page.locator('#project-select option')).toHaveText(['Modern CV (Copy)', 'Modern CV']);
    expect(await selectedProjectName(page)).toBe('Modern CV (Copy)');
    expect((await fileList(page)).map((f) => f.name)).toEqual(['main.tex', 'sections/experience.tex']);

    // Edits in the copy must not leak into the original.
    await page.keyboard.insertText('%% COPY ONLY\n');
    await page.selectOption('#project-select', { label: 'Modern CV' });
    await statusSeen(page, 'Loaded project "Modern CV"');
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
    expect(await editorText(page)).toBe(MAIN_TEX);
  });

  test('deletes the active project after confirmation and opens the next one', async ({ page }) => {
    await openApp(page);
    await page.locator('#duplicate-project-btn').click();
    await expect(status(page)).toHaveText('Compiled main.tex successfully');

    // Dismissing the confirm keeps the project.
    dismissDialog(page);
    await page.locator('#delete-project-btn').click();
    await expect(page.locator('#project-select option')).toHaveCount(2);

    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#delete-project-btn').click();
    // The option count can only drop to 1 after the deletion finished.
    await expect(page.locator('#project-select option')).toHaveCount(1);
    await expect(page.locator('#project-select option')).toHaveText('Modern CV');
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
    expect(await selectedProjectName(page)).toBe('Modern CV');

    // The last remaining project cannot be deleted.
    await expect(page.locator('#delete-project-btn')).toBeDisabled();
  });

  test('switches the engine, sends it to the API and persists it', async ({ page }) => {
    const api = await openApp(page);

    await page.selectOption('#engine-select', 'xelatex');
    await expect(status(page)).toHaveText('Switched engine to xelatex');

    await page.locator('#recompile-btn').click();
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
    await expect(page.locator('#compile-meta')).toHaveText(/^xelatex · /);
    expect(api.requests.at(-1).manifest.engine).toBe('xelatex');

    await page.reload();
    await expect(page.locator('#engine-select')).toHaveValue('xelatex');
  });

  test('imports a zip archive as a new project, unwrapping its root folder', async ({ page }) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const logo = pngBytes(6, 9, [10, 120, 30]);
    const zip = zipBytes({
      'cv/main.tex': IMPORT_MAIN_TEX,
      'cv/sections/edu.tex': '\\section*{Education}\nExample University\n',
      'cv/logo.png': logo,
    });
    const api = await openApp(page);

    await page.setInputFiles('#project-import-input', {
      name: 'fixture-b.zip',
      mimeType: 'application/zip',
      buffer: zip,
    });

    await statusSeen(page, 'Loaded project "fixture-b"');
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
    await expect(page.locator('#project-select option')).toHaveText(['fixture-b', 'Modern CV']);
    expect(await selectedProjectName(page)).toBe('fixture-b');
    expect((await fileList(page)).map((f) => f.name)).toEqual([
      'main.tex',
      'logo.png',
      'sections/edu.tex',
    ]);
    expect(api.requests.at(-1).manifest.paths).toEqual(['main.tex', 'sections/edu.tex', 'logo.png']);

    // Binary assets from the archive preview and offer the include snippet.
    await fileItem(page, 'logo.png').click();
    await expect(page.locator('#asset-viewer h4')).toHaveText('logo.png');
    await expect(page.locator('.asset-meta')).toHaveText(`Binary asset · ${fmtBytes(logo.length)}`);
    await expect(page.locator('.asset-image-preview')).toBeVisible();
    expect(
      await page.$eval('.asset-image-preview', (img) => [img.naturalWidth, img.naturalHeight]),
    ).toEqual([6, 9]);
    await expect(page.locator('.asset-snippet')).toHaveText('\\includegraphics[width=3cm]{logo.png}');

    await page.getByRole('button', { name: 'Copy LaTeX snippet' }).click();
    await expect(status(page)).toHaveText('Copied snippet for logo.png');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      '\\includegraphics[width=3cm]{logo.png}',
    );
  });

  test('imports a single .tex file as a new project', async ({ page }) => {
    const api = await openApp(page);

    await page.setInputFiles('#project-import-input', {
      name: 'standalone-cv.tex',
      mimeType: 'text/x-tex',
      buffer: Buffer.from('\\documentclass{article}\\begin{document}Standalone.\\end{document}\n'),
    });

    await statusSeen(page, 'Loaded project "standalone-cv"');
    await expect(status(page)).toHaveText('Compiled standalone-cv.tex successfully');
    await expect(page.locator('#project-select option')).toHaveText(['standalone-cv', 'Modern CV']);
    expect((await fileList(page)).map((f) => f.name)).toEqual(['standalone-cv.tex']);
    expect(api.requests.at(-1).manifest.mainFile).toBe('standalone-cv.tex');
  });

  test('rejects an import file that is neither .zip nor .tex', async ({ page }) => {
    await openApp(page);

    await page.setInputFiles('#project-import-input', {
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not a cv'),
    });

    await expect(status(page)).toHaveText('Import failed: Please choose a .zip archive or a .tex file.');
    await expect(status(page)).toHaveClass('status-msg error');
    await expect(page.locator('#project-select option')).toHaveCount(1);
  });

  test('exports the project as a zip including unsaved keystrokes', async ({ page }) => {
    await openApp(page);

    await page.keyboard.insertText('%% EXPORT MARKER\n');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#export-zip-btn').click(),
    ]);

    expect(download.suggestedFilename()).toBe('modern-cv.zip');
    await expect(status(page)).toHaveText('Exported modern-cv.zip');
    const entries = unzipSync(new Uint8Array(readFileSync(await download.path())));
    expect(Object.keys(entries).sort()).toEqual(['main.tex', 'sections/experience.tex']);
    expect(strFromU8(entries['main.tex'])).toContain('%% EXPORT MARKER');
    expect(strFromU8(entries['sections/experience.tex'])).toBe(TEMPLATES[0].files[1].content);
  });
});

test.describe('file actions', () => {
  test('creates a new file from a prompt, selects and seeds it', async ({ page }) => {
    await openApp(page);

    acceptPrompt(page, 'sections/hobbies.tex');
    await page.locator('#new-file-btn').click();
    await expect(status(page)).toHaveText('Created sections/hobbies.tex');
    await expect(status(page)).toHaveClass('status-msg ok');
    await expect(page.locator('#file-count')).toHaveText('3 / 50');
    await expect(page.locator('#active-file-label')).toHaveText('sections/hobbies.tex');
    expect(await editorText(page)).toBe('% sections/hobbies.tex\n');
    expect((await fileList(page)).map((f) => f.name)).toEqual([
      'main.tex',
      'sections/experience.tex',
      'sections/hobbies.tex',
    ]);

    await page.reload();
    await expect(page.locator('#file-list .file-item')).toHaveCount(3);
  });

  test('rejects invalid new-file paths and duplicate names', async ({ page }) => {
    await openApp(page);

    acceptPrompt(page, 'sections/x');
    await page.locator('#new-file-btn').click();
    await expect(status(page)).toHaveText(
      'Unsupported extension "(none)". Allowed: .tex, .cls, .sty, .bib, .png, .jpg, .jpeg, .pdf.',
    );

    acceptPrompt(page, 'main.tex');
    await page.locator('#new-file-btn').click();
    await expect(status(page)).toHaveText('File "main.tex" already exists.');

    dismissDialog(page);
    await page.locator('#new-file-btn').click();
    await expect(page.locator('#file-count')).toHaveText('2 / 50');
  });

  test('renames a file, keeps the selection, and moves the MAIN badge with the main file', async ({ page }) => {
    const api = await openApp(page);

    await fileItem(page, 'sections/experience.tex').click();
    await expect(page.locator('#active-file-label')).toHaveText('sections/experience.tex');
    acceptPrompt(page, 'sections/work.tex');
    await page.locator('#rename-file-btn').click();
    await expect(status(page)).toHaveText('Renamed sections/experience.tex to sections/work.tex');
    await expect(page.locator('#active-file-label')).toHaveText('sections/work.tex');

    // Renaming the main file updates the project's main entry point.
    await fileItem(page, 'main.tex').click();
    acceptPrompt(page, 'cv-main.tex');
    await page.locator('#rename-file-btn').click();
    await expect(status(page)).toHaveText('Renamed main.tex to cv-main.tex');
    const files = await fileList(page);
    expect(files.map((f) => [f.name, f.main])).toEqual([
      ['cv-main.tex', true],
      ['sections/work.tex', false],
    ]);
    await expect(page.locator('#active-file-label')).toHaveText('cv-main.tex');

    await page.locator('#recompile-btn').click();
    await expect(status(page)).toHaveText('Compiled cv-main.tex successfully');
    expect(api.requests.at(-1).manifest.mainFile).toBe('cv-main.tex');

    await page.reload();
    await expect(status(page)).toHaveText('Compiled cv-main.tex successfully');
    expect((await fileList(page)).map((f) => f.name)).toEqual(['cv-main.tex', 'sections/work.tex']);
  });

  test('rejects a file rename that collides with an existing path', async ({ page }) => {
    await openApp(page);

    await fileItem(page, 'sections/experience.tex').click();
    acceptPrompt(page, 'main.tex');
    await page.locator('#rename-file-btn').click();
    await expect(status(page)).toHaveText('File "main.tex" already exists.');
    expect((await fileList(page)).map((f) => f.name)).toHaveLength(2);
  });

  test('sets another .tex file as the main entry point', async ({ page }) => {
    const api = await openApp(page);

    await fileItem(page, 'sections/experience.tex').click();
    await expect(page.locator('#set-main-btn')).toBeEnabled();
    await page.locator('#set-main-btn').click();
    await expect(status(page)).toHaveText('Set sections/experience.tex as main entry file');
    const files = await fileList(page);
    expect(files.map((f) => [f.name, f.main])).toEqual([
      ['sections/experience.tex', true],
      ['main.tex', false],
    ]);
    await expect(page.locator('#set-main-btn')).toBeDisabled(); // already main

    await page.locator('#recompile-btn').click();
    await expect(status(page)).toHaveText('Compiled sections/experience.tex successfully');
    expect(api.requests.at(-1).manifest.mainFile).toBe('sections/experience.tex');
  });

  test('deletes a non-main file and returns to the main file', async ({ page }) => {
    await openApp(page);

    await fileItem(page, 'sections/experience.tex').click();
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#delete-file-btn').click();
    await expect(status(page)).toHaveText('Deleted sections/experience.tex');
    await expect(page.locator('#file-count')).toHaveText('1 / 50');
    await expect(page.locator('#active-file-label')).toHaveText('main.tex');
    expect((await fileList(page)).map((f) => f.name)).toEqual(['main.tex']);

    // A single-file project cannot lose its last file.
    await expect(page.locator('#delete-file-btn')).toBeDisabled();
  });

  test('deleting the main file falls back to another .tex file', async ({ page }) => {
    const api = await openApp(page);

    await fileItem(page, 'main.tex').click();
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#delete-file-btn').click();
    await expect(status(page)).toHaveText('Deleted main.tex');
    await expect(page.locator('#active-file-label')).toHaveText('sections/experience.tex');
    const files = await fileList(page);
    expect(files.map((f) => [f.name, f.main])).toEqual([['sections/experience.tex', true]]);
    await page.locator('#recompile-btn').click();
    await expect(status(page)).toHaveText('Compiled sections/experience.tex successfully');
    expect(api.requests.at(-1).manifest.mainFile).toBe('sections/experience.tex');
  });

  test('uploads a binary asset and previews it', async ({ page }) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const photo = pngBytes(8, 8, [200, 40, 40]);
    await openApp(page);

    await page.setInputFiles('#asset-upload-input', {
      name: 'photo.png',
      mimeType: 'image/png',
      buffer: photo,
    });

    await expect(status(page)).toHaveText('Added 1 file to project');
    await expect(page.locator('#file-count')).toHaveText('3 / 50');
    expect((await fileList(page)).find((f) => f.name === 'photo.png')).toEqual({
      name: 'photo.png',
      main: false,
      active: true, // the last uploaded file gets selected
      meta: `${fmtBytes(photo.length)} · asset`,
    });
    await expect(page.locator('#asset-viewer h4')).toHaveText('photo.png');
    await expect(page.locator('.asset-meta')).toHaveText(`Binary asset · ${fmtBytes(photo.length)}`);
    await expect(page.locator('.asset-snippet')).toHaveText('\\includegraphics[width=3cm]{photo.png}');
    expect(await page.$eval('.asset-image-preview', (img) => img.naturalWidth)).toBe(8);

    await page.getByRole('button', { name: 'Copy LaTeX snippet' }).click();
    await expect(status(page)).toHaveText('Copied snippet for photo.png');
  });

  test('uploading a file with an existing path replaces it', async ({ page }) => {
    await openApp(page);

    await page.setInputFiles('#asset-upload-input', {
      name: 'main.tex',
      mimeType: 'text/x-tex',
      buffer: Buffer.from('% replaced main\n'),
    });

    await expect(status(page)).toHaveText('Added 1 file to project');
    await expect(page.locator('#file-count')).toHaveText('2 / 50');
    await expect(page.locator('#active-file-label')).toHaveText('main.tex');
    expect(await editorText(page)).toBe('% replaced main\n');
  });

  test('skips an upload that exceeds the per-file size limit', async ({ page }) => {
    await openApp(page);

    await page.setInputFiles('#asset-upload-input', {
      name: 'huge.png',
      mimeType: 'image/png',
      buffer: Buffer.alloc(5 * 1024 * 1024 + 1, 1),
    });

    await expect(status(page)).toHaveText('Skipped "huge.png": exceeds 5 MB limit');
    await expect(status(page)).toHaveClass('status-msg error');
    await expect(page.locator('#file-count')).toHaveText('2 / 50');
    expect((await fileList(page)).map((f) => f.name)).not.toContain('huge.png');
  });
});
