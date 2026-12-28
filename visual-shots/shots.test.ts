import { describe, expect, it } from 'vitest';
import { settings } from '../visual-review/settings.ts';
import { decodePatch, MAX_PATCH_CHARS, mockupIssue, numstatFiles, parseManifest, patchProblem } from './shots.ts';
import type { Settings } from '../visual-review/settings.ts';

const SHA = 'a'.repeat(40);
const s = settings({
  workflow: 'v.yml',
  job: 'v',
  folders: ['shots/*-snapshots'],
  mockupPaths: ['src/**'],
}) as Settings;

describe('parseManifest', () => {
  it('reads what visual-shots writes', () => {
    const m = { version: 1, sha: SHA, base: SHA, event: 'push', mockupIssue: null };
    expect(parseManifest(m)).toEqual(m);
    expect(parseManifest({ ...m, event: 'workflow_dispatch', mockupIssue: 7 }).mockupIssue).toBe(7);
  });

  it('keeps a whole tree id, and drops anything else in its place', () => {
    const m = { version: 1, sha: SHA, base: SHA, event: 'push', mockupIssue: null };
    expect(parseManifest({ ...m, tree: SHA }).tree).toBe(SHA);
    expect(parseManifest({ ...m, taken: 5 }).taken).toBe(5);
    for (const taken of ['5', 1.5, null]) expect(parseManifest({ ...m, taken })).toEqual(m);
    for (const tree of ['x', `x${SHA}`, `${SHA}0`, 7, [SHA]]) {
      expect(parseManifest({ ...m, tree })).toEqual(m);
    }
  });

  it('refuses anything else', () => {
    const m = { version: 1, sha: SHA, base: SHA, event: 'push', mockupIssue: null };
    for (const bad of [
      null,
      [],
      { ...m, version: 2 },
      { ...m, sha: 'HEAD' },
      { ...m, sha: `x${SHA}` },
      { ...m, sha: `${SHA}x` },
      { ...m, base: 1 },
      { ...m, event: 'schedule' },
      { ...m, mockupIssue: 0 },
      { ...m, mockupIssue: '7' },
      { version: 1, sha: SHA, base: SHA, event: 7, mockupIssue: null },
    ]) {
      expect(() => parseManifest(bad)).toThrow(/isn't one visual-shots wrote/);
    }
  });
});

describe('mockupIssue', () => {
  it('reads digits, and nothing else', () => {
    expect(mockupIssue(undefined)).toBeNull();
    expect(mockupIssue('')).toBeNull();
    expect(mockupIssue('42')).toBe(42);
    for (const bad of ['0', '-1', '4 2', '#4', '1e3']) {
      expect(() => mockupIssue(bad)).toThrow(/issue number/);
    }
  });
});

describe('decodePatch', () => {
  it('decodes base64, spaces aside', () => {
    expect(decodePatch(Buffer.from('diff').toString('base64') + '\n').toString()).toBe('diff');
  });

  it('refuses what is not base64, or too big', () => {
    expect(() => decodePatch('not base64!')).toThrow(/must be base64/);
    expect(() => decodePatch('')).toThrow(/must be base64/);
    expect(() => decodePatch('A'.repeat(MAX_PATCH_CHARS + 4))).toThrow(/at most/);
  });
});

describe('numstatFiles', () => {
  it('reads plain entries and both sides of a rename', () => {
    expect(numstatFiles('1\t2\tsrc/a.ts\0-\t-\timg.png\0')).toEqual(['src/a.ts', 'img.png']);
    expect(numstatFiles('0\t0\t\0src/old.ts\0src/new.ts\0')).toEqual(['src/old.ts', 'src/new.ts']);
  });
});

describe('patchProblem', () => {
  it('lets a patch inside mockupPaths through', () => {
    expect(patchProblem({ files: ['src/App.tsx'], summary: '', s })).toBeNull();
  });

  it('refuses an empty patch, a rename, a mode change, and paths outside', () => {
    expect(patchProblem({ files: [], summary: '', s })).toMatch(/changes nothing/);
    expect(patchProblem({ files: ['src/a'], summary: ' rename src/{a => b} (100%)', s })).toMatch(/renames/);
    expect(patchProblem({ files: ['src/a'], summary: ' create mode 120000 src/a', s })).toMatch(/link/);
    expect(patchProblem({ files: ['src/a'], summary: ' mode change 100644 => 100755 src/a', s })).toMatch(/mode/);
    expect(patchProblem({ files: ['.github/workflows/ci.yml'], summary: '', s })).toMatch(
      /may not: \.github\/workflows\/ci\.yml/,
    );
  });
});
