import './styles.css';
import {
  ApiError,
  compileProject,
  decodeBase64ToBytes,
  fetchTemplates,
  type CompileResult,
  type TemplateInfo,
} from './api';
import { CompileCooldown } from './compileCooldown';
import { LatexEditor } from './editor';
import { ErrorPanel } from './errorPanel';
import { PdfPreview } from './pdfPreview';
import { initSplitters } from './splitters';
import {
  cloneProjectFiles,
  createProjectId,
  deleteProject,
  getActiveProjectId,
  listProjects,
  saveProject,
  setActiveProjectId,
  totalProjectBytes,
  type ProjectFile,
  type ProjectRecord,
} from './storage';
import {
  formatBytes,
  isTextFile,
  MAX_ASSET_BYTES,
  MAX_FILES,
  MAX_REQUEST_BYTES,
  validateMainTexPath,
  validateRelativePath,
} from './validation';
import { exportProjectZip, importProjectZip } from './zip';

const FALLBACK_TEMPLATE: TemplateInfo = {
  id: 'minimal-ats',
  name: 'Minimal ATS Resume',
  description: 'Clean single-page engineering resume (offline fallback).',
  defaultEngine: 'pdflatex',
  mainFile: 'main.tex',
  files: [
    {
      path: 'main.tex',
      content: `\\documentclass[11pt,a4paper]{article}
\\usepackage[margin=0.75in]{geometry}
\\begin{document}
\\section*{Alex Morgan}
Senior Software Engineer --- alex.morgan@example.com
\\end{document}
`,
    },
  ],
};

interface AppState {
  templates: TemplateInfo[];
  projects: ProjectRecord[];
  activeProject: ProjectRecord | null;
  activeFilePath: string | null;
  compiling: boolean;
  compileQueued: boolean;
  hasCompiledOnce: boolean;
  assetPreviewObjectUrl: string | null;
}

const state: AppState = {
  templates: [],
  projects: [],
  activeProject: null,
  activeFilePath: null,
  compiling: false,
  compileQueued: false,
  hasCompiledOnce: false,
  assetPreviewObjectUrl: null,
};

const app = document.getElementById('app');
if (!app) {
  throw new Error('Missing #app element');
}

