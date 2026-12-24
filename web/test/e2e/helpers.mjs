/**
 * Shared helpers for the e2e specs. Everything the app gets from the network
 * is answered here with fixtures, so the suite never needs the Go backend.
 */
import { expect } from '@playwright/test';
import { DB_NAME, pdfBase64, TEMPLATES } from './fixtures.mjs';

export const status = (page) => page.locator('#status-msg');

// --- network stubs -------------------------------------------------------------

export function okCompileResult({ manifest, pages = 1, durationMs = 1234 } = {}) {
  return {
    ok: true,
    jobId: 'job-e2e',
    engine: manifest?.engine ?? 'pdflatex',
    durationMs,
    pages,
    passes: 2,
    peakRssKb: 61440,
    exitReason: 'ok',
    errors: [],
    logTail: 'e2e compile log tail',
    pdfBase64: pdfBase64(pages),
  };
}

export function failedCompileResult() {
  return {
    ok: false,
    jobId: 'job-e2e',
    engine: 'pdflatex',
    durationMs: 2345,
    pages: 0,
    passes: 1,
    peakRssKb: 20480,
    exitReason: 'timeout',
    errors: [
      { line: 4, message: 'Undefined control sequence.' },
      { line: 0, message: 'Emergency stop.' },
    ],
    logTail: 'LOG TAIL LINE ONE\nLOG TAIL TWO',
  };
}

function parseManifest(bodyText) {
  const match = /name="manifest"\r\n\r\n(\{[\s\S]*?\})\r\n/.exec(bodyText);
  if (!match) throw new Error('e2e: no manifest part in compile request');
  return JSON.parse(match[1]);
}

/**
 * Installs fixtures for /api/templates and /api/compile.
 *
 * `compile` receives { manifest, body, index } and returns a response spec:
 *   { json }                     -> 200 with that JSON body (default: ok result)
 *   { status, error, retryAfter } -> error response, Retry-After header optional
 *   { abort: true }              -> network failure
 *   { hold: promise, then: spec } -> waits for the promise first
 *   { delay: ms, ... }           -> waits ms before answering
 * Returns an api object; api.requests grows with every compile request.
 */
export async function stubApi(page, { templates = TEMPLATES, templatesFail = false, compile } = {}) {
  const api = { requests: [] };

  await page.route('**/api/templates', (route) => {
    if (templatesFail) return route.fulfill({ status: 500, body: 'templates unavailable' });
    return route.fulfill({ json: templates });
  });

  await page.route('**/api/compile', async (route) => {
    const request = route.request();
    const body = request.postDataBuffer()?.toString('utf8') ?? '';
    const manifest = parseManifest(body);
    const entry = { manifest, body, index: api.requests.length };
    api.requests.push(entry);

    let spec = compile ? compile(entry, api) : { json: okCompileResult({ manifest }) };
    if (!spec) spec = { json: okCompileResult({ manifest }) };
    if (spec.delay) await new Promise((resolve) => setTimeout(resolve, spec.delay));
    if (spec.hold) await spec.hold;
    if (spec.then) spec = typeof spec.then === 'function' ? spec.then(entry, api) : spec.then;
    if (spec.abort) return route.abort();
    if (spec.status) {
      const headers = { 'Content-Type': 'application/json' };
      if (spec.retryAfter !== undefined) headers['Retry-After'] = String(spec.retryAfter);
      return route.fulfill({
        status: spec.status,
        headers,
        body: JSON.stringify(spec.body ?? { error: spec.error ?? `HTTP ${spec.status}` }),
      });
    }
    return route.fulfill({ json: spec.json ?? okCompileResult({ manifest }) });
  });

  return api;
}

/**
 * Opens the app on a fresh profile. By default waits until the auto-compile
 * after opening has fully settled: the status turns to "Compiled ...", the PDF
 * has rendered and the Recompile button is enabled again (the app sets the
 * success status before rendering the PDF, so the button is the reliable
 * "nothing in flight" signal).
 */
