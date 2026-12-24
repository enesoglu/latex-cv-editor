import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatLimitSize,
  formatProjectLimits,
  MAX_FILES,
  MAX_REQUEST_BYTES,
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

  it('treats exact limits as not passed', () => {
    const res = formatProjectLimits(MAX_FILES, MAX_REQUEST_BYTES);
    assert.equal(res.overLimit, false);
    assert.equal(res.reason, '');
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