app.innerHTML = `
  <div class="app-shell">
    <header class="topbar">
      <div class="topbar-left">
        <span class="brand">LaTeX CV Editor</span>
        <select class="select-input project-select" id="project-select" title="Switch project"></select>
        <button class="btn btn-xs" id="new-project-btn" type="button" title="Create a new project from a template">New / Templates</button>
        <button class="btn btn-xs" id="rename-project-btn" type="button" title="Rename active project">Rename</button>
        <button class="btn btn-xs" id="duplicate-project-btn" type="button" title="Duplicate active project">Duplicate</button>
        <button class="btn btn-xs btn-danger" id="delete-project-btn" type="button" title="Delete active project">Delete</button>
      </div>
      <div class="topbar-right">
        <label class="engine-picker" title="LaTeX compiler engine">
          <span>Engine</span>
          <select class="select-input" id="engine-select">
            <option value="pdflatex">pdfLaTeX</option>
            <option value="xelatex">XeLaTeX</option>
          </select>
        </label>
        <button class="btn" id="import-btn" type="button" title="Import a .zip or .tex file as a new project">Import</button>
        <button class="btn" id="export-zip-btn" type="button" title="Export project as .zip">Export .zip</button>
        <button class="btn btn-primary" id="recompile-btn" type="button" title="Save &amp; Compile (Ctrl+S)">Recompile</button>
      </div>
    </header>

    <main class="workspace" id="workspace">
      <aside class="pane pane-files" id="pane-files">
        <div class="pane-header">
          <span>Project Files</span>
          <span id="file-count">0 / ${MAX_FILES}</span>
        </div>
        <div class="file-actions">
          <button class="btn btn-xs" id="new-file-btn" type="button" title="Create a new .tex/.sty/.cls/.bib file">+ File</button>
          <button class="btn btn-xs" id="upload-asset-btn" type="button" title="Upload PNG, JPG, PDF, or TeX file">Upload</button>
          <button class="btn btn-xs" id="rename-file-btn" type="button" disabled title="Rename selected file">Rename</button>
          <button class="btn btn-xs" id="set-main-btn" type="button" disabled title="Set selected .tex file as compile entry point">Set Main</button>
          <button class="btn btn-xs btn-danger" id="delete-file-btn" type="button" disabled title="Delete selected file">Delete</button>
        </div>
        <div class="file-list" id="file-list"></div>
        <div class="drop-hint" id="drop-hint">Drop .tex, .png, .jpg, or .pdf files here</div>
      </aside>

      <div class="splitter" id="splitter-left" role="separator" aria-orientation="vertical"></div>

      <section class="pane pane-editor" id="pane-editor">
        <div class="pane-header">
          <span id="active-file-label">Editor</span>
          <span id="editor-hint">Saved locally in browser · Ctrl+S to compile</span>
        </div>
        <div class="editor-host" id="editor-host"></div>
        <div class="asset-viewer hidden" id="asset-viewer"></div>
        <div id="error-panel"></div>
      </section>

      <div class="splitter" id="splitter-right" role="separator" aria-orientation="vertical"></div>

      <section class="pane pane-preview" id="pane-preview"></section>
    </main>

    <footer class="statusbar">
      <div class="status-left">
        <span class="status-msg" id="status-msg">Initializing...</span>
        <span class="compile-meta" id="compile-meta"></span>
        <span class="page-warning hidden" id="page-warning">CV is more than one page</span>
      </div>
      <div class="status-right">
        <span class="project-size" id="project-size-label"></span>
        <button class="btn btn-xs" id="open-log-btn" type="button" disabled title="Inspect last compile log">Log</button>
        <a class="privacy-link" href="/privacy" target="_blank" rel="noopener">Privacy</a>
      </div>
    </footer>
  </div>

  <input id="asset-upload-input" type="file" multiple accept=".tex,.cls,.sty,.bib,.png,.jpg,.jpeg,.pdf" class="hidden" />
  <input id="project-import-input" type="file" accept=".zip,.tex" class="hidden" />

  <div class="modal-backdrop hidden" id="template-modal" role="dialog" aria-modal="true">
    <div class="modal-card modal-wide">
      <div class="modal-header-row">
        <h3 class="modal-title">New CV Project</h3>
        <button class="btn btn-xs" id="template-modal-close" type="button">Close</button>
      </div>
      <label class="modal-field">
        <span>Project name</span>
        <input class="modal-input" id="new-project-name" type="text" placeholder="Software Engineer CV" autocomplete="off" />
      </label>
      <div class="template-grid" id="template-grid"></div>
    </div>
  </div>
`;

const projectSelect = document.getElementById('project-select') as HTMLSelectElement;
const newProjectBtn = document.getElementById('new-project-btn') as HTMLButtonElement;
const renameProjectBtn = document.getElementById('rename-project-btn') as HTMLButtonElement;
const duplicateProjectBtn = document.getElementById('duplicate-project-btn') as HTMLButtonElement;
const deleteProjectBtn = document.getElementById('delete-project-btn') as HTMLButtonElement;
const engineSelect = document.getElementById('engine-select') as HTMLSelectElement;
const importBtn = document.getElementById('import-btn') as HTMLButtonElement;
const exportZipBtn = document.getElementById('export-zip-btn') as HTMLButtonElement;
const recompileBtn = document.getElementById('recompile-btn') as HTMLButtonElement;

const paneFiles = document.getElementById('pane-files')!;
const fileCountEl = document.getElementById('file-count')!;
const newFileBtn = document.getElementById('new-file-btn') as HTMLButtonElement;
const uploadAssetBtn = document.getElementById('upload-asset-btn') as HTMLButtonElement;
const renameFileBtn = document.getElementById('rename-file-btn') as HTMLButtonElement;
const setMainBtn = document.getElementById('set-main-btn') as HTMLButtonElement;
const deleteFileBtn = document.getElementById('delete-file-btn') as HTMLButtonElement;
const fileListEl = document.getElementById('file-list')!;

const activeFileLabel = document.getElementById('active-file-label')!;
const editorHost = document.getElementById('editor-host')!;
const assetViewer = document.getElementById('asset-viewer')!;
const errorPanelEl = document.getElementById('error-panel')!;
const panePreview = document.getElementById('pane-preview')!;

