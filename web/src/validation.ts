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
  if (!rel) return 'File path must not be empty.';
  if (rel.includes('\0')) return 'File path contains invalid null byte.';
  if (rel.includes('\\')) return 'Use forward slashes (/) in file paths.';
  if (rel.includes(':')) return 'File path must not contain colons.';
  if (rel.startsWith('/') || rel.endsWith('/')) {
    return 'File path must be relative without leading or trailing slash.';
  }
  if (rel.includes('//')) return 'File path must not contain empty segments.';

  const segments = rel.split('/');
  if (segments.length > MAX_PATH_DEPTH) {
    return `Path depth (${segments.length}) exceeds maximum (${MAX_PATH_DEPTH}).`;
  }
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.includes('..')) {
      return `Unsafe path segment "${seg}".`;
    }
    if (seg.startsWith('.')) {
      return `Dotfiles and hidden folders are not allowed ("${seg}").`;
    }
  }

  const ext = getExtension(rel);
  if (!ext || (!TEXT_EXTENSIONS.has(ext) && !BINARY_EXTENSIONS.has(ext))) {
    return `Unsupported extension "${ext || '(none)'}". Allowed: .tex, .cls, .sty, .bib, .png, .jpg, .jpeg, .pdf.`;
  }
  return null;
}

export function validateMainTexPath(path: string): string | null {
  const err = validateRelativePath(path);
  if (err) return err;
  if (getExtension(path) !== '.tex') {
    return 'Main file must have a .tex extension.';
  }
  return null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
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
    return (Math.ceil(mb * 10) / 10).toFixed(1);
  }
  return mb.toFixed(1);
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
    ? 'Over file and size limits'
    : overFiles
      ? 'Over file limit'
      : overheadOnly
        ? 'Over size limit (includes request overhead)'
        : overSize
          ? 'Over size limit'
          : '';
  return {
    countText: `${fileCount} of ${MAX_FILES} files`,
    sizeText: `${formatLimitSize(totalBytes)} of 10 MB`,
    overFiles,
    overSize,
    overLimit,
    reason,
  };
}
