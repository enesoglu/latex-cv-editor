import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import {
  acceptPrompt,
  dbActiveId,
  dbProject,
  editorText,
  fileList,
  openApp,
  readDb,
  seedFixture,
  status,
  statusSeen,
  stubApi,
  trackStatuses,
  waitForDb,
} from './helpers.mjs';
import { fmtBytes, pngBytes, zipBytes } from './fixtures.mjs';

const FIXTURE_PATH = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'idb-v1.json');

const IMPORT_MAIN_TEX = [
  '\\documentclass{article}',
  '\\begin{document}',
  'Fixture project B.',
  '\\end{document}',
  '',
].join('\n');

/**
 * Regenerates fixtures/idb-v1.json by driving the CURRENT app's UI, so the
 * file always mirrors what a real older version wrote. It was last generated
 * from the pre-React app; regenerating it after a refactor would defeat its
 * purpose, so it must stay untouched. Run only when a format change is
 * deliberate:   E2E_WRITE_FIXTURE=1 npm run e2e -- --grep fixture
 */
test('fixture: write IndexedDB snapshot from the current app', async ({ page }) => {
  test.skip(process.env.E2E_WRITE_FIXTURE !== '1', 'set E2E_WRITE_FIXTURE=1 to regenerate');

  const photo = pngBytes(8, 8, [200, 40, 40]);
  const logo = pngBytes(6, 9, [10, 120, 30]);
  const zip = zipBytes({
    'cv/main.tex': IMPORT_MAIN_TEX,
    'cv/logo.png': logo,
  });

  // Project A: the seeded template project, plus an uploaded asset, a new
  // text file and a rename.
  await openApp(page);
  await page.setInputFiles('#asset-upload-input', {
    name: 'photo.png',
    mimeType: 'image/png',
    buffer: photo,
  });
  await expect(status(page)).toHaveText('Added 1 file to project');
  acceptPrompt(page, 'sections/hobbies.tex');
  await page.locator('#new-file-btn').click();
  await expect(status(page)).toHaveText('Created sections/hobbies.tex');
  acceptPrompt(page, 'Fixture Project A');
  await page.locator('#rename-project-btn').click();
  await expect(status(page)).toHaveText('Renamed project to "Fixture Project A"');

  // Project B: imported from a zip with a wrapped root folder and a binary.
  await page.setInputFiles('#project-import-input', {
    name: 'fixture-b.zip',
    mimeType: 'application/zip',
    buffer: zip,
  });
  await expect(status(page)).toHaveText('Compiled main.tex successfully');

  // End with project A active.
  await page.selectOption('#project-select', { label: 'Fixture Project A' });
  await expect(status(page)).toHaveText('Compiled main.tex successfully');

  const db = await readDb(page);
  const projects = db.stores.projects.records.map((r) => r.value);
  expect(projects).toHaveLength(2);
  expect(projects.map((p) => p.name).sort()).toEqual(['Fixture Project A', 'fixture-b']);
  const active = dbProject(db, dbActiveId(db));
  expect(active.name).toBe('Fixture Project A');
  // Files keep insertion order in the record (the file list only sorts for
  // display): template files, then the upload, then the created file.
  expect(active.files.map((f) => f.path)).toEqual([
    'main.tex',
    'sections/experience.tex',
    'photo.png',
    'sections/hobbies.tex',
  ]);
  expect(active.files.find((f) => f.path === 'photo.png').kind).toBe('binary');
  const projectB = projects.find((p) => p.name === 'fixture-b');
  expect(projectB.files.find((f) => f.path === 'logo.png').kind).toBe('binary');

  mkdirSync(dirname(FIXTURE_PATH), { recursive: true });
  writeFileSync(
    FIXTURE_PATH,
    JSON.stringify(
      {
        _note:
          'IndexedDB snapshot written by the pre-React app (main.ts) via the UI: ' +
          'seeded template project + uploaded PNG + new file + rename, and a zip import. ' +
          'Regenerate only after a deliberate storage format change (E2E_WRITE_FIXTURE=1).',
        db,
      },
      null,
      2,
    ) + '\n',
  );
});