const statusMsg = document.getElementById('status-msg')!;
const compileMeta = document.getElementById('compile-meta')!;
const pageWarning = document.getElementById('page-warning')!;
const projectSizeLabel = document.getElementById('project-size-label')!;
const openLogBtn = document.getElementById('open-log-btn') as HTMLButtonElement;

const assetUploadInput = document.getElementById('asset-upload-input') as HTMLInputElement;
const projectImportInput = document.getElementById('project-import-input') as HTMLInputElement;
const templateModal = document.getElementById('template-modal')!;
const templateModalClose = document.getElementById('template-modal-close') as HTMLButtonElement;
const newProjectNameInput = document.getElementById('new-project-name') as HTMLInputElement;
const templateGrid = document.getElementById('template-grid')!;

const pdfPreview = new PdfPreview(panePreview);

initSplitters({
  workspace: document.getElementById('workspace')!,
  leftPane: paneFiles,
  rightPane: panePreview,
  leftHandle: document.getElementById('splitter-left')!,
  rightHandle: document.getElementById('splitter-right')!,
});

let saveTimer: number | null = null;

const compileCooldown = new CompileCooldown({
  onUpdate: () => {
    updateButtons();
  },
  onRetryReady: () => {
    void triggerCompile();
  },
});

function handleSaveShortcut(): void {
  if (!state.activeProject) return;
  compileCooldown.handleSaveShortcut(
    () => {
      const rem = compileCooldown.remainingSeconds();
      void flushPendingSave().then(() => {
        setStatus(`Saved locally (retry compile in ${rem}s)`);
      });
    },
    () => {
      void triggerCompile();
    },
  );
}

const editor = new LatexEditor({
  parent: editorHost,
  onChange: (content) => {
    const proj = state.activeProject;
    const path = state.activeFilePath;
    if (!proj || !path) return;
    const file = proj.files.find((f) => f.path === path);
    if (!file || file.kind !== 'text') return;

    file.text = content;
    file.size = new TextEncoder().encode(content).byteLength;
    file.updatedAt = Date.now();
    proj.updatedAt = Date.now();
    updateProjectSizeLabel();
    renderFileList();
    scheduleProjectSave(proj);
  },
  onSave: () => {
    handleSaveShortcut();
  },
});

const errorPanel = new ErrorPanel({
  rootEl: errorPanelEl,
  onJumpToLine: (line) => {
    if (state.activeProject && state.activeFilePath !== state.activeProject.mainFile) {
      selectFile(state.activeProject.mainFile);
    }
    editor.jumpToLine(line);
  },
});

function scheduleProjectSave(proj: ProjectRecord): void {
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
  }
  saveTimer = window.setTimeout(() => {
    saveTimer = null;
    void saveProject(proj);
  }, 250);
}

async function flushPendingSave(): Promise<void> {
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (state.activeProject) {
    await saveProject(state.activeProject);
  }
}

function setStatus(text: string, kind: 'neutral' | 'ok' | 'error' = 'neutral'): void {
  statusMsg.textContent = text;
  statusMsg.className = kind === 'neutral' ? 'status-msg' : `status-msg ${kind}`;
}

function updateProjectSizeLabel(): void {
  if (!state.activeProject) {
    projectSizeLabel.textContent = '';
    return;
  }
  const total = totalProjectBytes(state.activeProject);
  projectSizeLabel.textContent = `${formatBytes(total)} / 10 MB`;
}

function updateButtons(): void {
  const proj = state.activeProject;
  const activeFile = proj?.files.find((f) => f.path === state.activeFilePath) ?? null;

  recompileBtn.disabled = !proj || state.compiling || compileCooldown.isActive();
  recompileBtn.textContent = compileCooldown.formatRecompileLabel(state.compiling);
  exportZipBtn.disabled = !proj;
  renameProjectBtn.disabled = !proj;
  duplicateProjectBtn.disabled = !proj;
  deleteProjectBtn.disabled = !proj || state.projects.length <= 1;

  newFileBtn.disabled = !proj || proj.files.length >= MAX_FILES;
  uploadAssetBtn.disabled = !proj || proj.files.length >= MAX_FILES;
  renameFileBtn.disabled = !activeFile;
  deleteFileBtn.disabled = !proj || !activeFile || proj.files.length <= 1;
  setMainBtn.disabled =
    !proj ||
    !activeFile ||
    !activeFile.path.toLowerCase().endsWith('.tex') ||
    activeFile.path === proj.mainFile;
}