export async function openApp(page, opts = {}) {
  await trackStatuses(page);
  const api = await stubApi(page, opts);
  await page.goto('/');
  // "Loaded project ..." is transient: the auto-compile overwrites it in the
  // same task, so it is only observable in the recorded status history.
  await statusSeen(page, opts.loaded ?? 'Loaded project');
  if (opts.settle === false) return api;
  if (opts.settle === undefined) {
    await expect(status(page)).toContainText(/Compiled .* successfully/);
    await expect(page.locator('#recompile-btn')).toBeEnabled();
    await expect(page.locator('#recompile-btn')).toHaveText('Recompile');
    return api;
  }
  await expect(status(page)).toContainText(opts.settle);
  return api;
}

// --- status history -------------------------------------------------------------

/**
 * Records every text the status bar ever showed, including statuses that are
 * replaced within a single task and therefore never paint (e.g. "Loaded
 * project" right before the auto-compile's "Compiling ..."). MutationObserver
 * batches consecutive mutations, so intermediate values are recovered from the
 * mutation records (added text nodes / characterData oldValue), not from the
 * live element, and the live value is appended to stay correct if the port
 * updates the status through a different DOM path.
 */
export async function trackStatuses(page) {
  await page.addInitScript(() => {
    window.__statuses = [];
    const attach = () => {
      const el = document.getElementById('status-msg');
      if (!el || el.__tracked) return;
      el.__tracked = true;
      window.__statuses.push(el.textContent);
      const push = (records) => {
        for (const r of records) {
          if (r.type === 'childList') {
            for (const node of r.addedNodes) window.__statuses.push(node.textContent);
          } else if (r.type === 'characterData' && r.oldValue !== null) {
            window.__statuses.push(r.oldValue);
          }
        }
        window.__statuses.push(el.textContent);
      };
      new MutationObserver(push).observe(el, { childList: true, characterData: true, subtree: true });
    };
    attach();
    new MutationObserver(attach).observe(document, { childList: true, subtree: true });
  });
}

export function statuses(page) {
  return page.evaluate(() => window.__statuses ?? []);
}

/** Waits until a status containing `expected` (string or regex) has been shown. */
export async function statusSeen(page, expected, { timeout = 5000 } = {}) {
  await expect
    .poll(
      async () => {
        const list = await page.evaluate(() => window.__statuses ?? []);
        return list.some((s) => (typeof expected === 'string' ? s.includes(expected) : expected.test(s)));
      },
      { timeout },
    )
    .toBe(true);
}

// --- app state readers -----------------------------------------------------------

export function editorText(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('.cm-content .cm-line'))
      .map((el) => el.textContent)
      .join('\n'),
  );
}

export async function fileList(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('#file-list .file-item')).map((el) => ({
      name: el.querySelector('.file-name').textContent,
      main: el.dataset.main === 'true',
      active: el.classList.contains('active'),
    })),
  );
}

export function fileItem(page, path) {
  return page.locator('#file-list .file-item').filter({ hasText: path });
}

export async function projectNames(page) {
  return page.locator('#project-select option').allTextContents();
}

export async function paneWidth(page, id) {
  return page.evaluate((sel) => Math.round(document.querySelector(sel).getBoundingClientRect().width), id);
}

// --- editor menus and dialogs ----------------------------------------------------

export async function menuClick(page, menu, action) {
  await page.locator(`#${menu}-menu-trigger`).click();
  await page.locator(`#${action}`).click();
}

export async function editName(page, menu, action, value) {
  await menuClick(page, menu, action);
  const dialog = page.locator('.action-dialog');
  await dialog.locator('input').fill(value);
  await dialog.locator('button[type="submit"]').click();
}

export function acceptPrompt(page, value) {
  page.once('dialog', (dialog) => dialog.accept(value));
}

export function dismissDialog(page) {
  page.once('dialog', (dialog) => dialog.dismiss());
}

// --- IndexedDB access (runs inside the browser, no imports allowed) ----------------

/**
 * Dumps the whole database as JSON-safe data (Uint8Array -> { $bytes: base64 },
 * object keys sorted) so dumps are comparable with deep equality. Opens with
 * the app's schema (version 1) so polling before the app's first open cannot
 * leave a store-less database behind. Takes a single [dbName, dbVersion]
 * argument because page.evaluate passes exactly one argument.
 */
