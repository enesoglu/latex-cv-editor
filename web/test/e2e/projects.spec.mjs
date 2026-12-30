import { readFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { expect, test } from '@playwright/test';
import {
  dbActiveId,
  dbMainText,
  dbProject,
  editName,
  menuClick,
  editorText,
  fileItem,
  fileList,
  openApp,
  readDb,
  status,
  statusSeen,
  statuses,
  waitForDb,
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

const FONTSPEC_TEX = [
  '\\documentclass[11pt,a4paper]{article}',
  '\\usepackage{fontspec}',
  '\\setmainfont{Noto Sans}',
  '\\begin{document}',
  '\\section*{Elif Kaya}',
  'ğ ş ı İ ç ö ü Ğ Ş Ç Ö Ü',
  '\\end{document}',
  '',
].join('\n');

const BIDI_TEX = [
  '\\documentclass[11pt,a4paper]{article}',
  '\\usepackage{fontspec}',
  '\\usepackage[turkish, bidi=basic, provide=*]{babel}',
  '\\begin{document}',
  '\\section*{Deniz Yılmaz}',
  'ğ ş ı İ ç ö ü Ğ Ş Ç Ö Ü',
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

    await menuClick(page, 'project', 'new-project-btn');
    const cards = page.locator('.template-card');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('Minimal ATS Resume');
    await expect(cards.first()).toContainText('One column, easy to scan');
  });

  test('New CV opens focused and closes via button and Escape', async ({ page }) => {
    await openApp(page);

    await menuClick(page, 'project', 'new-project-btn');
    await expect(page.locator('#template-modal')).toBeVisible();
    await expect(page.locator('#new-project-name')).toBeFocused();
    const cards = page.locator('.template-card');
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0)).toContainText('Modern CV');
    await expect(cards.nth(1)).toContainText('Classic CV');

    await page.locator('#template-modal-close').click();
    await expect(page.locator('#template-modal')).toBeHidden();

    await menuClick(page, 'project', 'new-project-btn');
    await page.keyboard.press('Escape');
    await expect(page.locator('#template-modal')).toBeHidden();
  });

  test('creates a project from a template with a custom name and compiles it', async ({ page }) => {
    const api = await openApp(page);

    await menuClick(page, 'project', 'new-project-btn');
    await page.locator('#new-project-name').fill('Test CV');
    await page.locator('.template-card', { hasText: 'Classic CV' }).click();
    await page.getByRole('button', { name: 'Create CV' }).click();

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

    await editName(page, 'project', 'rename-project-btn', 'Renamed CV');
    await expect(status(page)).toHaveText('Renamed project to "Renamed CV"');
    await expect(status(page)).toHaveClass('status-msg ok');
    await expect(page.locator('#project-select option')).toHaveText('Renamed CV');

    await page.reload();
    await expect(page.locator('#project-select option')).toHaveText('Renamed CV');
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
  });

  test('keeps the name when the rename dialog is dismissed', async ({ page }) => {
    await openApp(page);

    await menuClick(page, 'project', 'rename-project-btn');
    await page.keyboard.press('Escape');
    await expect(page.locator('#project-select option')).toHaveText('Modern CV');
  });

  test('duplicates the active project as an independent copy', async ({ page }) => {
    await openApp(page);

    await menuClick(page, 'project', 'duplicate-project-btn');
    // The duplicate's open sequence is the sync point: after it, the file
    // list, selection and editor content belong to the copy.
    await statusSeen(page, 'Loaded project "Modern CV (Copy)"');
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
    await expect(page.locator('#project-select option')).toHaveText(['Modern CV (Copy)', 'Modern CV']);
    expect(await selectedProjectName(page)).toBe('Modern CV (Copy)');
    expect((await fileList(page)).map((f) => f.name)).toEqual(['main.tex', 'sections/experience.tex']);

    // Edits in the copy must not leak into the original.
    await page.keyboard.insertText('%% COPY ONLY\n');
    await page.locator('#project-menu-trigger').click();
    await page.selectOption('#project-select', { label: 'Modern CV' });
    await expect(page.locator('.project-title')).toHaveText('Modern CV');
    await statusSeen(page, 'Loaded project "Modern CV"');
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
    expect(await editorText(page)).toBe(MAIN_TEX);
  });

  test('deletes the active project after confirmation and opens the next one', async ({ page }) => {
    await openApp(page);
    await menuClick(page, 'project', 'duplicate-project-btn');
    await expect(page.locator('#project-select option')).toHaveCount(2);
    await expect(status(page)).toHaveText('Compiled main.tex successfully');

    // Dismissing the confirm keeps the project.
    await menuClick(page, 'project', 'delete-project-btn');
    await page.keyboard.press('Escape');
    await expect(page.locator('#project-select option')).toHaveCount(2);

    await menuClick(page, 'project', 'delete-project-btn');
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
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

    await page.locator('#project-menu-trigger').click();
    await page.selectOption('#engine-select', 'xelatex');
    await expect(status(page)).toHaveText('Switched engine to xelatex');

    await page.locator('#recompile-btn').click();
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
    await expect(page.locator('#compile-meta')).toHaveText(/^xelatex · /);
    expect(api.requests.at(-1).manifest.engine).toBe('xelatex');

    await page.reload();
    await expect(page.locator('#engine-select')).toHaveValue('xelatex');
  });

  test('follows the engine the main file needs, and keeps a hand-picked one', async ({ page }) => {
    const api = await openApp(page);

    await page.locator('.cm-content').fill(FONTSPEC_TEX);
    await statusSeen(page, 'Switched engine to xelatex');
    await expect(page.locator('#engine-select')).toHaveValue('xelatex');

    await page.locator('#recompile-btn').click();
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
    expect(api.requests.at(-1).manifest.engine).toBe('xelatex');

    await page.reload();
    await expect(page.locator('#engine-select')).toHaveValue('xelatex');

    // A hand-picked engine survives an ordinary edit of code that needs it not.
    await page.locator('#project-menu-trigger').click();
    await page.selectOption('#engine-select', 'pdflatex');
    await expect(status(page)).toHaveText('Switched engine to pdflatex');
    const noticesFrom = (await statuses(page)).length;

    await page.locator('.cm-content').click();
    await page.keyboard.insertText('% ordinary edit\n');
    await page.locator('#recompile-btn').click();
    await expect(status(page)).toHaveText('Compiled main.tex successfully');
    await expect(page.locator('#engine-select')).toHaveValue('pdflatex');
    expect(api.requests.at(-1).manifest.engine).toBe('pdflatex');
    expect((await statuses(page)).slice(noticesFrom).some((s) => s.includes('Switched engine to'))).toBe(false);
  });

  test('combines the set-main confirmation with an engine switch', async ({ page }) => {
    const api = await openApp(page);

    await editName(page, 'file', 'new-file-btn', 'alt.tex');
    await expect(page.locator('.cm-content')).toContainText('% alt.tex');
    await page.locator('.cm-content').fill(FONTSPEC_TEX);
    await menuClick(page, 'file-actions', 'set-main-btn');
    await expect(status(page)).toHaveText('Set alt.tex as main entry file. Switched engine to xelatex');

    await page.locator('#recompile-btn').click();
    await expect(status(page)).toHaveText('Compiled alt.tex successfully');
    expect(api.requests.at(-1).manifest.engine).toBe('xelatex');
  });

  test('an autosave does not replace the engine notice', async ({ page }) => {
    await openApp(page);

    await page.locator('.cm-content').fill(FONTSPEC_TEX);
    await statusSeen(page, 'Switched engine to xelatex');
    // The 250 ms autosave has written the project by now; the notice survives it.
    await waitForDb(page, (db) => dbProject(db, dbActiveId(db))?.engine === 'xelatex');
    await page.waitForTimeout(300);
    await expect(status(page)).toHaveText('Switched engine to xelatex');
    expect((await statuses(page)).some((s) => s === 'Saved locally')).toBe(false);
  });

  test('a late upload switches its own project without a notice in the open one', async ({ page }) => {
    await openApp(page);
    const projectA = dbActiveId(await readDb(page));

    // A second project to open while the upload is still being read.
    await menuClick(page, 'project', 'new-project-btn');
    await page.locator('#new-project-name').fill('Second CV');
    await page.locator('.template-card', { hasText: 'Classic CV' }).click();
    await page.getByRole('button', { name: 'Create CV' }).click();
    await expect(status(page)).toHaveText('Compiled cv.tex successfully');
    await page.selectOption('#project-select', { label: 'Modern CV' });
    await expect(status(page)).toHaveText('Compiled main.tex successfully');

    // Reads of uploaded files take a moment, long enough to switch projects.
    await page.evaluate(() => {
      const read = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = function () {
        return new Promise((resolve) => window.setTimeout(() => void read.call(this).then(resolve), 1500));
      };
    });
    const noticesFrom = (await statuses(page)).length;
    await page.setInputFiles('#asset-upload-input', {
      name: 'main.tex',
      mimeType: 'text/x-tex',
      buffer: Buffer.from(FONTSPEC_TEX, 'utf8'),
    });

    // The upload lands in the first project while the second one is open.
    await page.selectOption('#project-select', { label: 'Second CV' });
    await waitForDb(page, (db) => dbProject(db, projectA)?.engine === 'xelatex');
    expect((await statuses(page)).slice(noticesFrom).some((s) => s.includes('Switched engine'))).toBe(false);
  });

  test('sends bidi=bidi to the API and keeps bidi=basic in the project', async ({ page }) => {
    const api = await openApp(page);

    await page.locator('.cm-content').fill(BIDI_TEX);
    await statusSeen(page, 'Switched engine to xelatex');
    await page.locator('#recompile-btn').click();
    await expect(status(page)).toHaveText(
      'Compiled main.tex successfully. bidi=basic needs LuaLaTeX, so bidi=bidi was used.',
    );

    const request = api.requests.at(-1);
    expect(request.manifest.engine).toBe('xelatex');
    expect(request.body).toContain('bidi=bidi');
    expect(request.body).not.toContain('bidi=basic');

    // The stored project and the editor keep the user's text.
    expect(await editorText(page)).toContain('bidi=basic');
    expect(dbMainText(await readDb(page))).toContain('bidi=basic');

    await page.reload();
    await expect(status(page)).toHaveText(
      'Compiled main.tex successfully. bidi=basic needs LuaLaTeX, so bidi=bidi was used.',
    );
    expect(await editorText(page)).toContain('bidi=basic');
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
      menuClick(page, 'project', 'export-zip-btn'),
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
  test('creates a new file from a dialog, selects and seeds it', async ({ page }) => {
    await openApp(page);

    await editName(page, 'file', 'new-file-btn', 'sections/hobbies.tex');
    await expect(status(page)).toHaveText('Created sections/hobbies.tex');
    await expect(status(page)).toHaveClass('status-msg ok');
    await expect(page.locator('#file-count')).toHaveText('3 of 50 files');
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

    await editName(page, 'file', 'new-file-btn', 'sections/x');
    await expect(status(page)).toHaveText(
      'Unsupported extension "(none)". Allowed: .tex, .cls, .sty, .bib, .png, .jpg, .jpeg, .pdf.',
    );

    await editName(page, 'file', 'new-file-btn', 'main.tex');
    await expect(status(page)).toHaveText('File "main.tex" already exists.');

    await menuClick(page, 'file', 'new-file-btn');
    await page.keyboard.press('Escape');
    await expect(page.locator('#file-count')).toHaveText('2 of 50 files');
  });

  test('renames a file, keeps the selection, and retains the main entry point', async ({ page }) => {
    const api = await openApp(page);

    await fileItem(page, 'sections/experience.tex').click();
    await expect(page.locator('#active-file-label')).toHaveText('sections/experience.tex');
    await editName(page, 'file-actions', 'rename-file-btn', 'sections/work.tex');
    await expect(status(page)).toHaveText('Renamed sections/experience.tex to sections/work.tex');
    await expect(page.locator('#active-file-label')).toHaveText('sections/work.tex');

    // Renaming the main file updates the project's main entry point.
    await fileItem(page, 'main.tex').click();
    await editName(page, 'file-actions', 'rename-file-btn', 'cv-main.tex');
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
    await editName(page, 'file-actions', 'rename-file-btn', 'main.tex');
    await expect(status(page)).toHaveText('File "main.tex" already exists.');
    expect((await fileList(page)).map((f) => f.name)).toHaveLength(2);
  });

  test('sets another .tex file as the main entry point', async ({ page }) => {
    const api = await openApp(page);

    await fileItem(page, 'sections/experience.tex').click();
    await expect(page.locator('#set-main-btn')).toBeEnabled();
    await menuClick(page, 'file-actions', 'set-main-btn');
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
    await menuClick(page, 'file-actions', 'delete-file-btn');
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(status(page)).toHaveText('Deleted sections/experience.tex');
    await expect(page.locator('#file-count')).toHaveText('1 of 50 files');
    await expect(page.locator('#active-file-label')).toHaveText('main.tex');
    expect((await fileList(page)).map((f) => f.name)).toEqual(['main.tex']);

    // A single-file project cannot lose its last file.
    await expect(page.locator('#delete-file-btn')).toBeDisabled();
  });

  test('deleting the main file falls back to another .tex file', async ({ page }) => {
    const api = await openApp(page);

    await fileItem(page, 'main.tex').click();
    await menuClick(page, 'file-actions', 'delete-file-btn');
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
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
    await expect(page.locator('#file-count')).toHaveText('3 of 50 files');
    expect((await fileList(page)).find((f) => f.name === 'photo.png')).toEqual({
      name: 'photo.png',
      main: false,
      active: true, // the last uploaded file gets selected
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
    await expect(page.locator('#file-count')).toHaveText('2 of 50 files');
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
    await expect(page.locator('#file-count')).toHaveText('2 of 50 files');
    expect((await fileList(page)).map((f) => f.name)).not.toContain('huge.png');
  });
});