function renderProjectSelect(): void {
  projectSelect.replaceChildren();
  for (const proj of state.projects) {
    const opt = document.createElement('option');
    opt.value = proj.id;
    opt.textContent = proj.name;
    projectSelect.appendChild(opt);
  }
  if (state.activeProject) {
    projectSelect.value = state.activeProject.id;
    engineSelect.value = state.activeProject.engine;
  }
}

function renderFileList(): void {
  const proj = state.activeProject;
  if (!proj) {
    fileCountEl.textContent = `0 / ${MAX_FILES}`;
    fileListEl.replaceChildren();
    return;
  }

  fileCountEl.textContent = `${proj.files.length} / ${MAX_FILES}`;
  fileListEl.replaceChildren();

  const sorted = [...proj.files].sort((a, b) => {
    if (a.path === proj.mainFile) return -1;
    if (b.path === proj.mainFile) return 1;
    return a.path.localeCompare(b.path);
  });

  for (const file of sorted) {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isActive = file.path === state.activeFilePath;
    btn.className = isActive ? 'file-item active' : 'file-item';

    const main = document.createElement('div');
    main.className = 'file-item-main';

    const nameRow = document.createElement('div');
    nameRow.className = 'file-name-row';

    const nameEl = document.createElement('span');
    nameEl.className = 'file-name';
    nameEl.textContent = file.path;
    nameRow.appendChild(nameEl);

    if (file.path === proj.mainFile) {
      const badge = document.createElement('span');
      badge.className = 'main-badge';
      badge.textContent = 'MAIN';
      nameRow.appendChild(badge);
    }

    const metaEl = document.createElement('span');
    metaEl.className = 'file-meta';
    metaEl.textContent = `${formatBytes(file.size)} · ${file.kind === 'text' ? 'source' : 'asset'}`;

    main.appendChild(nameRow);
    main.appendChild(metaEl);
    btn.appendChild(main);

    btn.addEventListener('click', () => {
      selectFile(file.path);
    });

    fileListEl.appendChild(btn);
  }
}

function revokeAssetPreviewUrl(): void {
  if (state.assetPreviewObjectUrl) {
    URL.revokeObjectURL(state.assetPreviewObjectUrl);
    state.assetPreviewObjectUrl = null;
  }
}

function selectFile(path: string): void {
  const proj = state.activeProject;
  if (!proj) return;
  const file = proj.files.find((f) => f.path === path);
  if (!file) return;

  state.activeFilePath = file.path;
  activeFileLabel.textContent = file.path;
  revokeAssetPreviewUrl();

  if (file.kind === 'text') {
    assetViewer.classList.add('hidden');
    assetViewer.replaceChildren();
    editorHost.classList.remove('hidden');
    editor.setReadOnly(false);
    editor.setContent(file.text ?? '');
    editor.focus();
  } else {
    editorHost.classList.add('hidden');
    assetViewer.classList.remove('hidden');
    renderAssetPreview(file);
  }

  renderFileList();
  updateButtons();
}

function renderAssetPreview(file: ProjectFile): void {
  assetViewer.replaceChildren();

  const card = document.createElement('div');
  card.className = 'asset-card';

  const title = document.createElement('h4');
  title.textContent = file.path;
  card.appendChild(title);

  const info = document.createElement('p');
  info.className = 'asset-meta';
  info.textContent = `Binary asset · ${formatBytes(file.size)}`;
  card.appendChild(info);

  const ext = file.path.toLowerCase();
  if (file.bytes && (ext.endsWith('.png') || ext.endsWith('.jpg') || ext.endsWith('.jpeg'))) {
    const copy = new Uint8Array(file.bytes);
    const mime = ext.endsWith('.png') ? 'image/png' : 'image/jpeg';
    const url = URL.createObjectURL(new Blob([copy.buffer], { type: mime }));
    state.assetPreviewObjectUrl = url;

    const img = document.createElement('img');
    img.src = url;
    img.alt = file.path;
    img.className = 'asset-image-preview';
    card.appendChild(img);
  }

  const snippetLabel = document.createElement('div');
  snippetLabel.className = 'asset-snippet-label';
  snippetLabel.textContent = 'LaTeX include snippet:';
  card.appendChild(snippetLabel);

  const snippet = `\\includegraphics[width=3cm]{${file.path}}`;
  const pre = document.createElement('code');
  pre.className = 'asset-snippet';
  pre.textContent = snippet;
  card.appendChild(pre);

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'btn btn-xs btn-primary';
  copyBtn.textContent = 'Copy LaTeX snippet';
  copyBtn.addEventListener('click', () => {
    void navigator.clipboard?.writeText(snippet);
    setStatus(`Copied snippet for ${file.path}`, 'ok');
  });
  card.appendChild(copyBtn);

  assetViewer.appendChild(card);
}