function dumpDbInPage([dbName, dbVersion]) {
  function toB64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }
  function encode(v) {
    if (v instanceof Uint8Array) return { $bytes: toB64(v) };
    if (v instanceof ArrayBuffer) return { $bytes: toB64(new Uint8Array(v)) };
    if (Array.isArray(v)) return v.map(encode);
    if (v && typeof v === 'object') {
      const o = {};
      for (const k of Object.keys(v).sort()) o[k] = encode(v[k]);
      return o;
    }
    return v;
  }
  function request(store, method, ...args) {
    return new Promise((resolve, reject) => {
      const r = store[method](...args);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(dbName, dbVersion);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = async () => {
      const db = open.result;
      try {
        const stores = {};
        for (const name of Array.from(db.objectStoreNames)) {
          const tx = db.transaction(name, 'readonly');
          const store = tx.objectStore(name);
          const keys = await request(store, 'getAllKeys');
          const values = await request(store, 'getAll');
          stores[name] = {
            keyPath: store.keyPath,
            autoIncrement: store.autoIncrement,
            records: keys.map((key, i) => ({ key: encode(key), value: encode(values[i]) })),
          };
        }
        db.close();
        resolve({ name: db.name, version: db.version, stores });
      } catch (err) {
        db.close();
        reject(err);
      }
    };
  });
}

export function readDb(page, dbName = DB_NAME) {
  return page.evaluate(dumpDbInPage, [dbName, 1]);
}
/** Restores a dump produced by dumpDbInPage; resolves once every put committed. */
function restoreDbInPage(db) {
  function decode(v) {
    if (Array.isArray(v)) return v.map(decode);
    if (v && typeof v === 'object') {
      if (v.$bytes) {
        const bin = atob(v.$bytes);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      }
      const o = {};
      for (const k of Object.keys(v)) o[k] = decode(v[k]);
      return o;
    }
    return v;
  }
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(db.name, db.version);
    open.onupgradeneeded = () => {
      const d = open.result;
      for (const name of Object.keys(db.stores)) {
        if (d.objectStoreNames.contains(name)) continue;
        const info = db.stores[name];
        d.createObjectStore(name, info.keyPath ? { keyPath: info.keyPath } : undefined);
      }
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const d = open.result;
      const tx = d.transaction(Object.keys(db.stores), 'readwrite');
      tx.oncomplete = () => {
        d.close();
        resolve(true);
      };
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
      for (const name of Object.keys(db.stores)) {
        const info = db.stores[name];
        const store = tx.objectStore(name);
        for (const rec of info.records) {
          const value = decode(rec.value);
          store.put(value, info.keyPath ? undefined : decode(rec.key));
        }
      }
    };
  });
}

/**
 * Seeds the fixture on the app's origin. Uses /favicon.svg (a same-origin
 * static page that runs no app code) so seeding completes before the app's
 * scripts ever open the database; the app page is loaded afterwards.
 */
export async function seedFixture(page, db) {
  await page.goto('/favicon.svg');
  await page.evaluate(restoreDbInPage, db);
  const roundtrip = await page.evaluate(dumpDbInPage, [db.name, db.version]);
  expect(roundtrip).toEqual(db);
}

// --- dump navigation helpers -----------------------------------------------------

export function dbProject(db, id) {
  return db.stores.projects.records.map((r) => r.value).find((p) => p.id === id) ?? null;
}

export function dbActiveId(db) {
  const rec = db.stores.meta.records.find((r) => r.key === 'activeProjectId');
  return rec ? rec.value : null;
}

export function dbMainText(db) {
  const project = dbProject(db, dbActiveId(db));
  if (!project) return '';
  const file = project.files.find((f) => f.path === project.mainFile);
  return file?.text ?? '';
}

/** Polls the database until `predicate` returns true. */
export async function waitForDb(page, predicate, timeout = 5000) {
  await expect
    .poll(
      async () => {
        try {
          return predicate(await readDb(page));
        } catch {
          return false;
        }
      },
      { timeout },
    )
    .toBe(true);
}
