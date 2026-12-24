import { fetchTemplates, type TemplateInfo } from '../api';
import { LatexEditor } from '../editor';
import { ErrorPanel } from '../errorPanel';
import { PdfPreview } from '../pdfPreview';
import {
  cloneProjectFiles,
  createProjectId,
  deleteProject,
  getActiveProjectId,
  listProjects,
  saveProject,
  setActiveProjectId,
  type LatexEngine,
  type ProjectFile,
  type ProjectRecord,
} from '../storage';
import {
  isTextFile,
  MAX_ASSET_BYTES,
  MAX_FILES,
  validateMainTexPath,
  validateRelativePath,
} from '../validation';
import { exportProjectZip, importProjectZip } from '../zip';
import { CompileController } from './compile';
import { FALLBACK_TEMPLATE, fileByteLength, projectFromTemplate, withFile, withFiles, withProject } from './updates';

export type StatusKind = 'neutral' | 'ok' | 'error';

export interface EditorState {
  ready: boolean;
  templates: TemplateInfo[];
  projects: ProjectRecord[];
  activeProject: ProjectRecord | null;
  activeFilePath: string | null;
  compiling: boolean;
  hasCompiledOnce: boolean;
  statusText: string;
  statusKind: StatusKind;
  compileMetaText: string;
  pageWarning: boolean;
  hasLog: boolean;
  templateModalOpen: boolean;
  cooldownActive: boolean;
  recompileLabel: string;
}

export interface EditorViews {
  editor: LatexEditor | null;
  preview: PdfPreview | null;
  errors: ErrorPanel | null;
}

const AUTOSAVE_DELAY_MS = 250;

const initialState: EditorState = {
  ready: false,
  templates: [],
  projects: [],
  activeProject: null,
  activeFilePath: null,
  compiling: false,
  hasCompiledOnce: false,
  statusText: 'Initializing...',
  statusKind: 'neutral',
  compileMetaText: '',
  pageWarning: false,
  hasLog: false,
  templateModalOpen: false,
  cooldownActive: false,
  recompileLabel: 'Recompile',
};

type Listener = () => void;

/**
 * Single source of truth for the editor UI, consumed by React through
 * useSyncExternalStore. Keeps the previous main.ts behaviour: same strings,
 * same 250 ms autosave debounce, same IndexedDB format (untouched storage
 * module). Project/file records are updated immutably; the save timer tracks
 * the pending project id and always persists the newest version of it.
 *
 * `generation` separates store lifetimes (StrictMode remount, unmount):
 * async continuations from an older generation must not write state. `init`
 * is serialized so a remount's init cannot race the previous one's seeding
 * on an empty database.
 */
export class EditorStore {
  private _state: EditorState = initialState;
  private listeners = new Set<Listener>();
  private saveTimer: number | null = null;
  private pendingSaveProjectId: string | null = null;
  private initChain: Promise<void> = Promise.resolve();