async function openProject(projectId: string, autoCompile = false): Promise<void> {
  const proj = state.projects.find((p) => p.id === projectId);
  if (!proj) return;

  await flushPendingSave();
  state.activeProject = proj;
  await setActiveProjectId(proj.id);
  state.hasCompiledOnce = false;

  renderProjectSelect();
  updateProjectSizeLabel();
  compileMeta.textContent = '';
  pageWarning.classList.add('hidden');
  errorPanel.clear();
  openLogBtn.disabled = true;
  pdfPreview.clear();

  const initialFile =
    proj.files.find((f) => f.path === proj.mainFile)?.path ?? proj.files[0]?.path ?? null;
  if (initialFile) {
    selectFile(initialFile);
  }
  updateButtons();
  setStatus(`Loaded project "${proj.name}"`);

  if (autoCompile) {
    void triggerCompile();
  }
}

function projectFromTemplate(tpl: TemplateInfo, customName?: string): ProjectRecord {
  const now = Date.now();
  return {
    id: createProjectId(),
    name: customName?.trim() || tpl.name,
    engine: tpl.defaultEngine,
    mainFile: tpl.mainFile,
    updatedAt: now,
    files: tpl.files.map((f) => ({
      path: f.path,
      kind: 'text',
      text: f.content,
      size: new TextEncoder().encode(f.content).byteLength,
      updatedAt: now,
    })),
  };
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function updateCompileStatus(res: CompileResult): void {
  const now = new Date().toLocaleTimeString();
  const dur = formatDuration(res.durationMs);
  const pagesText = res.pages === 1 ? '1 page' : `${res.pages} pages`;
  const rssText = res.peakRssKb > 0 ? ` · ${Math.round(res.peakRssKb / 1024)} MB RSS` : '';

  compileMeta.textContent = `${res.engine} · ${now} (${dur}) · ${pagesText}${rssText}`;
  pageWarning.classList.toggle('hidden', res.pages <= 1);

  if (res.ok) {
    setStatus(`Compiled ${state.activeProject?.mainFile ?? 'CV'} successfully`, 'ok');
  } else {
    const errCount = res.errors.length;
    setStatus(
      `Compile failed (${res.exitReason}) — ${errCount} error${errCount === 1 ? '' : 's'}`,
      'error',
    );
  }
}

async function triggerCompile(): Promise<void> {
  if (!state.activeProject) return;

  if (compileCooldown.deferCompileIfActive()) {
    return;
  }

  if (state.compiling) {
    state.compileQueued = true;
    return;
  }

  do {
    state.compileQueued = false;
    const proj: ProjectRecord | null = state.activeProject;
    if (!proj) break;

    const total = totalProjectBytes(proj);
    if (total > MAX_REQUEST_BYTES) {
      setStatus(`Project size (${formatBytes(total)}) exceeds 10 MB limit`, 'error');
      break;
    }

    state.compiling = true;
    updateButtons();
    setStatus(`Compiling ${proj.mainFile} with ${proj.engine}...`);

    try {
      await flushPendingSave();
      const res = await compileProject(proj);
      if (state.activeProject?.id !== proj.id) {
        continue;
      }
      updateCompileStatus(res);
      errorPanel.updateFromCompile(res);
      openLogBtn.disabled = !errorPanel.hasLog();

      if (res.pdfBase64) {
        const bytes = decodeBase64ToBytes(res.pdfBase64);
        await pdfPreview.renderBytes(bytes, proj.mainFile, state.hasCompiledOnce);
        state.hasCompiledOnce = true;
      }
    } catch (err) {
      if (err instanceof ApiError) {
        const hadQueued = state.compileQueued;
        const enteredCooldown = compileCooldown.handleErrorResponse(
          err.status,
          err.retryAfterSec,
          hadQueued,
        );
        if (enteredCooldown) {
          state.compileQueued = false;
        }
        const displayRetrySec = enteredCooldown
          ? compileCooldown.remainingSeconds()
          : err.retryAfterSec;
        const retryHint =
          displayRetrySec && !/retry in \d+s/i.test(err.message)
            ? ` (retry in ${displayRetrySec}s)`
            : '';
        const msg = `${err.message}${retryHint}`;
        setStatus(msg, 'error');
        errorPanel.showServerError(msg);
        openLogBtn.disabled = false;
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        setStatus(`Compile request failed: ${msg}`, 'error');
        errorPanel.showServerError(msg);
        openLogBtn.disabled = false;
      }
    } finally {
      state.compiling = false;
      updateButtons();
    }
  } while (state.compileQueued && !compileCooldown.isActive());
}

function openTemplateModal(): void {
  newProjectNameInput.value = '';
  templateGrid.replaceChildren();

  const tpls = state.templates.length > 0 ? state.templates : [FALLBACK_TEMPLATE];
  for (const tpl of tpls) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'template-card';

    const header = document.createElement('div');
    header.className = 'template-card-header';

    const title = document.createElement('strong');
    title.textContent = tpl.name;

    const badge = document.createElement('span');
    badge.className = 'template-engine-badge';
    badge.textContent = tpl.defaultEngine;

    header.appendChild(title);
    header.appendChild(badge);

    const desc = document.createElement('p');
    desc.className = 'template-desc';
    desc.textContent = tpl.description;

    card.appendChild(header);
    card.appendChild(desc);

    card.addEventListener('click', () => {
      void createProjectFromTemplate(tpl);
    });

    templateGrid.appendChild(card);
  }

  templateModal.classList.remove('hidden');
  newProjectNameInput.focus();
}

