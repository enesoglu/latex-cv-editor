import { expect, test } from '@playwright/test';
import {
  dbActiveId, dbMainText, dbProject, editName, editorText, fileItem,
  menuClick, openApp, readDb, status, statusSeen, stubApi, waitForDb,
} from './helpers.mjs';

const editor = (page) => page.locator('.cm-content');
const projectSelect = (page) => page.locator('#project-select');
const recompile = (page) => page.locator('#recompile-btn');
const textIn = (db, id) => dbProject(db, id)?.files.find((file) => file.path === 'main.tex')?.text;
const otherProject = (page) => projectSelect(page).locator('option').nth(1).getAttribute('value');

async function duplicate(page) {
  await menuClick(page, 'project', 'duplicate-project-btn');
  await expect(projectSelect(page).locator('option:checked')).toContainText('(Copy)');
  await expect(status(page)).toHaveText('Compiled main.tex successfully');
  await expect(recompile(page)).toBeEnabled();
  return dbActiveId(await readDb(page));
}

async function confirmDelete(page, menu, target) {
  await menuClick(page, menu, `delete-${target}-btn`);
  await page.getByRole('dialog', { name: `Delete ${target}` }).getByRole('button', { name: 'Delete', exact: true }).click();
}

async function holdWrite(page, store) {
  await page.evaluate((store) => {
    const prototype = IDBTransaction.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'oncomplete');
    window.finishWrite = null;
    Object.defineProperty(prototype, 'oncomplete', {
      ...descriptor,
      set(callback) {
        if (this.mode !== 'readwrite' || !this.objectStoreNames.contains(store)) {
          return descriptor.set.call(this, callback);
        }
        Object.defineProperty(prototype, 'oncomplete', descriptor);
        return descriptor.set.call(this, (event) => {
          window.finishWrite = () => callback.call(this, event);
        });
      },
    });
  }, store);
  return {
    started: () => page.waitForFunction(() => Boolean(window.finishWrite), null, { timeout: 5000 }),
    finish: () => page.evaluate(() => window.finishWrite()),
  };
}

async function type(page, marker) {
  await editor(page).focus();
  await page.keyboard.insertText(`%% ${marker}\n`);
}

async function suspendDebounce(page) {
  await page.evaluate(() => {
    const timeout = window.setTimeout;
    window.setTimeout = (callback, delay, ...args) => delay === 250
      ? 0
      : timeout(callback, delay, ...args);
    window.restoreDebounce = () => { window.setTimeout = timeout; };
  });
}

async function upload(page, name) {
  await page.locator('#asset-upload-input').setInputFiles({
    name, mimeType: 'application/octet-stream', buffer: Buffer.from('synthetic'),
  });
}

test('rename cannot overwrite text typed during its IndexedDB write', async ({ page }) => {
  await openApp(page);
  const write = await holdWrite(page, 'projects');
  await editName(page, 'project', 'rename-project-btn', 'Renamed');
  await write.started();
  await type(page, 'DURING RENAME');
  await write.finish();
  await waitForDb(page, (db) =>
    dbMainText(db).includes('DURING RENAME') && dbProject(db, dbActiveId(db)).name === 'Renamed');
  await page.reload();
  await expect(editor(page)).toContainText('DURING RENAME');
});

test('delayed uploads merge into their original project without selecting it', async ({ page }) => {
  await openApp(page);
  const copy = await duplicate(page);
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name === 'late.tex') await new Promise((resolve) => { window.finishRead = resolve; });
      return read.call(this);
    };
  });
  await upload(page, 'late.tex');
  await page.waitForFunction(() => Boolean(window.finishRead));
  await type(page, 'DURING UPLOAD');
  await waitForDb(page, (db) => textIn(db, copy)?.includes('DURING UPLOAD'));
  const other = await otherProject(page);
  await projectSelect(page).selectOption(other);
  await expect(recompile(page)).toBeEnabled();
  await page.evaluate(() => window.finishRead());
  await waitForDb(page, (db) => dbProject(db, copy)?.files.some((file) => file.path === 'late.tex'));
  expect(textIn(await readDb(page), copy)).toContain('DURING UPLOAD');
  await expect(projectSelect(page)).toHaveValue(other);
  await expect(fileItem(page, 'late.tex')).toHaveCount(0);
});

