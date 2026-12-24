export type LatexEngine = 'pdflatex' | 'xelatex';

export interface ProjectFile {
  path: string;
  kind: 'text' | 'binary';
  text?: string;
  bytes?: Uint8Array;
  size: number;
  updatedAt: number;
}

export interface ProjectRecord {
  id: string;
  name: string;
  engine: LatexEngine;
  mainFile: string;
  updatedAt: number;
  files: ProjectFile[];
}

const DB_NAME = 'latex-cv-editor-db';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_META = 'meta';
const KEY_ACTIVE_PROJECT = 'activeProjectId';

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    let failed = false;
    const fail = (err: Error) => {
      failed = true;
      window.clearTimeout(timeout);
      reject(err);
    };
    const timeout = window.setTimeout(() => fail(new Error('Browser storage did not respond. Try again.')), 10_000);
    req.onblocked = () => fail(new Error('Browser storage is blocked. Close other tabs using this app and try again.'));
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META);
      }
    };
    req.onsuccess = () => {
      window.clearTimeout(timeout);
      if (failed) req.result.close();
      else resolve(req.result);
    };
    req.onerror = () => fail(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

async function withStore<T>(
  name: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDB();
  try {
    const tx = db.transaction(name, mode);
    const request = run(tx.objectStore(name));
    await txDone(tx);
    return request.result;
  } finally {
    db.close();
  }
}

export async function listProjects(): Promise<ProjectRecord[]> {
  const items: ProjectRecord[] = await withStore(STORE_PROJECTS, 'readonly', (store) => store.getAll());
  return items.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveProject(project: ProjectRecord): Promise<void> {
  await withStore(STORE_PROJECTS, 'readwrite', (store) => store.put(project));
}

export async function deleteProject(id: string): Promise<void> {
  await withStore(STORE_PROJECTS, 'readwrite', (store) => store.delete(id));
}

export async function getActiveProjectId(): Promise<string | null> {
  const id: string | undefined = await withStore(STORE_META, 'readonly', (store) => store.get(KEY_ACTIVE_PROJECT));
  return id ?? null;
}

export async function setActiveProjectId(id: string): Promise<void> {
  await withStore(STORE_META, 'readwrite', (store) => store.put(id, KEY_ACTIVE_PROJECT));
}

export function createProjectId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `proj-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function cloneProjectFiles(files: ProjectFile[]): ProjectFile[] {
  return files.map((f) => ({
    ...f,
    bytes: f.bytes ? new Uint8Array(f.bytes) : undefined,
  }));
}

export function totalProjectBytes(project: ProjectRecord): number {
  return project.files.reduce((sum, f) => sum + f.size, 0);
}
