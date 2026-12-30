import { fetchTemplates, type TemplateInfo } from '../api';
import { LatexEditor } from '../editor';
import { ErrorPanel } from '../errorPanel';
import { getLanguage, setLanguage, t, type Language, type Text } from '../i18n';
import { detectEngine, withFollowedEngine } from '../latex';
import { reasonOf } from '../messages';
import { PdfPreview } from '../pdfPreview';
import { savePreference } from '../preference';
import {
  adoptProject,
  cloneProjectFiles,
  createProjectId,
  deleteProject,
  getActiveProjectId,
  listProjects,
  onOtherTabWrite,
  saveProject,
  saveProjectNow,
  seenRevision,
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
import { StaleProjects } from './tabSync';
import { FALLBACK_TEMPLATE, fileByteLength, projectFromTemplate, withFile, withFiles, withProject } from './updates';

export type StatusKind = 'neutral' | 'ok' | 'error';

interface ShownPdf {
  bytes: Uint8Array;
  filename: string;
  details: Text;
  pageWarning: boolean;
  /** The project as it was compiled. */
  source: ProjectRecord;
}

export interface EditorState {
  ready: boolean;
  templates: TemplateInfo[];
  projects: ProjectRecord[];
  activeProject: ProjectRecord | null;
  activeFilePath: string | null;
  compiling: boolean;
  shownPdf: ShownPdf | null;
  statusText: Text;
  statusKind: StatusKind;
  saveError: Text;
  saving: boolean;
  compileProblem: { message: Text; details?: Text } | null;
  /** The status line speaks about the last compile, which `compileProblem` already sums up. */
  statusFromCompile: boolean;
  hasLog: boolean;
  templateModalOpen: boolean;
  cooldownActive: boolean;
  recompileLabel: string;
  notice: Text;
  liveNoticeId: number | null;
  liveText: Text;
  liveKind: StatusKind;
  liveId: number;
  zoomLabel: string;
}

export interface EditorViews {
  editor: LatexEditor | null;
  preview: PdfPreview | null;
  errors: ErrorPanel | null;
}

const AUTOSAVE_DELAY_MS = 250;
const NOTICE_DURATION_MS = 4000;

const initialState: EditorState = {
  ready: false,
  templates: [],
  projects: [],
  activeProject: null,
  activeFilePath: null,
  compiling: false,
  shownPdf: null,
  statusText: () => t('status.starting'),
  statusKind: 'neutral',
  saveError: '',
  saving: false,
  compileProblem: null,
  statusFromCompile: false,
  hasLog: false,
  templateModalOpen: false,
  cooldownActive: false,
  recompileLabel: t('bar.compile'),
  notice: '',
  liveNoticeId: null,
  liveText: () => t('status.starting'),
  liveKind: 'neutral',
  liveId: 0,
  zoomLabel: t('pdf.fit'),
};

/** Lower case without accents, for a download name: "Özgeçmişim" becomes "ozgecmisim". */
function plainLetters(name: string): string {
  return name.toLocaleLowerCase(getLanguage()).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i');
}

type Listener = () => void;

/**
 * Single source of truth for the editor UI, consumed by React through
 * useSyncExternalStore. Keeps the previous main.ts behaviour: same strings,
 * same 250 ms autosave debounce and IndexedDB format. Dirty records are
 * tracked and written independently of the active selection.
 *
 * `generation` separates store lifetimes (StrictMode remount, unmount):
 * async continuations from an older generation must not write state. `init`
 * is serialized so a remount's init cannot race the previous one's seeding
 * on an empty database.
 */
export class EditorStore {
  private _state: EditorState = initialState;
  private listeners = new Set<Listener>();
  private saveTimers = new Map<string, number>();
  private dirty = new Map<string, ProjectRecord>();
  private writes = new Map<string, Promise<void>>();
  private saveErrors = new Map<string, Text>();
  private deletions = new Map<string, Promise<boolean>>();
  private initChain: Promise<void> = Promise.resolve();
  private pointerWrite: Promise<void> = Promise.resolve();
  private openRequest = 0;
  private documentSelection = 0;
  private mounted = false;
  /** Projects another tab has written since this tab last read them. */
  private stale = new StaleProjects(seenRevision);
  private unlisten: (() => void) | null = null;
  private noticeTimer: number | null = null;
  /** The live notice of an engine switch that is still showing; the autosave's
      "Saved locally" confirmation must not replace it. */
  private engineNoticeId: number | null = null;
  private announceSave = new Set<string>();

  readonly views: EditorViews = { editor: null, preview: null, errors: null };
  readonly compile = new CompileController(this);
  generation = 0;
  selectionVersion = 0;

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

  private stopNoticeTimer(): void {
    if (this.noticeTimer !== null) {
      window.clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
  }

  dismissNotice(): void {
    this.stopNoticeTimer();
    this.set({ notice: '', liveNoticeId: null });
  }

  status(text: Text, kind: StatusKind = 'neutral', fromCompile = false): void {
    this.set({
      statusText: text,
      statusKind: kind,
      statusFromCompile: fromCompile,
      liveText: text,
      liveKind: kind,
      liveId: this.state.liveId + 1,
      liveNoticeId: null,
    });
  }

  /** Shows a short visible confirmation that clears itself after ~4 s; errors stay. */
  confirm(text: Text, kind: StatusKind = 'ok', error: Text = ''): void {
    this.stopNoticeTimer();
    const liveId = this.state.liveId + 1;
    this.set({
      ...(error && { statusText: error, statusKind: 'error', statusFromCompile: false }),
      notice: text,
      liveNoticeId: liveId,
      liveText: error,
      liveKind: error ? 'error' : kind,
      liveId,
    });
    this.noticeTimer = window.setTimeout(() => {
      this.noticeTimer = null;
      this.set({ notice: '', liveNoticeId: null });
    }, NOTICE_DURATION_MS);
  }

  private confirmWithEngine(text: () => string, switched: LatexEngine | null, error: Text = ''): void {
    this.confirm(switched ? () => `${text()}. ${t('project.engine', { engine: switched })}` : text, 'ok', error);
    if (switched) this.engineNoticeId = this.state.liveNoticeId;
  }

  setZoomLabel(zoomLabel: string): void {
    if (this.state.zoomLabel !== zoomLabel) {
      this.set({ zoomLabel });
    }
  }

  setLanguage(language: Language): void {
    setLanguage(language);
    savePreference('latex-cv-editor:language', language);
    document.documentElement.lang = language;
    this.views.editor?.refreshLanguage();
    this.views.preview?.refreshLanguage();
    this.views.errors?.refreshLanguage();
    this.compile.syncCooldownState();
    // A new snapshot, so that every component renders its texts again.
    this.set({});
  }

  // --- lifecycle -------------------------------------------------------------

  init(): Promise<void> {
    this.mounted = true;
    this.unlisten ??= onOtherTabWrite((id, updatedAt) => {
      this.stale.noteOtherTabWrite(id, updatedAt);
    });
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

      await Promise.all([this.pointerWrite, ...this.writes.values(), ...this.deletions.values()]);
      if (generation !== this.generation) return;
      let projects = await listProjects();
      if (generation !== this.generation) return;
      for (const project of projects) {
        if (this.dirty.has(project.id)) continue;
        adoptProject(project);
        // The record just read covers every write that marked it stale; one
        // whose write landed after the read keeps the project marked.
        this.stale.adopt(project.id, project.updatedAt);
      }
      for (const dirty of this.dirty.values()) {
        projects = this.includeProject(projects, dirty);
      }
      this.publishSaveError();
      if (projects.length === 0) {
        const seedTpl = this.state.templates[0] ?? FALLBACK_TEMPLATE;
        const seeded = projectFromTemplate(seedTpl);
        this.dirty.set(seeded.id, seeded);
        await this.flushProject(seeded.id);
        if (generation !== this.generation) return;
        projects = [seeded];
      }
      const lastActiveId = await getActiveProjectId();
      if (generation !== this.generation) return;
      this.set({ projects, ready: true });
      const initial = projects.find((p) => p.id === lastActiveId) ?? projects[0];
      await this.openProject(initial.id, true);
    } catch (err) {
      if (generation !== this.generation) return;
      this.status(() => t('status.startFailed', { reason: reasonOf(err) }), 'error');
    }
  }

  dispose(): void {
    this.mounted = false;
    this.generation++;
    this.stopNoticeTimer();
    this.announceSave.clear();
    this.compile.dispose();
    void this.flushPendingSave(true);
    this.unlisten?.();
    this.unlisten = null;
    this.set(initialState);
  }

  // --- saving ----------------------------------------------------------------

  private includeProject(projects: ProjectRecord[], project: ProjectRecord): ProjectRecord[] {
    return projects.some((p) => p.id === project.id)
      ? withProject(projects, project)
      : [project, ...projects];
  }

  /**
   * Applies `project` and answers the engine the code now needs when that need
   * changed against the state (pasting, typing, an upload that replaces the
   * main file, another main file chosen); null otherwise. The caller
   * confirms, so an operation confirmation and the switch become one notice.
   */
  private updateProject(project: ProjectRecord, patch: Partial<EditorState> = {}, select?: ProjectFile): LatexEngine | null {
    // The engine follows the code: only a changed main file can change the need.
    const followed = withFollowedEngine(this.state.projects.find((p) => p.id === project.id), project);
    const switched = followed === project ? null : followed.engine;
    if (switched) project = followed;
    this.dirty.set(project.id, project);
    if (select) this.loadDocument(select);
    this.set({
      projects: this.includeProject(this.state.projects, project),
      activeProject: this.state.activeProject?.id === project.id ? project : this.state.activeProject,
      saving: true,
      ...patch,
      ...(select && { activeFilePath: select.path }),
    });
    if (select?.kind === 'text') this.focusEditor();
    return switched;
  }

  private cancelSaveTimer(id: string): void {
    window.clearTimeout(this.saveTimers.get(id));
    this.saveTimers.delete(id);
  }

  private scheduleSave(id: string): void {
    this.cancelSaveTimer(id);
    if (!this.deletions.has(id)) {
      this.saveTimers.set(id, window.setTimeout(() => void this.flushProject(id), AUTOSAVE_DELAY_MS));
    }
  }

  hasUnsavedChanges(): boolean {
    return this.dirty.size > 0;
  }

  async flushPendingSave(quiet = false): Promise<boolean> {
    if (quiet) {
      for (const id of this.dirty.keys()) this.announceSave.delete(id);
    }
    await Promise.all(Array.from(this.dirty.keys(), (id) => this.flushProject(id, quiet)));
    return !this.hasUnsavedChanges();
  }

  private flushProject(id: string, quiet = false): Promise<void> {
    if (quiet) this.announceSave.delete(id);
    this.cancelSaveTimer(id);
    const writing = this.writes.get(id);
    if (writing) return writing;
    if (!this.dirty.has(id) || this.deletions.has(id)) return Promise.resolve();

    const work = this.writeDirtyProject(id);
    this.writes.set(id, work);
    return work;
  }

  private async writeDirtyProject(id: string): Promise<void> {
    let project: ProjectRecord | undefined;
    try {
      while (!this.deletions.has(id) && (project = this.dirty.get(id))) {
        this.cancelSaveTimer(id);
        try {
          if (!await saveProject(project)) {
            // A pagehide while this save was in flight may have forked the
            // project away already; there is nothing left to fork here.
            if (!this.dirty.has(id)) return;
            await this.flushProject(this.keepAsCopy(id), true);
            return;
          }
          // The save covers a marker at or below its own revision; one for a
          // write that landed after it, or for a deletion, stays marked.
          this.stale.adopt(id, project.updatedAt);
          if (this.dirty.get(id) === project) this.dirty.delete(id);
          const hadSaveError = this.saveErrors.delete(id);
          const shouldConfirm = !this.dirty.has(id) && this.announceSave.delete(id);
          const confirmSaved = this.mounted && shouldConfirm && (hadSaveError || this.state.activeProject?.id === id);
          this.publishSaveError();
          // An engine switch that is still showing keeps its notice.
          const engineNoticeShowing = this.state.liveNoticeId !== null && this.state.liveNoticeId === this.engineNoticeId;
          if (confirmSaved && !engineNoticeShowing) this.confirm(() => t('save.done'));
        } catch (err) {
          const { name } = project;
          this.saveErrors.set(id, () => t('save.failed', { name, reason: reasonOf(err) }));
          this.announceSave.add(id);
          this.publishSaveError();
          // A later edit gets its own attempt; a failed revision waits for a retry.
          if (this.dirty.get(id) === project) return;
        }
      }
    } finally {
      // In the same step as the last dirty check, so an edit that lands now starts its own write.
      this.writes.delete(id);
    }
  }

  /**
   * Another tab changed this project, so this tab's version moves to a new one
   * and neither overwrites the other. Returns the new id.
   */
  private keepAsCopy(id: string): string {
    const mine = this.dirty.get(id)!;
    const copy = { ...mine, id: createProjectId(), name: t('save.otherTabName', { name: mine.name }) };
    this.cancelSaveTimer(id);
    this.dirty.delete(id);
    this.stale.remove(id);
    this.saveErrors.delete(id);
    this.announceSave.delete(id);
    this.dirty.set(copy.id, copy);
    const active = this.state.activeProject?.id === id;
    const projects = this.includeProject(this.state.projects.filter((p) => p.id !== id), copy);
    this.set({ projects, ...(active && { activeProject: copy }) });
    if (active) {
      this.status(() => t('save.otherTab', { name: mine.name, copy: copy.name }), 'error');
      this.pointerWrite = this.pointerWrite.then(() => setActiveProjectId(copy.id)).catch(() => {});
    }
    // Bring the other tab's version back into the list.
    void listProjects().then((stored) => {
      const theirs = stored.find((p) => p.id === id);
      if (!theirs || !this.mounted || this.dirty.has(id)) return;
      adoptProject(theirs);
      // The record just read covers a write whose broadcast arrived while
      // it was being read; one that landed after keeps it marked.
      this.stale.adopt(id, theirs.updatedAt);
      this.set({ projects: this.includeProject(this.state.projects, theirs) });
    }).catch(() => {});
    return copy.id;
  }

  private publishSaveError(): void {
    const saveError = this.saveErrors.values().next().value ?? '';
    const saving = this.hasUnsavedChanges();
    if (!this.mounted) return;
    if (saveError !== this.state.saveError || saving !== this.state.saving) {
      this.set({ saveError, saving });
    }
  }

  pageHidden = (): void => {
    if (document.visibilityState === 'hidden') this.pageHide();
  };

  pageHide = (): void => {
    for (const id of [...this.dirty.keys()]) {
      if (this.deletions.has(id)) continue;
      const target = this.stale.has(id) ? this.keepAsCopy(id) : id;
      saveProjectNow(this.dirty.get(target)!);
    }
    void this.flushPendingSave();
  };

  warnBeforeUnload = (event: BeforeUnloadEvent): void => {
    if (this.hasUnsavedChanges()) {
      this.pageHide();
      event.preventDefault();
      event.returnValue = true;
    }
  };

  // --- projects ----------------------------------------------------------------

  async openProject(projectId: string, autoCompile = false): Promise<void> {
    const generation = this.generation;
    if (!this.canOpen(projectId)) return;
    const request = ++this.openRequest;
    const isCurrent = () => generation === this.generation && request === this.openRequest
      && this.canOpen(projectId);
    const outgoing = this.state.activeProject;
    if (outgoing && outgoing.id !== projectId) await this.flushProject(outgoing.id, true);
    if (!isCurrent()) return;

    // Keep the outgoing document editable until this request can commit.
    const write = this.pointerWrite.then(async () => {
      if (isCurrent()) await setActiveProjectId(projectId);
    });
    this.pointerWrite = write.catch(() => {});
    let pointerError: Text = '';
    try {
      await write;
    } catch (err) {
      pointerError = () => t('project.selectFailed', { reason: reasonOf(err) });
    }
    if (!isCurrent()) return;
    const active = this.state.projects.find((p) => p.id === projectId)!;

    const initial = active.files.find((f) => f.path === active.mainFile) ?? active.files[0];
    this.selectionVersion++;
    this.stopNoticeTimer();
    this.loadDocument(initial);
    this.set({
      activeProject: active,
      activeFilePath: initial?.path ?? null,
      shownPdf: null,
      compileProblem: null,
      hasLog: false,
      notice: '',
      liveNoticeId: null,
    });
    this.views.errors?.clear();
    this.views.preview?.clear();
    if (initial?.kind === 'text') this.focusEditor();
    if (pointerError) {
      this.status(pointerError, 'error');
      return;
    }
    this.status(() => t('project.loaded', { name: active.name }));

    if (autoCompile) {
      // Let the "Loaded project" status commit before the auto-compile
      // overwrites it with "Compiling ...". The previous imperative app wrote
      // both values to the DOM in the same task; React would batch them into
      // one render and drop the intermediate status.
      await new Promise((resolve) => window.setTimeout(resolve, 0));
      if (!isCurrent()) return;
      void this.compile.trigger();
    }
  }

  private canOpen(id: string): boolean {
    return !this.deletions.has(id) && this.state.projects.some((p) => p.id === id);
  }

  private async addProject(project: ProjectRecord, patch?: Partial<EditorState>): Promise<void> {
    const generation = this.generation;
    const request = this.openRequest;
    this.updateProject(project, patch);
    await this.flushProject(project.id);
    if (generation !== this.generation || request !== this.openRequest) return;
    await this.openProject(project.id, true);
  }

  createProjectFromTemplate(tpl: TemplateInfo, customName?: string): Promise<void> {
    return this.addProject(projectFromTemplate(tpl, customName), { templateModalOpen: false });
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
    this.updateProject(updated);
    this.status(() => t('project.renamed', { name: next }), 'ok');
    await this.flushProject(proj.id, true);
    return true;
  }

  async duplicateProject(): Promise<void> {
    const proj = this.state.activeProject;
    if (!proj) return;
    const copy: ProjectRecord = {
      id: createProjectId(),
      name: t('project.copyName', { name: proj.name }),
      engine: proj.engine,
      mainFile: proj.mainFile,
      updatedAt: Date.now(),
      files: cloneProjectFiles(proj.files),
    };
    await this.addProject(copy);
  }

  async deleteActiveProject(): Promise<void> {
    const proj = this.state.activeProject;
    if (!proj || this.deletions.has(proj.id) || this.state.projects.length - this.deletions.size <= 1) return;
    const generation = this.generation;
    const id = proj.id;
    this.cancelSaveTimer(id);
    const deletion = this.removeProjectRecord(id);
    this.deletions.set(id, deletion);
    const deleted = await deletion;
    this.deletions.delete(id);
    if (generation !== this.generation) return;
    if (!deleted) {
      this.status(() => t('project.deleteFailed', { name: proj.name }), 'error');
      if (this.dirty.has(id)) this.scheduleSave(id);
      return;
    }
    const projects = this.state.projects.filter((p) => p.id !== id);
    if (this.state.activeProject?.id !== id) {
      this.set({ projects });
      return;
    }
    this.selectionVersion++;
    this.stopNoticeTimer();
    this.loadDocument();
    this.views.errors?.clear();
    this.views.preview?.clear();
    this.set({
      projects,
      activeProject: null,
      activeFilePath: null,
      shownPdf: null,
      compileProblem: null,
      hasLog: false,
      notice: '',
      liveNoticeId: null,
    });
    const next = projects[0];
    if (next) {
      await this.openProject(next.id, true);
    }
  }

  private async removeProjectRecord(id: string): Promise<boolean> {
    await this.writes.get(id);
    try {
      await deleteProject(id);
    } catch {
      return false;
    }
    this.dirty.delete(id);
    this.saveErrors.delete(id);
    this.announceSave.delete(id);
    this.publishSaveError();
    return true;
  }

  async setEngine(engine: string): Promise<void> {
    const proj = this.state.activeProject;
    if (!proj) return;
    const next: LatexEngine = engine === 'xelatex' ? 'xelatex' : 'pdflatex';
    if (proj.engine === next) return;
    const updated = { ...proj, engine: next, updatedAt: Date.now() };
    this.updateProject(updated);
    this.confirm(() => t('project.engine', { engine: next }), 'neutral');
    await this.flushProject(proj.id, true);
  }

  async importProjectFile(file: File): Promise<void> {
    const generation = this.generation;
    const lower = file.name.toLowerCase();
    let buf: Uint8Array;
    try {
      buf = new Uint8Array(await file.arrayBuffer());
    } catch (err) {
      if (generation === this.generation) throw err;
      return;
    }
    if (generation !== this.generation) return;
    const baseTitle = file.name.replace(/\.(zip|tex)$/i, '') || t('project.importedName');

    if (lower.endsWith('.zip')) {
      const imported = importProjectZip(buf);
      const proj: ProjectRecord = {
        id: createProjectId(),
        name: baseTitle,
        engine: detectEngine(imported.files.find((f) => f.path === imported.mainFile)?.text ?? ''),
        mainFile: imported.mainFile,
        updatedAt: Date.now(),
        files: imported.files,
      };
      await this.addProject(proj);
      if (generation === this.generation && this.state.activeProject?.id === proj.id) {
        this.status(() => t('project.imported', { name: proj.name, count: proj.files.length }), 'ok');
      }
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
        engine: detectEngine(text),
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
      await this.addProject(proj);
      if (generation === this.generation && this.state.activeProject?.id === proj.id) {
        this.status(() => t('project.importedTex', { name: mainFile }), 'ok');
      }
      return;
    }

    throw new Error(t('project.importType'));
  }

  exportZip(): void {
    const current = this.state.activeProject;
    if (!current) return;
    void this.flushPendingSave(true);
    try {
      const zipBytes = exportProjectZip(current);
      const copy = new Uint8Array(zipBytes);
      const blob = new Blob([copy.buffer], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeName =
        plainLetters(current.name).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'cv-project';
      a.download = `${safeName}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.confirm(() => t('project.exported', { name: safeName }), 'ok');
    } catch (err) {
      this.status(() => t('project.exportFailed', { reason: reasonOf(err) }), 'error');
    }
  }

  // --- files -------------------------------------------------------------------

  selectFile(path: string): void {
    const proj = this.state.activeProject;
    if (!proj) return;
    const file = proj.files.find((f) => f.path === path);
    if (!file) return;

    if (file.path !== this.state.activeFilePath) {
      this.loadDocument(file);
      this.set({ activeFilePath: file.path });
    }

    if (file.kind === 'text') this.focusEditor();
  }

  private loadDocument(file?: ProjectFile): void {
    this.documentSelection++;
    this.views.editor?.setContent(file?.text ?? '');
  }

  private focusEditor(line?: number): void {
    const generation = this.generation;
    const selection = this.documentSelection;
    window.requestAnimationFrame(() => {
      if (generation !== this.generation || selection !== this.documentSelection) return;
      if (line === undefined) this.views.editor?.focus();
      else this.views.editor?.jumpToLine(line);
    });
  }

  jumpToLine(line: number, file = this.state.activeProject?.mainFile): void {
    if (!file) return;
    if (this.state.activeFilePath !== file) {
      this.selectFile(file);
      // The file may be gone since the compile.
      if (this.state.activeFilePath === file) this.focusEditor(line);
    } else {
      this.views.editor?.jumpToLine(line);
    }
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
    const switched = this.updateProject(updated);
    if (switched) {
      this.confirm(() => t('project.engine', { engine: switched }), 'neutral');
      this.engineNoticeId = this.state.liveNoticeId;
    }
    this.announceSave.add(updated.id);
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
      this.status(() => t('files.newType'), 'error');
      return;
    }
    if (proj.files.some((f) => f.path === raw)) {
      this.status(() => t('files.exists', { name: raw }), 'error');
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
    this.updateProject(updated, {}, entry);
    this.confirm(() => t('files.created', { name: raw }), 'ok');
    await this.flushProject(proj.id, true);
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
      this.status(() => t('files.exists', { name: next }), 'error');
      return;
    }
    if (oldPath === proj.mainFile && !next.toLowerCase().endsWith('.tex')) {
      this.status(() => t('files.mainType'), 'error');
      return;
    }

    const updated = withFile(proj, oldPath, { path: next });
    if (proj.mainFile === oldPath) {
      updated.mainFile = next;
      updated.updatedAt = Date.now();
    }
    this.updateProject(updated, {}, updated.files.find((f) => f.path === next));
    this.confirm(() => t('files.renamed', { from: oldPath, to: next }), 'ok');
    await this.flushProject(proj.id, true);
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
    if (proj.mainFile === path) return;
    const updated = { ...proj, mainFile: path, updatedAt: Date.now() };
    const switched = this.updateProject(updated);
    this.confirmWithEngine(() => t('files.mainSet', { name: path }), switched);
    await this.flushProject(proj.id, true);
  }

  async deleteActiveFile(): Promise<void> {
    const proj = this.state.activeProject;
    const path = this.state.activeFilePath;
    if (!proj || !path) return;

    const remaining = proj.files.filter((f) => f.path !== path);
    let mainFile = proj.mainFile;
    if (proj.mainFile === path || path.toLowerCase().endsWith('.tex')) {
      const fallbackTex = remaining.find((f) => f.path.toLowerCase().endsWith('.tex'));
      if (!fallbackTex) {
        this.status(() => t('files.lastTex'), 'error');
        return;
      }
      if (proj.mainFile === path) mainFile = fallbackTex.path;
    }
    const switched = this.updateProject(
      { ...withFiles(proj, remaining), mainFile },
      {},
      remaining.find((f) => f.path === mainFile),
    );
    this.confirmWithEngine(() => t('files.deleted', { name: path }), switched);
    await this.flushProject(proj.id, true);
  }

  async addUploadedFiles(fileList: FileList | File[]): Promise<void> {
    const proj = this.state.activeProject;
    if (!proj || this.deletions.has(proj.id)) return;
    const generation = this.generation;
    const selection = this.selectionVersion;
    const stillSelected = () => this.selectionVersion === selection;
    let uploadError: Text = '';
    const entries = new Map<string, ProjectFile>();
    const paths = new Set(proj.files.map((file) => file.path));

    for (const file of Array.from(fileList)) {
      const rawName = file.name.replace(/\\/g, '/').split('/').pop() ?? file.name;
      const relErr = validateRelativePath(rawName);
      if (relErr) {
        uploadError = () => t('files.skipped', { name: file.name, reason: relErr });
        continue;
      }
      if (file.size > MAX_ASSET_BYTES) {
        uploadError = () => t('files.skippedSize', { name: rawName });
        continue;
      }
      if (!paths.has(rawName) && paths.size >= MAX_FILES) {
        uploadError = () => t('files.tooMany', { name: rawName, max: MAX_FILES });
        break;
      }

      let buf: Uint8Array;
      try {
        buf = new Uint8Array(await file.arrayBuffer());
      } catch {
        if (generation !== this.generation) return;
        uploadError = () => t('files.unreadable', { name: rawName });
        continue;
      }
      if (generation !== this.generation || !this.canOpen(proj.id)) return;
      const now = Date.now();
      paths.add(rawName);
      entries.delete(rawName);
      entries.set(rawName, isTextFile(rawName)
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
          });
    }

    const current = this.state.projects.find((p) => p.id === proj.id);
    if (!current) return;
    const files = [...current.files];
    let added = 0;
    let lastAdded: ProjectFile | undefined;
    for (const entry of entries.values()) {
      const original = proj.files.find((f) => f.path === entry.path);
      if (current.files.find((f) => f.path === entry.path) !== original) {
        uploadError = () => t('files.skippedChanged', { name: entry.path });
        continue;
      }
      const existingIdx = files.findIndex((f) => f.path === entry.path);
      if (existingIdx === -1 && files.length >= MAX_FILES) {
        uploadError = () => t('files.tooMany', { name: entry.path, max: MAX_FILES });
        break;
      }
      if (existingIdx >= 0) {
        files[existingIdx] = entry;
      } else {
        files.push(entry);
      }
      added++;
      lastAdded = entry;
    }

    if (lastAdded) {
      const updated = withFiles(current, files);
      if (stillSelected()) {
        const switched = this.updateProject(updated, {}, lastAdded);
        this.confirmWithEngine(
          () => added === 1 ? t('files.addedOne') : t('files.addedMany', { count: added }),
          switched,
          uploadError,
        );
      } else {
        if (this.state.activeProject?.id === current.id) {
          const path = this.state.activeFilePath;
          const replacement = files.find((f) => f.path === path);
          if (replacement !== current.files.find((f) => f.path === path)) this.loadDocument(replacement);
        }
        // The upload lands in a project that is no longer open: its engine
        // follows its code, but no engine notice shows in the other project.
        this.updateProject(updated);
      }
      await this.flushProject(proj.id, true);
    } else if (uploadError && stillSelected()) {
      this.status(uploadError, 'error');
    }
  }
}