for (const mode of ['clean', 'pending', 'in-flight']) {
  test(`deleting a ${mode} project survives reload`, async ({ page }) => {
    await openApp(page);
    const copy = await duplicate(page);
    const write = mode === 'in-flight' ? await holdWrite(page, 'projects') : null;
    if (mode === 'pending') {
      await suspendDebounce(page);
      await type(page, 'AT DELETE');
      await expect(editor(page)).toContainText('AT DELETE');
      expect(textIn(await readDb(page), copy)).not.toContain('AT DELETE');
      await confirmDelete(page, 'project', 'project');
      await page.evaluate(() => window.restoreDebounce());
    } else {
      if (write) {
        await type(page, 'IN FLIGHT AT DELETE');
        await write.started();
        await page.evaluate(() => {
          const remove = IDBObjectStore.prototype.delete;
          IDBObjectStore.prototype.delete = function (...args) {
            if (this.name === 'projects') window.projectDeleteStarted = true;
            return remove.apply(this, args);
          };
        });
      }
      await confirmDelete(page, 'project', 'project');
      if (write) {
        expect(await page.evaluate(() => Boolean(window.projectDeleteStarted))).toBe(false);
        await write.finish();
      }
    }
    await expect(projectSelect(page).locator('option')).toHaveCount(1);
    await expect(recompile(page)).toBeEnabled();
    expect(dbProject(await readDb(page), copy)).toBeNull();
    await page.reload();
    await expect(projectSelect(page).locator('option')).toHaveCount(1);
  });
}

test('typing while the active pointer is being written edits the visible document', async ({ page }) => {
  await openApp(page);
  const copy = await duplicate(page);
  const write = await holdWrite(page, 'meta');
  const other = await otherProject(page);
  await projectSelect(page).selectOption(other);
  await write.started();
  await type(page, 'DURING POINTER WRITE');
  await write.finish();
  await expect(projectSelect(page)).toHaveValue(other);
  await waitForDb(page, (db) => textIn(db, copy)?.includes('DURING POINTER WRITE'));
  expect(textIn(await readDb(page), other)).not.toContain('DURING POINTER WRITE');
});

test('a switch during retry saves both a dirty outgoing project and immediate incoming edits', async ({ page }) => {
  let finishCompile;
  const hold = new Promise((resolve) => { finishCompile = resolve; });
  const api = await openApp(page, {
    compile: ({ index }) => index === 2
      ? { hold, then: { status: 429, retryAfter: 60 } }
      : undefined,
  });
  const copy = await duplicate(page);
  const other = await otherProject(page);
  const original = textIn(await readDb(page), other);
  await recompile(page).click();
  await expect.poll(() => api.requests.length).toBe(3);
  const write = await holdWrite(page, 'projects');
  try {
    await suspendDebounce(page);
    await type(page, 'BEFORE SWITCH');
    await expect(editor(page)).toContainText('BEFORE SWITCH');
    await projectSelect(page).selectOption(other);
    await write.started();
    await page.evaluate(() => window.restoreDebounce());
    finishCompile();
    await expect(recompile(page)).toHaveText(/Retry in/i);
    await type(page, 'LATE OUTGOING EDIT');
    await expect(editor(page)).toContainText('LATE OUTGOING EDIT');
    await write.finish();
    await expect(projectSelect(page)).toHaveValue(other);
    expect(textIn(await readDb(page), other)).toBe(original);
    await type(page, 'INCOMING EDIT');
    await waitForDb(page, (db) => textIn(db, other)?.includes('INCOMING EDIT'));
    const db = await readDb(page);
    expect(textIn(db, copy)).toContain('BEFORE SWITCH');
    expect(textIn(db, copy)).toContain('LATE OUTGOING EDIT');
    expect(textIn(db, other)).not.toContain('LATE OUTGOING EDIT');
    expect(api.requests).toHaveLength(3);
  } finally {
    finishCompile();
  }
});