test('opens an IndexedDB written by the previous version unchanged', async ({ page }) => {
  test.skip(!existsSync(FIXTURE_PATH), 'fixtures/idb-v1.json is missing');
  const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
  const db = fixture.db;
  const projectA = db.stores.projects.records.map((r) => r.value).find((p) => p.name === 'Fixture Project A');
  const projectB = db.stores.projects.records.map((r) => r.value).find((p) => p.name === 'fixture-b');

  const api = await stubApi(page);
  await trackStatuses(page);
  await seedFixture(page, db); // on the app's origin, before any app script runs
  await page.goto('/');
  await statusSeen(page, 'Loaded project "Fixture Project A"');

  // The project list, order and selection come from the fixture (newest
  // updatedAt first: fixture-b was imported after A was renamed).
  await expect(page.locator('#project-select option')).toHaveText(['fixture-b', 'Fixture Project A']);
  await expect(page.locator('#engine-select')).toHaveValue(projectA.engine);

  // Files, order, badges and sizes come from the fixture.
  await expect(page.locator('#file-count')).toHaveText('4 of 50 files');
  expect((await fileList(page)).map((f) => f.name)).toEqual([
    'main.tex',
    'photo.png',
    'sections/experience.tex',
    'sections/hobbies.tex',
  ]);
  await expect(page.locator('#active-file-label')).toHaveText('main.tex');
  await expect(page.locator('#project-size-label')).toHaveText(
    `${fmtBytes(projectA.files.reduce((sum, f) => sum + f.size, 0))} of 10 MB`,
  );
  expect(await editorText(page)).toBe(projectA.files.find((f) => f.path === 'main.tex').text);

  // The fixture data compiles: its files reach the API unchanged.
  await expect(status(page)).toHaveText('Compiled main.tex successfully');
  expect(api.requests.at(-1).manifest).toEqual({
    engine: projectA.engine,
    mainFile: projectA.mainFile,
    paths: projectA.files.map((f) => f.path),
  });

  // Opening the app has not rewritten the database.
  expect(await readDb(page)).toEqual(db);

  // Switching projects only touches the active pointer.
  await page.selectOption('#project-select', { label: 'fixture-b' });
  await statusSeen(page, 'Loaded project "fixture-b"');
  await expect(status(page)).toHaveText('Compiled main.tex successfully');
  const afterSwitch = await readDb(page);
  expect(afterSwitch.stores.projects).toEqual(db.stores.projects);
  expect(
    afterSwitch.stores.meta.records.find((r) => r.key === 'activeProjectId').value,
  ).toBe(projectB.id);
  expect((await fileList(page)).map((f) => f.name)).toEqual(['main.tex', 'logo.png']);

  // Binary assets from the old format still preview.
  await page.locator('#file-list .file-item').filter({ hasText: 'logo.png' }).click();
  await expect(page.locator('#asset-viewer h4')).toHaveText('logo.png');
  await expect(page.locator('.asset-meta')).toHaveText(
    `Binary asset · ${fmtBytes(projectB.files.find((f) => f.path === 'logo.png').size)}`,
  );

  // An edit rewrites only the edited project's record.
  await page.selectOption('#project-select', { label: 'Fixture Project A' });
  await statusSeen(page, 'Loaded project "Fixture Project A"');
  await expect(status(page)).toHaveText('Compiled main.tex successfully');
  await page.keyboard.insertText('%% FIXTURE EDIT\n');
  await waitForDb(page, (current) =>
    current.stores.projects.records
      .map((r) => r.value)
      .some((p) => p.id === projectA.id && p.files.some((f) => f.path === 'main.tex' && (f.text ?? '').includes('%% FIXTURE EDIT'))),
  );
  const afterEdit = await readDb(page);
  const editedA = dbProject(afterEdit, projectA.id);
  const untouchedB = dbProject(afterEdit, projectB.id);
  expect(untouchedB).toEqual(projectB);
  expect(editedA.name).toBe('Fixture Project A');
  expect(editedA.files.find((f) => f.path === 'photo.png')).toEqual(
    projectA.files.find((f) => f.path === 'photo.png'),
  );
});

test('binary fixture data round-trips byte-identically', async ({ page }) => {
  test.skip(!existsSync(FIXTURE_PATH), 'fixtures/idb-v1.json is missing');
  const db = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')).db;
  const projectA = db.stores.projects.records.map((r) => r.value).find((p) => p.name === 'Fixture Project A');
  const stored = projectA.files.find((f) => f.path === 'photo.png');

  await trackStatuses(page);
  await seedFixture(page, db);
  await page.goto('/');
  await statusSeen(page, 'Loaded project "Fixture Project A"');

  // The uploaded PNG decodes to the exact bytes the old version stored.
  const bytes = await page.evaluate((id) => {
    const open = indexedDB.open('latex-cv-editor-db', 1);
    return new Promise((resolve, reject) => {
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('projects', 'readonly');
        const req = tx.objectStore('projects').get(id);
        req.onsuccess = () => {
          const file = req.result.files.find((f) => f.path === 'photo.png');
          const bytes = file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array(file.bytes);
          const out = [];
          for (const b of bytes) out.push(b);
          db.close();
          resolve(out);
        };
        req.onerror = () => reject(req.error);
      };
      open.onerror = () => reject(open.error);
    });
  }, projectA.id);
  expect(Buffer.from(bytes).equals(Buffer.from(stored.bytes.$bytes, 'base64'))).toBe(true);
  expect(bytes.length).toBe(stored.size);
});
