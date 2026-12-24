import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateCompileRequestBytes,
  formatLimitSize,
  formatProjectLimits,
  MAX_FILES,
  MAX_REQUEST_BYTES,
  MULTIPART_BASE_OVERHEAD_BYTES,
  MULTIPART_PER_FILE_OVERHEAD_BYTES,
} from '../src/validation.ts';

describe('formatLimitSize', () => {
  it('formats small sizes with units and megabyte sizes with one decimal', () => {
    assert.equal(formatLimitSize(0), '0 B');
    assert.equal(formatLimitSize(512), '512 B');
    assert.equal(formatLimitSize(1536), '1.5 KB');
    assert.equal(formatLimitSize(Math.round(1.2 * 1024 * 1024)), '1.2');
    assert.equal(formatLimitSize(MAX_REQUEST_BYTES), '10.0');
  });

  it('does not round down to 10.0 when just over the 10 MB limit', () => {
    assert.equal(formatLimitSize(MAX_REQUEST_BYTES + 1), '10.1');
  });
});

describe('estimateCompileRequestBytes', () => {
  it('returns 0 for an empty file list', () => {
    assert.equal(estimateCompileRequestBytes([]), 0);
  });

  it('adds multipart manifest and framing overhead above raw file sizes', () => {
    const raw = MAX_REQUEST_BYTES;
    const est = estimateCompileRequestBytes([{ path: 'main.tex', size: raw }]);
    assert.ok(est > MAX_REQUEST_BYTES);
  });
});

describe('formatProjectLimits', () => {
  it('formats normal counts and sizes within limits', () => {
    const res = formatProjectLimits(4, Math.round(1.2 * 1024 * 1024));
    assert.equal(res.countText, '4 of 50 files');
    assert.equal(res.sizeText, '1.2 of 10 MB');
    assert.equal(res.overFiles, false);
    assert.equal(res.overSize, false);
    assert.equal(res.overLimit, false);
    assert.equal(res.reason, '');
  });

  it('treats exact file count and safe size as within limits', () => {
    const safeBytes = MAX_REQUEST_BYTES - MULTIPART_BASE_OVERHEAD_BYTES - MAX_FILES * MULTIPART_PER_FILE_OVERHEAD_BYTES;
    const res = formatProjectLimits(MAX_FILES, safeBytes);
    assert.equal(res.overFiles, false);
    assert.equal(res.overSize, false);
    assert.equal(res.overLimit, false);
    assert.equal(res.reason, '');
  });

  it('flags exactly 10 MiB of files because multipart request overhead exceeds the server cap', () => {
    const res = formatProjectLimits(1, MAX_REQUEST_BYTES);
    assert.equal(res.overFiles, false);
    assert.equal(res.overSize, true);
    assert.equal(res.overLimit, true);
    assert.equal(res.sizeText, '10.0 of 10 MB');
    assert.equal(res.reason, 'Over size limit (includes request overhead)');
  });

  it('flags file count, size, or both with words when limits are passed', () => {
    const overFiles = formatProjectLimits(MAX_FILES + 1, 1024);
    assert.equal(overFiles.overFiles, true);
    assert.equal(overFiles.overSize, false);
    assert.equal(overFiles.overLimit, true);
    assert.equal(overFiles.reason, 'Over file limit');

    const overSize = formatProjectLimits(3, MAX_REQUEST_BYTES + 512 * 1024);
    assert.equal(overSize.overFiles, false);
    assert.equal(overSize.overSize, true);
    assert.equal(overSize.overLimit, true);
    assert.equal(overSize.reason, 'Over size limit');

    const overBoth = formatProjectLimits(MAX_FILES + 2, MAX_REQUEST_BYTES + 1);
    assert.equal(overBoth.overFiles, true);
    assert.equal(overBoth.overSize, true);
    assert.equal(overBoth.overLimit, true);
    assert.equal(overBoth.reason, 'Over file and size limits');
  });
});
