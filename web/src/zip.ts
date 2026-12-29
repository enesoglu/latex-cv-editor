import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { t } from './i18n';
import type { ProjectFile, ProjectRecord } from './storage';
import {
  isTextFile,
  MAX_ASSET_BYTES,
  MAX_FILES,
  MAX_REQUEST_BYTES,
  validateMainTexPath,
  validateRelativePath,
} from './validation';

export function exportProjectZip(project: ProjectRecord): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const file of project.files) {
    if (file.kind === 'text') {
      entries[file.path] = strToU8(file.text ?? '');
    } else if (file.bytes) {
      entries[file.path] = file.bytes;
    }
  }
  return zipSync(entries, { level: 6 });
}

export interface ImportedZipProject {
  files: ProjectFile[];
  mainFile: string;
}

export function importProjectZip(zipBytes: Uint8Array): ImportedZipProject {
  // Checked against the sizes in the archive's directory, before anything is unpacked:
  // a small archive can expand to more memory than the browser has.
  let declaredBytes = 0;
  const raw = unzip(zipBytes, {
    filter: ({ name, originalSize }) => {
      if (name.endsWith('/') || isHidden(name)) return false;
      if (originalSize > MAX_ASSET_BYTES) {
        throw new Error(t('zip.fileSize', { name }));
      }
      declaredBytes += originalSize;
      if (declaredBytes > MAX_REQUEST_BYTES) {
        throw new Error(t('zip.totalSize'));
      }
      return true;
    },
  });
  const entries = Object.entries(raw).filter(([name]) => !name.endsWith('/'));

  // Strip a single common top-level wrapper folder if present (e.g. GitHub/Overleaf zip exports).
  const normalizedNames = stripCommonRootFolder(entries.map(([n]) => n));
  const now = Date.now();
  const files: ProjectFile[] = [];
  let totalBytes = 0;

  for (let i = 0; i < entries.length; i++) {
    const [, data] = entries[i];
    const relPath = normalizedNames[i];

    // Silently skip macOS metadata folders or hidden files inside zip archives.
    if (isHidden(relPath)) {
      continue;
    }

    const pathErr = validateRelativePath(relPath);
    if (pathErr) {
      throw new Error(t('zip.entry', { name: relPath, reason: pathErr }));
    }
    if (data.byteLength > MAX_ASSET_BYTES) {
      throw new Error(t('zip.fileSize', { name: relPath }));
    }
    totalBytes += data.byteLength;
    if (totalBytes > MAX_REQUEST_BYTES) {
      throw new Error(t('zip.totalSize'));
    }
    if (files.length >= MAX_FILES) {
      throw new Error(t('zip.count', { max: MAX_FILES }));
    }

    if (isTextFile(relPath)) {
      const text = strFromU8(data);
      files.push({
        path: relPath,
        kind: 'text',
        text,
        size: data.byteLength,
        updatedAt: now,
      });
    } else {
      files.push({
        path: relPath,
        kind: 'binary',
        bytes: data,
        size: data.byteLength,
        updatedAt: now,
      });
    }
  }

  if (files.length === 0) {
    throw new Error(t('zip.empty'));
  }

  const texFiles = files.filter((f) => f.path.toLowerCase().endsWith('.tex'));
  if (texFiles.length === 0) {
    throw new Error(t('zip.noTex'));
  }

  const mainFile =
    texFiles.find((f) => f.path.toLowerCase() === 'main.tex')?.path ?? texFiles[0].path;
  const mainErr = validateMainTexPath(mainFile);
  if (mainErr) {
    throw new Error(mainErr);
  }

  return { files, mainFile };
}

/** fflate explains a damaged archive in English and gives its own errors a code. */
function unzip(...args: Parameters<typeof unzipSync>): ReturnType<typeof unzipSync> {
  try {
    return unzipSync(...args);
  } catch (error) {
    throw error instanceof Error && 'code' in error ? new Error(t('zip.damaged')) : error;
  }
}

function isHidden(path: string): boolean {
  return path.startsWith('__MACOSX/') || path.split('/').some((s) => s.startsWith('.'));
}

function stripCommonRootFolder(paths: string[]): string[] {
  const valid = paths.filter((p) => !p.startsWith('__MACOSX/'));
  if (valid.length === 0) return paths;
  const firstSlash = valid[0].indexOf('/');
  if (firstSlash <= 0) return paths;
  const prefix = valid[0].slice(0, firstSlash + 1);
  const allSharePrefix = valid.every((p) => p.startsWith(prefix) && p.length > prefix.length);
  if (!allSharePrefix) return paths;
  return paths.map((p) => (p.startsWith(prefix) ? p.slice(prefix.length) : p));
}