function closeTemplateModal(): void {
  templateModal.classList.add('hidden');
}

async function createProjectFromTemplate(tpl: TemplateInfo): Promise<void> {
  const proj = projectFromTemplate(tpl, newProjectNameInput.value || tpl.name);
  await saveProject(proj);
  state.projects.unshift(proj);
  closeTemplateModal();
  await openProject(proj.id, true);
}

async function addUploadedFiles(fileList: FileList | File[]): Promise<void> {
  const proj = state.activeProject;
  if (!proj) return;

  const incoming = Array.from(fileList);
  if (incoming.length === 0) return;

  let added = 0;
  let lastAddedPath: string | null = null;

  for (const file of incoming) {
    const rawName = file.name.replace(/\\/g, '/').split('/').pop() ?? file.name;
    const relErr = validateRelativePath(rawName);
    if (relErr) {
      setStatus(`Skipped "${file.name}": ${relErr}`, 'error');
      continue;
    }
    if (file.size > MAX_ASSET_BYTES) {
      setStatus(`Skipped "${rawName}": exceeds 5 MB limit`, 'error');
      continue;
    }

    const existingIdx = proj.files.findIndex((f) => f.path === rawName);
    if (existingIdx === -1 && proj.files.length >= MAX_FILES) {
      setStatus(`Cannot add "${rawName}": max ${MAX_FILES} files per project`, 'error');
      break;
    }

    const buf = new Uint8Array(await file.arrayBuffer());
    const now = Date.now();
    let entry: ProjectFile;

    if (isTextFile(rawName)) {
      const text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
      entry = {
        path: rawName,
        kind: 'text',
        text,
        size: buf.byteLength,
        updatedAt: now,
      };
    } else {
      entry = {
        path: rawName,
        kind: 'binary',
        bytes: buf,
        size: buf.byteLength,
        updatedAt: now,
      };
    }

    if (existingIdx >= 0) {
      proj.files[existingIdx] = entry;
    } else {
      proj.files.push(entry);
    }
    added++;
    lastAddedPath = rawName;
  }

  if (added > 0) {
    proj.updatedAt = Date.now();
    await saveProject(proj);
    updateProjectSizeLabel();
    renderFileList();
    if (lastAddedPath) {
      selectFile(lastAddedPath);
    }
    setStatus(`Added ${added} file${added === 1 ? '' : 's'} to project`, 'ok');
  }
}