  readonly views: EditorViews = { editor: null, preview: null, errors: null };
  readonly compile = new CompileController(this);
  generation = 0;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): EditorState => this._state;

  get state(): EditorState {
    return this._state;
  }

  set(patch: Partial<EditorState>): void {
    this._state = { ...this._state, ...patch };
    for (const listener of this.listeners) listener();
  }

  setCooldownState(active: boolean, recompileLabel: string): void {
    if (
      this.state.cooldownActive === active &&
      this.state.recompileLabel === recompileLabel
    ) {
      return;
    }
    this.set({ cooldownActive: active, recompileLabel });
  }

  status(text: string, kind: StatusKind = 'neutral'): void {
    this.set({ statusText: text, statusKind: kind });
  }

  // --- lifecycle -------------------------------------------------------------

  init(): Promise<void> {
    // If this init was superseded (disposed) before its turn came, do not
    // run it: a StrictMode remount's init must not race the previous one.
    const calledAtGeneration = this.generation;
    const run = this.initChain.then(() => {
      if (calledAtGeneration !== this.generation) return;
      return this.runInit();
    });
    this.initChain = run.catch(() => {});
    return run;
  }

  private async runInit(): Promise<void> {
    const generation = ++this.generation;
    try {
      try {
        const templates = await fetchTemplates();
        if (generation !== this.generation) return;
        this.set({ templates });
      } catch {
        if (generation !== this.generation) return;
        this.set({ templates: [FALLBACK_TEMPLATE] });
      }

      let projects = await listProjects();
      if (generation !== this.generation) return;
      if (projects.length === 0) {
        const seedTpl = this.state.templates[0] ?? FALLBACK_TEMPLATE;
        const seeded = projectFromTemplate(seedTpl, seedTpl.name);
        await saveProject(seeded);
        if (generation !== this.generation) return;
        projects = [seeded];
      }
      this.set({ projects, ready: true });

      const lastActiveId = await getActiveProjectId();
      if (generation !== this.generation) return;
      const initial = projects.find((p) => p.id === lastActiveId) ?? projects[0];
      await this.openProject(initial.id, true);
    } catch (err) {
      if (generation !== this.generation) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.status(`Initialization error: ${msg}`, 'error');
    }
  }

  dispose(): void {
    this.generation++;
    this.compile.dispose();
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.pendingSaveProjectId = null;
    // A compile in flight from the old generation leaves its finally-block
    // silent on purpose; the flag must not block a fresh generation.
    this.set({ compiling: false, cooldownActive: false, recompileLabel: 'Recompile' });
  }

  // --- saving ----------------------------------------------------------------

  scheduleSave(projectId: string): void {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
    }
    this.pendingSaveProjectId = projectId;
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void this.flushPendingSave();
    }, AUTOSAVE_DELAY_MS);
  }

  async flushPendingSave(): Promise<void> {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const pendingId = this.pendingSaveProjectId;
    this.pendingSaveProjectId = null;
    const target =
      (pendingId !== null
        ? this.state.projects.find((p) => p.id === pendingId)
        : null) ?? this.state.activeProject;
    if (target) {
      await saveProject(target);
    }
  }

  // --- projects ----------------------------------------------------------------

  async openProject(projectId: string, autoCompile = false): Promise<void> {
    const generation = this.generation;
    const project = this.state.projects.find((p) => p.id === projectId);
    if (!project) return;

    await this.flushPendingSave();
    if (generation !== this.generation) return;
    const active = this.state.projects.find((p) => p.id === projectId) ?? project;

    this.set({
      activeProject: active,
      activeFilePath: null,
      hasCompiledOnce: false,
      compileMetaText: '',
      pageWarning: false,
      hasLog: false,
    });
    await setActiveProjectId(active.id);
    if (generation !== this.generation) return;

    this.views.errors?.clear();
    this.views.preview?.clear();

    const initialFile =
      active.files.find((f) => f.path === active.mainFile)?.path ?? active.files[0]?.path ?? null;
    if (initialFile) {
      this.selectFile(initialFile);
    }
    this.status(`Loaded project "${active.name}"`);

    if (autoCompile) {
      // Let the "Loaded project" status commit before the auto-compile
      // overwrites it with "Compiling ...". The previous imperative app wrote
      // both values to the DOM in the same task; React would batch them into
      // one render and drop the intermediate status.
      await new Promise((resolve) => window.setTimeout(resolve, 0));
      if (generation !== this.generation) return;
      void this.compile.trigger();
    }
  }

  async createProjectFromTemplate(tpl: TemplateInfo, customName?: string): Promise<void> {
    const project = projectFromTemplate(tpl, customName);
    await saveProject(project);
    this.set({
      projects: [project, ...this.state.projects],
      templateModalOpen: false,
    });
    await this.openProject(project.id, true);
  }

  openTemplateModal(): void {
    this.set({ templateModalOpen: true });
  }

  closeTemplateModal(): void {
    this.set({ templateModalOpen: false });
  }

  async renameProject(nextName: string): Promise<boolean> {
    const proj = this.state.activeProject;
    if (!proj) return false;
    const next = nextName.trim();
    if (!next || next === proj.name) return false;
    const updated = { ...proj, name: next, updatedAt: Date.now() };
    await saveProject(updated);
    this.set({ projects: withProject(this.state.projects, updated), activeProject: updated });
    this.status(`Renamed project to "${next}"`, 'ok');
    return true;
  }

  async duplicateProject(): Promise<void> {
    const proj = this.state.activeProject;
    if (!proj) return;
    const copy: ProjectRecord = {
      id: createProjectId(),
      name: `${proj.name} (Copy)`,
      engine: proj.engine,
      mainFile: proj.mainFile,
      updatedAt: Date.now(),
      files: cloneProjectFiles(proj.files),
    };
    await saveProject(copy);
    this.set({ projects: [copy, ...this.state.projects] });
    await this.openProject(copy.id, true);
  }

  async deleteActiveProject(): Promise<void> {
    const proj = this.state.activeProject;
    if (!proj || this.state.projects.length <= 1) return;
    const idToDelete = proj.id;
    await deleteProject(idToDelete);
    const projects = this.state.projects.filter((p) => p.id !== idToDelete);
    this.set({ projects });
    const next = projects[0];
    if (next) {
      await this.openProject(next.id, true);
    }
  }

  async setEngine(engine: string): Promise<void> {
    const proj = this.state.activeProject;
    if (!proj) return;
    const next: LatexEngine = engine === 'xelatex' ? 'xelatex' : 'pdflatex';
    const updated = { ...proj, engine: next, updatedAt: Date.now() };
    await saveProject(updated);
    this.set({ projects: withProject(this.state.projects, updated), activeProject: updated });
    this.status(`Switched engine to ${next}`);
  }

  async importProjectFile(file: File): Promise<void> {
    const lower = file.name.toLowerCase();
    const buf = new Uint8Array(await file.arrayBuffer());
    const baseTitle = file.name.replace(/\.(zip|tex)$/i, '') || 'Imported CV';

    if (lower.endsWith('.zip')) {
      const imported = importProjectZip(buf);
      const proj: ProjectRecord = {
        id: createProjectId(),
        name: baseTitle,
        engine: 'pdflatex',
        mainFile: imported.mainFile,
        updatedAt: Date.now(),
        files: imported.files,
      };
      await saveProject(proj);
      this.set({ projects: [proj, ...this.state.projects] });
      await this.openProject(proj.id, true);
      this.status(`Imported "${proj.name}" (${proj.files.length} files)`, 'ok');
      return;
    }

    if (lower.endsWith('.tex')) {
      const text = new TextDecoder('utf-8').decode(buf);
      const filename = file.name.replace(/[^a-zA-Z0-9._-]/g, '_') || 'main.tex';
      const pathErr = validateMainTexPath(filename);
      const mainFile = pathErr ? 'main.tex' : filename;
      const now = Date.now();
      const proj: ProjectRecord = {
        id: createProjectId(),
        name: baseTitle,
        engine: 'pdflatex',
        mainFile,
        updatedAt: now,
        files: [
          {
            path: mainFile,
            kind: 'text',
            text,
            size: buf.byteLength,
            updatedAt: now,
          },
        ],
      };
      await saveProject(proj);
      this.set({ projects: [proj, ...this.state.projects] });
      await this.openProject(proj.id, true);
      this.status(`Imported "${mainFile}" as new project`, 'ok');
      return;
    }

    throw new Error('Please choose a .zip archive or a .tex file.');
  }

  exportZip(): void {
    const proj = this.state.activeProject;
    if (!proj) return;
    void this.flushPendingSave().then(() => {
      const current = this.state.projects.find((p) => p.id === proj.id) ?? proj;
      const zipBytes = exportProjectZip(current);
      const copy = new Uint8Array(zipBytes);
      const blob = new Blob([copy.buffer], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeName =
        current.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'cv-project';
      a.download = `${safeName}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.status(`Exported ${safeName}.zip`, 'ok');
    });
  }

  // --- files -------------------------------------------------------------------

  selectFile(path: string): void {
    const proj = this.state.activeProject;
    if (!proj) return;
    const file = proj.files.find((f) => f.path === path);
    if (!file) return;

    this.set({ activeFilePath: file.path });

    if (file.kind === 'text') {
      this.views.editor?.setReadOnly(false);
      this.views.editor?.setContent(file.text ?? '');
      this.views.editor?.focus();
    }
  }

  jumpToLine(line: number): void {
    if (this.state.activeProject && this.state.activeFilePath !== this.state.activeProject.mainFile) {
      this.selectFile(this.state.activeProject.mainFile);
    }
    this.views.editor?.jumpToLine(line);
  }

  openLog(): void {
    this.views.errors?.openLogManually();
  }

  updateActiveFileText(content: string): void {
    const proj = this.state.activeProject;
    const path = this.state.activeFilePath;
    if (!proj || !path) return;
    const file = proj.files.find((f) => f.path === path);
    if (!file || file.kind !== 'text') return;

    const updated = withFile(proj, path, { text: content, size: fileByteLength(content) });
    this.set({
      projects: withProject(this.state.projects, updated),
      activeProject: updated,
    });
    this.scheduleSave(updated.id);
  }

  async createFile(path: string): Promise<void> {
    const proj = this.state.activeProject;
    if (!proj) return;
    const raw = path.trim();
    if (!raw) return;
    const err = validateRelativePath(raw);
    if (err) {
      this.status(err, 'error');
      return;
    }
    if (!isTextFile(raw)) {
      this.status('New blank files must end with .tex, .cls, .sty, or .bib.', 'error');
      return;
    }
    if (proj.files.some((f) => f.path === raw)) {
      this.status(`File "${raw}" already exists.`, 'error');
      return;
    }

    const entry: ProjectFile = {
      path: raw,
      kind: 'text',
      text: `% ${raw}\n`,
      size: raw.length + 3,
      updatedAt: Date.now(),
    };
    const updated = withFiles(proj, [...proj.files, entry]);
    await saveProject(updated);
    this.set({
      projects: withProject(this.state.projects, updated),
      activeProject: updated,
    });
    this.selectFile(raw);
    this.status(`Created ${raw}`, 'ok');
  }

  async renameFile(nextPath: string): Promise<void> {
    const proj = this.state.activeProject;
    const oldPath = this.state.activeFilePath;
    if (!proj || !oldPath) return;

    const next = nextPath.trim();
    if (!next || next === oldPath) return;

    const err = validateRelativePath(next);
    if (err) {
      this.status(err, 'error');
      return;
    }
    if (proj.files.some((f) => f.path === next)) {
      this.status(`File "${next}" already exists.`, 'error');
      return;
    }
    if (oldPath === proj.mainFile && !next.toLowerCase().endsWith('.tex')) {
      this.status('Main file must keep a .tex extension.', 'error');
      return;
    }

    const updated = withFile(proj, oldPath, { path: next });
    if (proj.mainFile === oldPath) {
      updated.mainFile = next;
      updated.updatedAt = Date.now();
    }
    await saveProject(updated);
    this.set({
      projects: withProject(this.state.projects, updated),
      activeProject: updated,
    });
    this.selectFile(next);
    this.status(`Renamed ${oldPath} to ${next}`, 'ok');
  }

  async setMainFile(): Promise<void> {
    const proj = this.state.activeProject;
    const path = this.state.activeFilePath;
    if (!proj || !path) return;
    const err = validateMainTexPath(path);
    if (err) {
      this.status(err, 'error');
      return;
    }
    const updated = { ...proj, mainFile: path, updatedAt: Date.now() };
    await saveProject(updated);
    this.set({
      projects: withProject(this.state.projects, updated),
      activeProject: updated,
    });
    this.status(`Set ${path} as main entry file`, 'ok');
  }

  /**
   * Deleting the main file with no remaining .tex file reproduces the old
   * behaviour exactly: the removal is applied in memory, an error is shown
   * and nothing is persisted.
   */
  async deleteActiveFile(): Promise<void> {
    const proj = this.state.activeProject;
    const path = this.state.activeFilePath;
    if (!proj || !path || proj.files.length <= 1) return;

    let updated = withFiles(proj, proj.files.filter((f) => f.path !== path));
    if (proj.mainFile === path) {
      const fallbackTex = updated.files.find((f) => f.path.toLowerCase().endsWith('.tex'));
      if (!fallbackTex) {
        this.set({
          projects: withProject(this.state.projects, updated),
          activeProject: updated,
        });
        this.status('Project must keep at least one .tex file.', 'error');
        return;
      }
      updated = { ...updated, mainFile: fallbackTex.path };
    }
    await saveProject(updated);
    this.set({
      projects: withProject(this.state.projects, updated),
      activeProject: updated,
    });
    this.selectFile(updated.mainFile);
    this.status(`Deleted ${path}`, 'ok');
  }

  async addUploadedFiles(fileList: FileList | File[]): Promise<void> {
    const proj = this.state.activeProject;
    if (!proj) return;

    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    let files = [...proj.files];
    let added = 0;
    let lastAddedPath: string | null = null;

    for (const file of incoming) {
      const rawName = file.name.replace(/\\/g, '/').split('/').pop() ?? file.name;
      const relErr = validateRelativePath(rawName);
      if (relErr) {
        this.status(`Skipped "${file.name}": ${relErr}`, 'error');
        continue;
      }
      if (file.size > MAX_ASSET_BYTES) {
        this.status(`Skipped "${rawName}": exceeds 5 MB limit`, 'error');
        continue;
      }

      const existingIdx = files.findIndex((f) => f.path === rawName);
      if (existingIdx === -1 && files.length >= MAX_FILES) {
        this.status(`Cannot add "${rawName}": max ${MAX_FILES} files per project`, 'error');
        break;
      }

      const buf = new Uint8Array(await file.arrayBuffer());
      const now = Date.now();
      const entry: ProjectFile = isTextFile(rawName)
        ? {
            path: rawName,
            kind: 'text',
            text: new TextDecoder('utf-8', { fatal: false }).decode(buf),
            size: buf.byteLength,
            updatedAt: now,
          }
        : {
            path: rawName,
            kind: 'binary',
            bytes: buf,
            size: buf.byteLength,
            updatedAt: now,
          };

      if (existingIdx >= 0) {
        files[existingIdx] = entry;
      } else {
        files.push(entry);
      }
      added++;
      lastAddedPath = rawName;
    }

    if (added > 0) {
      const updated = withFiles(proj, files);
      await saveProject(updated);
      this.set({
        projects: withProject(this.state.projects, updated),
        activeProject: updated,
      });
      if (lastAddedPath) {
        this.selectFile(lastAddedPath);
      }
      this.status(`Added ${added} file${added === 1 ? '' : 's'} to project`, 'ok');
    }
  }
}
