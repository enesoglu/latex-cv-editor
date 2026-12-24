/**
 * Deterministic fixtures shared by the e2e specs and their assertions:
 * template catalog, a tiny valid PDF (xref computed, no fonts so PDF.js needs
 * no extra data), a tiny PNG, and zip archives built with fflate.
 */
import { deflateSync } from 'node:zlib';
import { strToU8, zipSync } from 'fflate';

export const DB_NAME = 'latex-cv-editor-db';

export const MAIN_TEX = [
  '\\documentclass[11pt,a4paper]{article}',
  '\\usepackage[margin=0.75in]{geometry}',
  '\\begin{document}',
  '\\section*{Alex Morgan}',
  'Senior Software Engineer --- alex.morgan@example.com',
  '\\end{document}',
  '',
].join('\n');

export const EXPERIENCE_TEX = '\\section*{Experience}\nLead engineer at Example Corp.\n';

export const CLASSIC_TEX = [
  '\\documentclass[12pt,a4paper]{article}',
  '\\begin{document}',
  'Classic CV body.',
  '\\end{document}',
  '',
].join('\n');

export const TEMPLATES = [
  {
    id: 'modern-cv',
    name: 'Modern CV',
    description: 'Two-column modern CV with a sidebar.',
    defaultEngine: 'pdflatex',
    mainFile: 'main.tex',
    files: [
      { path: 'main.tex', content: MAIN_TEX },
      { path: 'sections/experience.tex', content: EXPERIENCE_TEX },
    ],
  },
  {
    id: 'classic-cv',
    name: 'Classic CV',
    description: 'Traditional single-column CV.',
    defaultEngine: 'xelatex',
    mainFile: 'cv.tex',
    files: [{ path: 'cv.tex', content: CLASSIC_TEX }],
  },
];

/** Mirrors web/src/validation.ts formatBytes so expectations stay literal. */
export function fmtBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function byteLength(text) {
  return Buffer.byteLength(text, 'utf8');
}

// --- PNG ---------------------------------------------------------------------

const CRC_TABLE = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? (0xedb88320 ^ (c >>> 1)) : c >>> 1;
  return c;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** Solid-colour RGBA PNG, deterministic bytes for a given size and colour. */
export function pngBytes(width, height, [r, g, b] = [64, 96, 208]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      const p = row + 1 + x * 4;
      raw[p] = r;
      raw[p + 1] = g;
      raw[p + 2] = b;
      raw[p + 3] = 255;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- PDF ----------------------------------------------------------------------

/**
 * Minimal valid single-font-free PDF with `pageCount` A4 pages; each page has
 * one filled rectangle. Offsets and xref are computed, so PDF.js parses it
 * without reconstruction. Text-free on purpose: no standard font data needed.
 */
export function buildPdf(pageCount = 1) {
  const bodies = [];
  bodies[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  const kids = [];
  for (let i = 0; i < pageCount; i++) kids.push(3 + i * 2);
  bodies[2] = `<< /Type /Pages /Kids [${kids.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>`;
  for (let i = 0; i < pageCount; i++) {
    const pageId = 3 + i * 2;
    const stream = `q 1 0 0 RG 0.18 0.45 0.85 rg 72 ${720 - i * 60} 300 60 re f Q\n`;
    bodies[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << >> /Contents ${pageId + 1} 0 R >>`;
    bodies[pageId + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}endstream`;
  }
  let out = '%PDF-1.4\n';
  const offsets = [];
  for (let id = 1; id < bodies.length; id++) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${bodies[id]}\nendobj\n`;
  }
  const xrefOffset = out.length;
  const size = bodies.length;
  out += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let id = 1; id < bodies.length; id++) {
    out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, 'ascii');
}

const pdfBase64Cache = new Map();

export function pdfBase64(pageCount = 1) {
  if (!pdfBase64Cache.has(pageCount)) {
    pdfBase64Cache.set(pageCount, buildPdf(pageCount).toString('base64'));
  }
  return pdfBase64Cache.get(pageCount);
}

// --- zip ----------------------------------------------------------------------

/** entries: { [name]: string | Buffer } */
export function zipBytes(entries) {
  const input = {};
  for (const [name, data] of Object.entries(entries)) {
    input[name] = typeof data === 'string' ? strToU8(data) : new Uint8Array(data);
  }
  return Buffer.from(zipSync(input, { level: 0 }));
}
