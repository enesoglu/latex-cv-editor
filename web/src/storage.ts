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
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export async function listProjects(): Promise<ProjectRecord[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readonly');
    const req = tx.objectStore(STORE_PROJECTS).getAll();
    req.onsuccess = () => {
      const items = (req.result as ProjectRecord[]) ?? [];
      items.sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(items);
    };
    req.onerror = () => reject(req.error ?? new Error('Failed to list projects'));
  });
}

export async function saveProject(project: ProjectRecord): Promise<void> {
  const db = await openDB();
  const tx = db.transaction(STORE_PROJECTS, 'readwrite');
  tx.objectStore(STORE_PROJECTS).put(project);
  await txDone(tx);
}

export async function deleteProject(id: string): Promise<void> {
  const db = await openDB();
  const tx = db.transaction(STORE_PROJECTS, 'readwrite');
  tx.objectStore(STORE_PROJECTS).delete(id);
  await txDone(tx);
}

export async function getActiveProjectId(): Promise<string | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_META, 'readonly');
    const req = tx.objectStore(STORE_META).get(KEY_ACTIVE_PROJECT);
    req.onsuccess = () => resolve((req.result as string | undefined) ?? null);
    req.onerror = () => reject(req.error ?? new Error('Failed to read active project'));
  });
}

export async function setActiveProjectId(id: string): Promise<void> {
  const db = await openDB();
  const tx = db.transaction(STORE_META, 'readwrite');
  tx.objectStore(STORE_META).put(id, KEY_ACTIVE_PROJECT);
  await txDone(tx);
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
