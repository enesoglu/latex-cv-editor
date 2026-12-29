import type { TemplateInfo } from '../api';
import {
  createProjectId,
  type ProjectFile,
  type ProjectRecord,
} from '../storage';

/**
 * Offline template used when /api/templates is unreachable. It has its own content, because
 * cvstyle.sty is not available offline, and its own id, so it never borrows the preview,
 * badge or text of the bundled "minimal-ats" template.
 */
export const FALLBACK_TEMPLATE: TemplateInfo = {
  id: 'offline-fallback',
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

export function projectFromTemplate(tpl: TemplateInfo, customName?: string): ProjectRecord {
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

export function withProject(
  projects: ProjectRecord[],
  updated: ProjectRecord,
): ProjectRecord[] {
  return projects.map((p) => (p.id === updated.id ? updated : p));
}

export function patchProject(
  project: ProjectRecord,
  patch: Partial<ProjectRecord>,
): ProjectRecord {
  return { ...project, ...patch, updatedAt: Date.now() };
}

/** Whether `project` changed since `source`, the state of it that a PDF was compiled from. */
export function isOutdated(source: ProjectRecord, project: ProjectRecord): boolean {
  return source.files !== project.files
    || source.engine !== project.engine
    || source.mainFile !== project.mainFile;
}

export function withFile(
  project: ProjectRecord,
  path: string,
  patch: Partial<ProjectFile>,
): ProjectRecord {
  return {
    ...project,
    updatedAt: Date.now(),
    files: project.files.map((f) => (f.path === path ? { ...f, ...patch, updatedAt: Date.now() } : f)),
  };
}

export function withFiles(
  project: ProjectRecord,
  files: ProjectFile[],
): ProjectRecord {
  return { ...project, files, updatedAt: Date.now() };
}

export function fileByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}
