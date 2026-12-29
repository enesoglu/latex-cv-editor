import { decimal, t } from './i18n.ts';

export const MAX_REQUEST_BYTES = 10 * 1024 * 1024;
export const MAX_ASSET_BYTES = 5 * 1024 * 1024;
export const MAX_FILES = 50;
export const MAX_PATH_DEPTH = 4;
/** Conservative multipart framing overhead for /api/compile requests. */
export const MULTIPART_BASE_OVERHEAD_BYTES = 256;
export const MULTIPART_PER_FILE_OVERHEAD_BYTES = 256;

export function estimateCompileRequestBytes(
  files: ReadonlyArray<{ path: string; size: number }>,
  engine = 'pdflatex',
  mainFile = 'main.tex',
): number {
  if (files.length === 0) return 0;
  const enc = new TextEncoder();
  const manifestBytes = enc.encode(
    JSON.stringify({ engine, mainFile, paths: files.map((f) => f.path) }),
  ).byteLength;
  let total = MULTIPART_BASE_OVERHEAD_BYTES + manifestBytes;
  for (const f of files) {
    total += f.size + MULTIPART_PER_FILE_OVERHEAD_BYTES + enc.encode(f.path).byteLength;
  }
  return total;
}

const TEXT_EXTENSIONS = new Set(['.tex', '.cls', '.sty', '.bib']);
const BINARY_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.pdf']);

export function getExtension(path: string): string {
  const idx = path.lastIndexOf('.');
  const slash = path.lastIndexOf('/');
  if (idx <= slash || idx === -1) return '';
  return path.slice(idx).toLowerCase();
}

export function isTextFile(path: string): boolean {
  return TEXT_EXTENSIONS.has(getExtension(path));
}

export function isBinaryAsset(path: string): boolean {
  return BINARY_EXTENSIONS.has(getExtension(path));
}

export function validateRelativePath(rel: string): string | null {
  if (!rel) return t('path.empty');
  if (rel.includes('\0')) return t('path.null');
  if (rel.includes('\\')) return t('path.backslash');
  if (rel.includes(':')) return t('path.colon');
  if (rel.startsWith('/') || rel.endsWith('/')) {
    return t('path.absolute');
  }
  if (rel.includes('//')) return t('path.emptySegment');

  const segments = rel.split('/');
  if (segments.length > MAX_PATH_DEPTH) {
    return t('path.depth', { depth: segments.length, max: MAX_PATH_DEPTH });
  }
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.includes('..')) {
      return t('path.unsafe', { name: seg });
    }
    if (seg.startsWith('.')) {
      return t('path.hidden', { name: seg });
    }
  }

  const ext = getExtension(rel);
  if (!ext || (!TEXT_EXTENSIONS.has(ext) && !BINARY_EXTENSIONS.has(ext))) {
    return t('path.type', { extension: ext || t('path.noType') });
  }
  return null;
}

export function validateMainTexPath(path: string): string | null {
  const err = validateRelativePath(path);
  if (err) return err;
  if (getExtension(path) !== '.tex') {
    return t('path.mainType');
  }
  return null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${decimal(bytes / 1024, 1)} KB`;
  return `${decimal(bytes / (1024 * 1024), 2)} MB`;
}

export interface ProjectLimitsDisplay {
  countText: string;
  sizeText: string;
  overFiles: boolean;
  overSize: boolean;
  overLimit: boolean;
  reason: string;
}

export function formatLimitSize(bytes: number): string {
  if (bytes < 1024 * 1024) return formatBytes(bytes);
  const mb = bytes / (1024 * 1024);
  if (bytes > MAX_REQUEST_BYTES && mb.toFixed(1) === '10.0') {
    return decimal(Math.ceil(mb * 10) / 10, 1);
  }
  return decimal(mb, 1);
}

export function formatProjectLimits(
  fileCount: number,
  totalBytes: number,
  requestBytes?: number,
): ProjectLimitsDisplay {
  const effectiveBytes = requestBytes ?? (
    fileCount > 0
      ? totalBytes + MULTIPART_BASE_OVERHEAD_BYTES + fileCount * MULTIPART_PER_FILE_OVERHEAD_BYTES
      : totalBytes
  );
  const overFiles = fileCount > MAX_FILES;
  const overSize = effectiveBytes > MAX_REQUEST_BYTES;
  const overLimit = overFiles || overSize;
  const overheadOnly = overSize && totalBytes <= MAX_REQUEST_BYTES;
  const reason = overFiles && overSize
    ? t('files.overBoth')
    : overFiles
      ? t('files.overCount')
      : overheadOnly
        ? t('files.overRequest')
        : overSize
          ? t('files.overSize')
          : '';
  return {
    countText: t('files.count', { count: fileCount, max: MAX_FILES }),
    sizeText: t('files.size', { size: formatLimitSize(totalBytes) }),
    overFiles,
    overSize,
    overLimit,
    reason,
  };
}