test('undo cannot transfer text between projects or files', async ({ page }) => {
  await openApp(page);
  await duplicate(page);
  await type(page, 'ONLY IN COPY');
  await waitForDb(page, (db) => dbMainText(db).includes('ONLY IN COPY'));
  // Keep the edit and document replacement out of CodeMirror's undo group.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 600)));
  const other = await otherProject(page);
  await projectSelect(page).selectOption(other);
  await expect(projectSelect(page)).toHaveValue(other);
  await expect(recompile(page)).toBeEnabled();
  await expect(editor(page)).not.toContainText('ONLY IN COPY');
  await editor(page).focus();
  await page.keyboard.press('Control+z');
  await expect(editor(page)).not.toContainText('ONLY IN COPY');
  expect(textIn(await readDb(page), other)).not.toContain('ONLY IN COPY');

  await upload(page, 'separate.tex');
  await expect(page.locator('#active-file-label')).toHaveText('separate.tex');
  await type(page, 'ONLY IN SEPARATE FILE');
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 600)));
  await fileItem(page, 'main.tex').click();
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+s');
  await expect(recompile(page)).toBeEnabled();
  expect(textIn(await readDb(page), other)).not.toContain('ONLY IN SEPARATE FILE');
});

test('rejected writes show a save error, allow ZIP recovery, and retry on save', async ({ page }) => {
  await openApp(page);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.evaluate(() => {
    const prototype = IDBObjectStore.prototype;
    const put = prototype.put;
    window.restorePut = () => { prototype.put = put; };
    prototype.put = function (...args) {
      if (this.name === 'projects') throw new DOMException('Synthetic full storage', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  await type(page, 'RECOVER FROM QUOTA');
  await expect(status(page)).toContainText(/save.*Synthetic full storage/i);
  expect(await editorText(page)).toContain('RECOVER FROM QUOTA');
  expect(dbMainText(await readDb(page))).not.toContain('RECOVER FROM QUOTA');
  const download = page.waitForEvent('download');
  await menuClick(page, 'project', 'export-zip-btn');
  const zip = await (await download).createReadStream();
  const chunks = [];
  for await (const chunk of zip) chunks.push(chunk);
  const { unzipSync, strFromU8 } = await import('fflate');
  expect(strFromU8(unzipSync(Buffer.concat(chunks))['main.tex'])).toContain('RECOVER FROM QUOTA');
  await expect(status(page)).toContainText(/save.*Synthetic full storage/i);
  await page.evaluate(() => window.restorePut());
  await page.keyboard.press('Control+s');
  await waitForDb(page, (db) => dbMainText(db).includes('RECOVER FROM QUOTA'));
  await expect(status(page)).toHaveText('Compiled main.tex successfully');
  expect(errors).toEqual([]);
});

test('unmount flushes text still in the debounce window', async ({ page }) => {
  await stubApi(page);
  await page.goto('/strict/');
  await expect(recompile(page)).toBeEnabled();
  await suspendDebounce(page);
  await type(page, 'AT UNMOUNT');
  await expect(editor(page)).toContainText('AT UNMOUNT');
  await page.evaluate(() => window.__e2e.unmount());
  await waitForDb(page, (db) => dbMainText(db).includes('AT UNMOUNT'));
});

test('finishing a duplicate write after unmount cannot open it', async ({ page }) => {
  const api = await stubApi(page);
  await page.goto('/strict/');
  await expect(recompile(page)).toBeEnabled();
  const original = dbActiveId(await readDb(page));
  const write = await holdWrite(page, 'projects');
  await menuClick(page, 'project', 'duplicate-project-btn');
  await write.started();
  await page.evaluate(() => {
    window.__e2e.unmount();
    window.finishWrite();
  });
  await expect(editor(page)).toHaveCount(0);
  // Allow late action continuations to run before checking for writes/requests.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 350)));
  expect(dbActiveId(await readDb(page))).toBe(original);
  expect(api.requests).toHaveLength(1);
});

test('returning from an asset focuses the visible text editor', async ({ page }) => {
  await openApp(page);
  await upload(page, 'image.png');
  await expect(page.locator('#editor-host')).toBeHidden();
  await fileItem(page, 'main.tex').click();
  await expect(editor(page)).toBeFocused();
});

for (const event of ['pagehide', 'visibilitychange']) {
  test(`${event} saves text without waiting for the debounce`, async ({ page }) => {
    await openApp(page);
    await suspendDebounce(page);
    await type(page, 'AT PAGE HIDE');
    await expect(editor(page)).toContainText('AT PAGE HIDE');
    await page.evaluate((event) => {
      if (event === 'visibilitychange') {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden' });
        document.dispatchEvent(new Event(event));
      } else {
        window.dispatchEvent(new PageTransitionEvent(event));
      }
    }, event);
    await waitForDb(page, (db) => dbMainText(db).includes('AT PAGE HIDE'));
  });
}

for (const event of ['pagehide', 'visibilitychange']) {
  test(`${event} in a tab that was clean when the other tab saved keeps both versions`, async ({ page, context }) => {
    await openApp(page);
    const shared = dbActiveId(await readDb(page));
    const second = await context.newPage();
    await openApp(second);
    // A second channel on the same name gets the broadcast after the store's
    // own channel, so the store has taken notice by the time it arrives here.
    await page.evaluate(() => {
      window.__writes = [];
      new BroadcastChannel('latex-cv-editor').addEventListener('message', (e) => window.__writes.push(e.data));
    });
    await type(second, 'FROM THE SECOND TAB');
    await waitForDb(page, (db) => textIn(db, shared)?.includes('FROM THE SECOND TAB'));
    await expect.poll(() => page.evaluate(() => window.__writes.length)).toBeGreaterThan(0);
    await suspendDebounce(page);
    await type(page, 'FROM THE FIRST TAB');
    await expect(editor(page)).toContainText('FROM THE FIRST TAB');
    expect(textIn(await readDb(page), shared)).not.toContain('FROM THE FIRST TAB');
    await page.evaluate((event) => {
      if (event === 'visibilitychange') {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden' });
        document.dispatchEvent(new Event(event));
      } else {
        window.dispatchEvent(new PageTransitionEvent(event));
      }
    }, event);
    // The other tab's edit stays under the shared id; this tab's edit is forked.
    await waitForDb(page, (db) => {
      const forks = db.stores.projects.records
        .map((record) => record.value)
        .filter((p) => p.id !== shared && textIn(db, p.id)?.includes('FROM THE FIRST TAB'));
      return forks.length === 1 && textIn(db, shared)?.includes('FROM THE SECOND TAB');
    });
    const db = await readDb(page);
    expect(textIn(db, shared)).toContain('FROM THE SECOND TAB');
    expect(textIn(db, shared)).not.toContain('FROM THE FIRST TAB');
    const fork = db.stores.projects.records
      .map((record) => record.value)
      .find((p) => p.id !== shared && textIn(db, p.id)?.includes('FROM THE FIRST TAB'));
    expect(fork?.name).toBe('Modern CV (this tab)');
    await statusSeen(page, 'was changed in another tab');
  });
}

for (const event of ['pagehide', 'visibilitychange']) {
  test(`${event} in a tab that was clean when the other tab deleted forks instead of resurrecting`, async ({ page, context }) => {
    await openApp(page);
    const shared = dbActiveId(await readDb(page));
    // A second project, so the shared one may be deleted at all.
    await duplicate(page);
    await projectSelect(page).selectOption(shared);
    // The switch auto-compiles: wait for it to settle so the active pointer
    // names the shared project before the second tab opens on it.
    await expect(status(page)).toContainText(/Compiled .* successfully/);
    await expect(recompile(page)).toBeEnabled();
    const second = await context.newPage();
    await openApp(second);
    await page.evaluate(() => {
      window.__writes = [];
      new BroadcastChannel('latex-cv-editor').addEventListener('message', (e) => window.__writes.push(e.data));
    });
    await confirmDelete(second, 'project', 'project');
    await waitForDb(page, (db) => dbProject(db, shared) === null);
    await expect.poll(() => page.evaluate(() => window.__writes.length)).toBeGreaterThan(0);
    await suspendDebounce(page);
    await type(page, 'FROM THE FIRST TAB');
    await expect(editor(page)).toContainText('FROM THE FIRST TAB');
    await page.evaluate((event) => {
      if (event === 'visibilitychange') {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden' });
        document.dispatchEvent(new Event(event));
      } else {
        window.dispatchEvent(new PageTransitionEvent(event));
      }
    }, event);
    // The deleted id stays deleted; this tab's edit is forked to a copy.
    await waitForDb(page, (db) => {
      const forks = db.stores.projects.records
        .map((record) => record.value)
        .filter((p) => p.id !== shared && textIn(db, p.id)?.includes('FROM THE FIRST TAB'));
      return forks.length === 1 && dbProject(db, shared) === null;
    });
    const db = await readDb(page);
    expect(dbProject(db, shared)).toBeNull();
    const fork = db.stores.projects.records
      .map((record) => record.value)
      .find((p) => p.id !== shared && textIn(db, p.id)?.includes('FROM THE FIRST TAB'));
    expect(fork?.name).toBe('Modern CV (this tab)');
    await statusSeen(page, 'was changed in another tab');
  });
}

for (const event of ['pagehide', 'visibilitychange']) {
  test(`${event} during an in-flight save of a stale project forks without a phantom save error`, async ({ page, context }) => {
    await openApp(page);
    const shared = dbActiveId(await readDb(page));
    const second = await context.newPage();
    await openApp(second);
    await page.evaluate(() => {
      window.__writes = [];
      new BroadcastChannel('latex-cv-editor').addEventListener('message', (e) => window.__writes.push(e.data));
    });
    await type(second, 'FROM THE SECOND TAB');
    await waitForDb(page, (db) => textIn(db, shared)?.includes('FROM THE SECOND TAB'));
    await expect.poll(() => page.evaluate(() => window.__writes.length)).toBeGreaterThan(0);
    const write = await holdWrite(page, 'projects');
    await type(page, 'FROM THE FIRST TAB');
    await expect(editor(page)).toContainText('FROM THE FIRST TAB');
    await write.started();
    await page.evaluate((event) => {
      if (event === 'visibilitychange') {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden' });
        document.dispatchEvent(new Event(event));
      } else {
        window.dispatchEvent(new PageTransitionEvent(event));
      }
    }, event);
    // The page-hide fork does not wait for the held save, which conflicts anyway.
    await waitForDb(page, (db) => {
      const forks = db.stores.projects.records
        .map((record) => record.value)
        .filter((p) => p.id !== shared && textIn(db, p.id)?.includes('FROM THE FIRST TAB'));
      return forks.length === 1 && textIn(db, shared)?.includes('FROM THE SECOND TAB');
    });
    await write.finish();
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
    const db = await readDb(page);
    expect(textIn(db, shared)).toContain('FROM THE SECOND TAB');
    expect(textIn(db, shared)).not.toContain('FROM THE FIRST TAB');
    const fork = db.stores.projects.records
      .map((record) => record.value)
      .find((p) => p.id !== shared && textIn(db, p.id)?.includes('FROM THE FIRST TAB'));
    expect(fork?.name).toBe('Modern CV (this tab)');
    await expect(status(page)).not.toContainText('Could not save');
    await statusSeen(page, 'was changed in another tab');
  });
}

for (const event of ['pagehide', 'visibilitychange']) {
  test(`${event} after a save whose completion raced a deletion keeps the project deleted`, async ({ page, context }) => {
    await openApp(page);
    const shared = dbActiveId(await readDb(page));
    // A second project, so the shared one may be deleted at all.
    await duplicate(page);
    await projectSelect(page).selectOption(shared);
    // The switch auto-compiles: wait for it to settle so the active pointer
    // names the shared project before the second tab opens on it.
    await expect(status(page)).toContainText(/Compiled .* successfully/);
    await expect(recompile(page)).toBeEnabled();
    const second = await context.newPage();
    await openApp(second);
    await page.evaluate(() => {
      window.__writes = [];
      new BroadcastChannel('latex-cv-editor').addEventListener('message', (e) => window.__writes.push(e.data));
    });
    // This tab's save commits, but its completion is held back while the
    // other tab deletes the project and the broadcast arrives here.
    const write = await holdWrite(page, 'projects');
    await type(page, 'DURING THE HELD SAVE');
    await write.started();
    await confirmDelete(second, 'project', 'project');
    await waitForDb(page, (db) => dbProject(db, shared) === null);
    await expect.poll(() => page.evaluate(() => window.__writes.length)).toBeGreaterThan(0);
    await write.finish();
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await suspendDebounce(page);
    await type(page, 'AFTER THE HELD SAVE');
    await expect(editor(page)).toContainText('AFTER THE HELD SAVE');
    await page.evaluate((event) => {
      if (event === 'visibilitychange') {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden' });
        document.dispatchEvent(new Event(event));
      } else {
        window.dispatchEvent(new PageTransitionEvent(event));
      }
    }, event);
    // The completing save must not unmark the deletion, so the edit forks
    // instead of resurrecting the deleted project under the shared id.
    await waitForDb(page, (db) => {
      const forks = db.stores.projects.records
        .map((record) => record.value)
        .filter((p) => p.id !== shared && textIn(db, p.id)?.includes('AFTER THE HELD SAVE'));
      return forks.length === 1 && dbProject(db, shared) === null;
    });
    const db = await readDb(page);
    expect(dbProject(db, shared)).toBeNull();
    const fork = db.stores.projects.records
      .map((record) => record.value)
      .find((p) => p.id !== shared && textIn(db, p.id)?.includes('AFTER THE HELD SAVE'));
    expect(fork?.name).toBe('Modern CV (this tab)');
    await statusSeen(page, 'was changed in another tab');
  });
}

for (const event of ['pagehide', 'visibilitychange']) {
  test(`${event} after a save whose completion raced another tab's write keeps that write`, async ({ page, context }) => {
    await openApp(page);
    const shared = dbActiveId(await readDb(page));
    const second = await context.newPage();
    await openApp(second);
    await page.evaluate(() => {
      window.__writes = [];
      new BroadcastChannel('latex-cv-editor').addEventListener('message', (e) => window.__writes.push(e.data));
    });
    // This tab's save commits, but its completion is held back while the
    // other tab reloads onto that revision and saves its own on top of it.
    const write = await holdWrite(page, 'projects');
    await type(page, 'FIRST TAB HELD WRITE');
    await write.started();
    await second.reload();
    await statusSeen(second, 'Loaded project');
    await expect(status(second)).toContainText(/Compiled .* successfully/);
    await expect(recompile(second)).toBeEnabled();
    await type(second, 'SECOND TAB OVERWRITE');
    await waitForDb(page, (db) => textIn(db, shared)?.includes('SECOND TAB OVERWRITE'));
    await expect.poll(() => page.evaluate(() => window.__writes.length)).toBeGreaterThan(0);
    await write.finish();
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await suspendDebounce(page);
    await type(page, 'FIRST TAB LATER EDIT');
    await expect(editor(page)).toContainText('FIRST TAB LATER EDIT');
    await page.evaluate((event) => {
      if (event === 'visibilitychange') {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden' });
        document.dispatchEvent(new Event(event));
      } else {
        window.dispatchEvent(new PageTransitionEvent(event));
      }
    }, event);
    // The completing save must not unmark the other tab's newer revision, so
    // the later edit forks instead of overwriting it under the shared id.
    await waitForDb(page, (db) => {
      const forks = db.stores.projects.records
        .map((record) => record.value)
        .filter((p) => p.id !== shared && textIn(db, p.id)?.includes('FIRST TAB LATER EDIT'));
      return forks.length === 1
        && textIn(db, shared)?.includes('SECOND TAB OVERWRITE')
        && !textIn(db, shared)?.includes('FIRST TAB LATER EDIT');
    });
    const db = await readDb(page);
    expect(textIn(db, shared)).toContain('SECOND TAB OVERWRITE');
    expect(textIn(db, shared)).not.toContain('FIRST TAB LATER EDIT');
    const fork = db.stores.projects.records
      .map((record) => record.value)
      .find((p) => p.id !== shared && textIn(db, p.id)?.includes('FIRST TAB LATER EDIT'));
    expect(fork?.name).toBe('Modern CV (this tab)');
    await statusSeen(page, 'was changed in another tab');
  });
}

test('deleting the last .tex leaves the entry point intact', async ({ page }) => {
  await openApp(page);
  await upload(page, 'image.png');
  await expect(fileItem(page, 'image.png')).toBeVisible();
  await fileItem(page, 'sections/experience.tex').click();
  await confirmDelete(page, 'file-actions', 'file');
  await expect(fileItem(page, 'sections/experience.tex')).toHaveCount(0);
  await confirmDelete(page, 'file-actions', 'file');
  await expect(status(page)).toHaveText('Project must keep at least one .tex file.');
  await expect(fileItem(page, 'main.tex')).toBeVisible();
  await expect(editor(page)).toBeVisible();
  await recompile(page).click();
  await expect(status(page)).toHaveText('Compiled main.tex successfully');
  expect(dbMainText(await readDb(page))).not.toBe('');
});

test('clean switch, export and compile do not overwrite another tab’s edit', async ({ page, context }) => {
  await openApp(page);
  const copy = await duplicate(page);
  const other = await otherProject(page);
  const second = await context.newPage();
  await openApp(second);
  await type(page, 'FIRST TAB SAVED THIS');
  await waitForDb(page, (db) => textIn(db, copy)?.includes('FIRST TAB SAVED THIS'));
  expect(await editorText(second)).not.toContain('FIRST TAB SAVED THIS');
  const download = second.waitForEvent('download');
  await menuClick(second, 'project', 'export-zip-btn');
  await (await download).path();
  await recompile(second).click();
  await expect(recompile(second)).toBeEnabled();
  await projectSelect(second).selectOption(other);
  await expect(projectSelect(second)).toHaveValue(other);
  expect(textIn(await readDb(page), copy)).toContain('FIRST TAB SAVED THIS');
});

test('a stale 429 keeps the retry countdown without replacing the reopened project status', async ({ page }) => {
  let finishCompile;
  const hold = new Promise((resolve) => { finishCompile = resolve; });
  const api = await openApp(page, {
    compile: ({ index }) => index === 2
      ? { hold, then: { status: 429, retryAfter: 60, error: 'Stale request was limited' } }
      : undefined,
  });
  const copy = await duplicate(page);
  const other = await otherProject(page);
  await recompile(page).click();
  await expect.poll(() => api.requests.length).toBe(3);
  try {
    await projectSelect(page).selectOption(other);
    await expect(projectSelect(page)).toHaveValue(other);
    await projectSelect(page).selectOption(copy);
    await expect(projectSelect(page)).toHaveValue(copy);
  } finally {
    finishCompile();
  }
  await expect(recompile(page)).toHaveText(/Retry in/i);
  await expect(status(page)).toHaveText('Loaded project "Modern CV (Copy)"');
  await expect(page.locator('#open-log-btn')).toBeDisabled();
});

test('a new file can become the main file before its first save finishes', async ({ page }) => {
  const api = await openApp(page);
  const write = await holdWrite(page, 'projects');
  await editName(page, 'file', 'new-file-btn', 'alt.tex');
  await write.started();

  try {
    await expect(page.locator('.action-dialog')).toBeHidden();
    await expect(editor(page)).toBeFocused();
    await page.keyboard.insertText('\\usepackage{fontspec}\n');
    await menuClick(page, 'file-actions', 'set-main-btn');
    await expect(status(page)).toHaveText('Set alt.tex as main entry file. Switched engine to xelatex');
  } finally {
    await write.finish();
  }

  await waitForDb(page, (db) => {
    const project = dbProject(db, dbActiveId(db));
    return project?.mainFile === 'alt.tex' && project.engine === 'xelatex';
  });
  await recompile(page).click();
  await expect(status(page)).toHaveText('Compiled alt.tex successfully');
  expect(api.requests.at(-1).manifest).toMatchObject({ mainFile: 'alt.tex', engine: 'xelatex' });
});