async function handleProjectImport(file: File): Promise<void> {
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
    state.projects.unshift(proj);
    await openProject(proj.id, true);
    setStatus(`Imported "${proj.name}" (${proj.files.length} files)`, 'ok');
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
    state.projects.unshift(proj);
    await openProject(proj.id, true);
    setStatus(`Imported "${mainFile}" as new project`, 'ok');
    return;
  }

  throw new Error('Please choose a .zip archive or a .tex file.');
}

// Event listeners
projectSelect.addEventListener('change', () => {
  void openProject(projectSelect.value, true);
});

engineSelect.addEventListener('change', () => {
  const proj = state.activeProject;
  if (!proj) return;
  proj.engine = engineSelect.value === 'xelatex' ? 'xelatex' : 'pdflatex';
  proj.updatedAt = Date.now();
  void saveProject(proj);
  setStatus(`Switched engine to ${proj.engine}`);
});

newProjectBtn.addEventListener('click', openTemplateModal);
templateModalClose.addEventListener('click', closeTemplateModal);
templateModal.addEventListener('click', (e) => {
  if (e.target === templateModal) closeTemplateModal();
});

renameProjectBtn.addEventListener('click', () => {
  const proj = state.activeProject;
  if (!proj) return;
  const next = window.prompt('Rename project:', proj.name)?.trim();
  if (!next || next === proj.name) return;
  proj.name = next;
  proj.updatedAt = Date.now();
  void saveProject(proj);
  renderProjectSelect();
  setStatus(`Renamed project to "${next}"`, 'ok');
});

duplicateProjectBtn.addEventListener('click', () => {
  const proj = state.activeProject;
  if (!proj) return;
  const copy: ProjectRecord = {
    id: createProjectId(),
    name: `${proj.name} (Copy)`,
    engine: proj.engine,
    mainFile: proj.mainFile,
    updatedAt: Date.now(),
    files: cloneProjectFiles(proj.files),
  };
  void saveProject(copy).then(() => {
    state.projects.unshift(copy);
    void openProject(copy.id, true);
  });
});

deleteProjectBtn.addEventListener('click', () => {
  const proj = state.activeProject;
  if (!proj || state.projects.length <= 1) return;
  if (!window.confirm(`Delete project "${proj.name}" from browser storage?`)) return;

  const idToDelete = proj.id;
  void deleteProject(idToDelete).then(() => {
    state.projects = state.projects.filter((p) => p.id !== idToDelete);
    const next = state.projects[0];
    if (next) {
      void openProject(next.id, true);
    }
  });
});

newFileBtn.addEventListener('click', () => {
  const proj = state.activeProject;
  if (!proj) return;
  const raw = window.prompt('Enter relative path (e.g. sections/skills.tex):', 'sections/custom.tex')?.trim();
  if (!raw) return;
  const err = validateRelativePath(raw);
  if (err) {
    setStatus(err, 'error');
    return;
  }
  if (!isTextFile(raw)) {
    setStatus('New blank files must end with .tex, .cls, .sty, or .bib.', 'error');
    return;
  }
  if (proj.files.some((f) => f.path === raw)) {
    setStatus(`File "${raw}" already exists.`, 'error');
    return;
  }

  proj.files.push({
    path: raw,
    kind: 'text',
    text: `% ${raw}\n`,
    size: raw.length + 3,
    updatedAt: Date.now(),
  });
  proj.updatedAt = Date.now();
  void saveProject(proj);
  updateProjectSizeLabel();
  selectFile(raw);
  setStatus(`Created ${raw}`, 'ok');
});

uploadAssetBtn.addEventListener('click', () => {
  assetUploadInput.value = '';
  assetUploadInput.click();
});

assetUploadInput.addEventListener('change', () => {
  if (assetUploadInput.files) {
    void addUploadedFiles(assetUploadInput.files);
  }
});

paneFiles.addEventListener('dragover', (e) => {
  e.preventDefault();
  paneFiles.classList.add('drag-over');
});

paneFiles.addEventListener('dragleave', () => {
  paneFiles.classList.remove('drag-over');
});

paneFiles.addEventListener('drop', (e) => {
  e.preventDefault();
  paneFiles.classList.remove('drag-over');
  if (e.dataTransfer?.files) {
    void addUploadedFiles(e.dataTransfer.files);
  }
});

