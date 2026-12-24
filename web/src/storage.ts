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

/** Kept open so a write can be issued while the page unloads. */
let connection: IDBDatabase | null = null;

/** updatedAt of every revision this tab has read or written, per project. */
const seen = new Map<string, Set<number>>();
const persisted = new Set<string>();

const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('latex-cv-editor') : null;

/** Calls `listener` with the id of a project another tab has written or deleted. */
export function onOtherTabWrite(listener: (id: string) => void): () => void {
  const receive = (event: MessageEvent<string>) => listener(event.data);
  channel?.addEventListener('message', receive);
  return () => channel?.removeEventListener('message', receive);
}

function remember(project: ProjectRecord): void {
  const revisions = seen.get(project.id) ?? new Set<number>();
  seen.set(project.id, revisions.add(project.updatedAt));
}

function openDB(): Promise<IDBDatabase> {
  if (connection) return Promise.resolve(connection);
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
      const db = req.result;
      if (failed) {
        db.close();
        return;
      }
      if (connection) db.close();
      else {
        connection = db;
        const forget = () => {
          if (connection === db) connection = null;
        };
        db.onversionchange = () => {
          forget();
          db.close();
        };
        db.onclose = forget;
      }
      resolve(connection);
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
  // With an open connection the transaction starts in the calling task.
  const db = connection ?? await openDB();
  const tx = db.transaction(name, mode);
  const request = run(tx.objectStore(name));
  await txDone(tx);
  return request.result;
}

export async function listProjects(): Promise<ProjectRecord[]> {
  const items: ProjectRecord[] = await withStore(STORE_PROJECTS, 'readonly', (store) => store.getAll());
  return items.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Marks a stored record as the one this tab is now editing. */
export function adoptProject(project: ProjectRecord): void {
  remember(project);
  persisted.add(project.id);
}

/**
 * Writes the project, unless another tab has changed or deleted it since this
 * tab read it. Returns false in that case and leaves the stored record alone.
 */
export async function saveProject(project: ProjectRecord): Promise<boolean> {
  let conflict = false;
  let failure: unknown;
  await withStore(STORE_PROJECTS, 'readwrite', (store) => {
    const current = store.get(project.id);
    current.onsuccess = () => {
      const stored = current.result as ProjectRecord | undefined;
      conflict = stored ? !seen.get(project.id)?.has(stored.updatedAt) : persisted.has(project.id);
      if (conflict) return;
      remember(project);
      try {
        store.put(project);
      } catch (err) {
        // Thrown inside a callback, the reason would be lost in a bare abort.
        failure = err;
        store.transaction.abort();
      }
    };
    return current;
  }).catch((err) => {
    throw failure ?? err;
  });
  if (conflict) return false;
  persisted.add(project.id);
  channel?.postMessage(project.id);
  return true;
}

/**
 * For a page that is going away: the unconditional write is issued in the
 * calling task, because no later callback is sure to run.
 */
export function saveProjectNow(project: ProjectRecord): void {
  if (!connection) return;
  try {
    const tx = connection.transaction(STORE_PROJECTS, 'readwrite');
    tx.objectStore(STORE_PROJECTS).put(project);
    remember(project);
    tx.oncomplete = () => {
      persisted.add(project.id);
      channel?.postMessage(project.id);
    };
    tx.commit?.();
  } catch {
    // The ordinary save that follows reports the failure.
  }
}

export async function deleteProject(id: string): Promise<void> {
  await withStore(STORE_PROJECTS, 'readwrite', (store) => store.delete(id));
  seen.delete(id);
  persisted.delete(id);
  channel?.postMessage(id);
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
