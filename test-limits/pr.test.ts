import { describe, expect, it } from 'vitest';
import { newExceptions } from './pr.ts';

const mark = '// slow-test:';
const test = (name: string, why: string) => `${mark} ${why}\nit('${name}', f)\n`;
const blob = (text: string) => ({ content: Buffer.from(text).toString('base64') });

/** An API over a PR's files, the blobs by sha and the base's contents by path. */
function api(
  files: unknown[],
  blobs: Record<string, string>,
  base: Record<string, { sha: string; content?: boolean }>,
) {
  const calls: string[] = [];
  const call = (method: string, route: string) => {
    calls.push(`${method} ${route}`);
    if (route.startsWith('repos/o/r/pulls/1/files')) return files;
    if (route === 'repos/o/r/pulls/1') return { base: { sha: 'B' }, head: { sha: 'H' } };
    if (route === 'repos/o/r/compare/B...H?per_page=1') return { merge_base_commit: { sha: 'M' } };
    const bySha = /git\/blobs\/(\w+)$/.exec(route)?.[1];
    if (bySha) return blob(blobs[bySha]);
    const file = /contents\/(.+)\?ref=M$/.exec(route)?.[1] ?? '';
    const { sha, content = true } = base[file];
    return { sha, ...(content ? blob(blobs[sha]) : { content: '' }) };
  };
  return { call, calls };
}

describe('newExceptions', () => {
  it('is what the head excuses beyond the merge base', () => {
    const { call } = api(
      [{ filename: 'a.test.ts', status: 'modified', sha: 'h1' }],
      { h1: test('old', 'r') + test('new', 'r'), b1: test('old', 'r') },
      { 'a.test.ts': { sha: 'b1' } },
    );
    expect(newExceptions(call, 'o/r', 1)).toEqual([{ name: 'new', reason: 'r' }]);
  });

  it('asks nothing for a test moved between files, or a file renamed', () => {
    const { call, calls } = api(
      [
        { filename: 'from.test.ts', status: 'removed', sha: 'h0' },
        { filename: 'to.test.ts', status: 'added', sha: 'h1' },
        { filename: 'new name #1.test.ts', previous_filename: 'old.test.ts', status: 'renamed', sha: 'h2' },
      ],
      { h1: test('moved', 'r'), h2: test('kept', 'r'), b0: test('moved', 'r'), b2: test('kept', 'r') },
      { 'from.test.ts': { sha: 'b0' }, 'old.test.ts': { sha: 'b2', content: false } },
    );
    expect(newExceptions(call, 'o/r', 1)).toEqual([]);
    // a base file too large for its contents is read by its sha
    expect(calls).toContain('GET repos/o/r/git/blobs/b2');
    expect(calls.some((c) => c.includes('contents/to.test.ts'))).toBe(false);
  });

  it('encodes a path the address would otherwise cut', () => {
    const { call, calls } = api(
      [{ filename: 'a #?.test.ts', status: 'modified', sha: 'h1' }],
      { h1: test('t', 'r'), b1: '' },
      { 'a%20%23%3F.test.ts': { sha: 'b1' } },
    );
    expect(newExceptions(call, 'o/r', 1)).toHaveLength(1);
    expect(calls).toContain('GET repos/o/r/contents/a%20%23%3F.test.ts?ref=M');
  });

  it('reads nothing of the base when the head excuses nothing, and skips what is no test', () => {
    const { call, calls } = api(
      [
        { filename: 'a.ts', status: 'modified', sha: 'x' },
        { filename: 'b.test.ts', status: 'modified', sha: 'h' },
        { filename: 'c.test.ts', status: 'removed', sha: 'gone' },
        { filename: 'd.ts', previous_filename: 'd.test.ts', status: 'renamed', sha: 'y' },
      ],
      { h: "it('t', f)" },
      {},
    );
    expect(newExceptions(call, 'o/r', 1)).toEqual([]);
    expect(calls).toEqual(['GET repos/o/r/pulls/1/files?per_page=100&page=1', 'GET repos/o/r/git/blobs/h']);
  });

  it('asks again for a test retitled too far below its comment for the patch to show the mark', () => {
    const { call } = api(
      [{ filename: 'a.test.ts', status: 'modified', sha: 'h', patch: "-it('t', f)\n+it('other', f)" }],
      { h: test('other', 'r'), b1: test('t', 'r') },
      { 'a.test.ts': { sha: 'b1' } },
    );
    expect(newExceptions(call, 'o/r', 1)).toEqual([{ name: 'other', reason: 'r' }]);
  });

  it('reads the base only of files that excuse something, or whose patch may have', () => {
    const { call, calls } = api(
      [
        { filename: 'a.test.ts', status: 'modified', sha: 'x', patch: '+const a = 1;' },
        { filename: 'b.test.ts', status: 'modified', sha: 'h', patch: '+const b = 1;' },
        { filename: 'c.test.ts', status: 'modified', sha: 'x', patch: '-// slow-test: r' },
      ],
      { h: test('t', 'r'), x: "it('u', f)", b1: test('t', 'r'), b2: test('gone', 'r') },
      { 'b.test.ts': { sha: 'b1' }, 'c.test.ts': { sha: 'b2' } },
    );
    expect(newExceptions(call, 'o/r', 1)).toEqual([]);
    expect(calls.some((c) => c.includes('contents/a.'))).toBe(false);
    expect(calls.some((c) => c.includes('contents/c.'))).toBe(true);
  });

  it('refuses a PR with more files than GitHub lists', () => {
    const many = Array.from({ length: 100 }, () => ({ filename: 'a.ts', status: 'added', sha: 'x' }));
    const { call } = api(many, {}, {});
    expect(() => newExceptions(call, 'o/r', 1)).toThrow(/split it/);
  });
});