renameFileBtn.addEventListener('click', () => {
  const proj = state.activeProject;
  const oldPath = state.activeFilePath;
  if (!proj || !oldPath) return;

  const next = window.prompt('Rename file path:', oldPath)?.trim();
  if (!next || next === oldPath) return;

  const err = validateRelativePath(next);
  if (err) {
    setStatus(err, 'error');
    return;
  }
  if (proj.files.some((f) => f.path === next)) {
    setStatus(`File "${next}" already exists.`, 'error');
    return;
  }
  if (oldPath === proj.mainFile && !next.toLowerCase().endsWith('.tex')) {
    setStatus('Main file must keep a .tex extension.', 'error');
    return;
  }

  const target = proj.files.find((f) => f.path === oldPath);
  if (!target) return;
  target.path = next;
  target.updatedAt = Date.now();
  if (proj.mainFile === oldPath) {
    proj.mainFile = next;
  }
  proj.updatedAt = Date.now();
  void saveProject(proj);
  selectFile(next);
  setStatus(`Renamed ${oldPath} to ${next}`, 'ok');
});

setMainBtn.addEventListener('click', () => {
  const proj = state.activeProject;
  const path = state.activeFilePath;
  if (!proj || !path) return;
  const err = validateMainTexPath(path);
  if (err) {
    setStatus(err, 'error');
    return;
  }
  proj.mainFile = path;
  proj.updatedAt = Date.now();
  void saveProject(proj);
  renderFileList();
  updateButtons();
  setStatus(`Set ${path} as main entry file`, 'ok');
});

deleteFileBtn.addEventListener('click', () => {
  const proj = state.activeProject;
  const path = state.activeFilePath;
  if (!proj || !path || proj.files.length <= 1) return;
  if (!window.confirm(`Delete "${path}" from project?`)) return;

  proj.files = proj.files.filter((f) => f.path !== path);
  if (proj.mainFile === path) {
    const fallbackTex = proj.files.find((f) => f.path.toLowerCase().endsWith('.tex'));
    if (!fallbackTex) {
      setStatus('Project must keep at least one .tex file.', 'error');
      return;
    }
    proj.mainFile = fallbackTex.path;
  }
  proj.updatedAt = Date.now();
  void saveProject(proj);
  updateProjectSizeLabel();
  selectFile(proj.mainFile);
  setStatus(`Deleted ${path}`, 'ok');
});

importBtn.addEventListener('click', () => {
  projectImportInput.value = '';
  projectImportInput.click();
});

projectImportInput.addEventListener('change', () => {
  const file = projectImportInput.files?.[0];
  if (!file) return;
  void handleProjectImport(file).catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    setStatus(`Import failed: ${msg}`, 'error');
  });
});

exportZipBtn.addEventListener('click', () => {
  const proj = state.activeProject;
  if (!proj) return;
  void flushPendingSave().then(() => {
    const zipBytes = exportProjectZip(proj);
    const copy = new Uint8Array(zipBytes);
    const blob = new Blob([copy.buffer], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeName = proj.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'cv-project';
    a.download = `${safeName}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`Exported ${safeName}.zip`, 'ok');
  });
});

recompileBtn.addEventListener('click', () => {
  void triggerCompile();
});

openLogBtn.addEventListener('click', () => {
  errorPanel.openLogManually();
});

window.addEventListener('keydown', (e) => {
  if (e.defaultPrevented) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    handleSaveShortcut();
  }
});

async function bootstrap(): Promise<void> {
  try {
    try {
      state.templates = await fetchTemplates();
    } catch {
      state.templates = [FALLBACK_TEMPLATE];
    }

    let projects = await listProjects();
    if (projects.length === 0) {
      const seedTpl = state.templates[0] ?? FALLBACK_TEMPLATE;
      const seeded = projectFromTemplate(seedTpl, seedTpl.name);
      await saveProject(seeded);
      projects = [seeded];
    }
    state.projects = projects;

    const lastActiveId = await getActiveProjectId();
    const initial = projects.find((p) => p.id === lastActiveId) ?? projects[0];
    await openProject(initial.id, true);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setStatus(`Initialization error: ${msg}`, 'error');
  }
}

void bootstrap();
