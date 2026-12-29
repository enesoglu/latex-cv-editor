import type { LatexEngine, ProjectRecord } from './storage';
import { parseRetryAfterSec } from './compileCooldown';
import { rewriteBidi } from './latex';

export interface TemplateFile {
  path: string;
  content: string;
}

export interface TemplateInfo {
  id: string;
  name: string;
  description: string;
  defaultEngine: LatexEngine;
  mainFile: string;
  files: TemplateFile[];
}

export interface CompileError {
  /** The project file that `line` counts in. */
  file?: string;
  line: number;
  message: string;
}

export interface CompileResult {
  ok: boolean;
  jobId: string;
  engine: LatexEngine;
  durationMs: number;
  pages: number;
  passes: number;
  peakRssKb: number;
  exitReason: string;
  errors: CompileError[];
  logTail: string;
  fullLog?: string;
  pdfBase64?: string;
  pdfBytes?: number;
}

export class ApiError extends Error {
  status: number;
  retryAfterSec?: number;

  constructor(message: string, status: number, retryAfterSec?: number) {
    super(message);
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

export async function fetchTemplates(): Promise<TemplateInfo[]> {
  const res = await fetch('/api/templates');
  if (!res.ok) {
    throw new Error(`Failed to fetch templates (HTTP ${res.status})`);
  }
  return (await res.json()) as TemplateInfo[];
}

export async function compileProject(project: ProjectRecord): Promise<CompileResult> {
  const form = new FormData();
  const paths = project.files.map((f) => f.path);

  form.append(
    'manifest',
    JSON.stringify({
      engine: project.engine,
      mainFile: project.mainFile,
      paths,
    }),
  );

  for (const f of project.files) {
    let blob: Blob;
    if (f.kind === 'text') {
      // Only the copy sent to the API may carry the bidi rewrite; the stored
      // project, the editor and the exported zip keep the user's text.
      const text = f.path === project.mainFile ? rewriteBidi(f.text ?? '', project.engine) : f.text ?? '';
      blob = new Blob([text], { type: 'text/plain; charset=utf-8' });
    } else {
      const copy = f.bytes ? new Uint8Array(f.bytes) : new Uint8Array(0);
      blob = new Blob([copy.buffer], { type: 'application/octet-stream' });
    }
    form.append('files', blob, f.path);
  }

  const res = await fetch('/api/compile', {
    method: 'POST',
    body: form,
  });

  if (!res.ok) {
    const retrySec = parseRetryAfterSec(res.headers.get('Retry-After'));
    let msg = `HTTP ${res.status} ${res.statusText}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // ignore non-JSON error body
    }
    throw new ApiError(msg, res.status, retrySec);
  }

  return (await res.json()) as CompileResult;
}

export function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}
