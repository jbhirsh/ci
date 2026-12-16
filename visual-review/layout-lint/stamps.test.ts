import { mkdtempSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { hashOf, recordStamp, stampDir, stampOf } from './stamps.ts';

beforeEach(() => {
  process.env.LAYOUT_LINT_STAMPS = mkdtempSync(path.join(tmpdir(), 'stamps-'));
});

describe('stamps', () => {
  it('hashes the same bytes the same, as text or as a file, and an edit differently', () => {
    expect(hashOf('<p>a</p>')).toBe(hashOf(Buffer.from('<p>a</p>')));
    expect(hashOf('<p>a</p>')).not.toBe(hashOf('<p>a </p>'));
    expect(hashOf('x')).toMatch(/^[0-9a-f]{16}$/);
  });

  it('reads back what was recorded, and nothing for a page never linted', () => {
    expect(stampOf(hashOf('a'))).toBeUndefined();
    recordStamp(hashOf('a'), true);
    recordStamp(hashOf('b'), false);
    expect(stampOf(hashOf('a'))).toEqual({ clean: true });
    expect(stampOf(hashOf('b'))).toEqual({ clean: false });
  });

  it('keeps its stamps under the home folder unless told otherwise', () => {
    delete process.env.LAYOUT_LINT_STAMPS;
    expect(stampDir()).toBe(path.join(homedir(), '.layout-lint', 'stamps'));
  });
});
