import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { PIXELS as pixels } from '../lib/pixels.ts';
import { testPng } from '../lib/test-pixels.ts';
import { compareShots, MAX_SHOT_ASPECT, MAX_SHOT_BYTES, MAX_SHOTS, shotsIn, tallShots } from './compare.ts';
import type { Change } from './compare.ts';

function tree(files: Record<string, string | Buffer>) {
  const dir = mkdtempSync(path.join(tmpdir(), 'shots-'));
  for (const [name, bytes] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), bytes);
  }
  return dir;
}

describe('shotsIn: how many, and in what order', () => {
  describe('at the limit', () => {
    let dir: string;
    beforeAll(() => {
      dir = tree(Object.fromEntries(Array.from({ length: MAX_SHOTS }, (_, i) => [`s${i}.png`, 'x'])));
    });

    it('takes exactly the most shots, and refuses one more', () => {
      expect(shotsIn(dir)).toHaveLength(MAX_SHOTS);
      writeFileSync(path.join(dir, 'more.png'), 'x');
      expect(() => shotsIn(dir)).toThrow(`more than ${MAX_SHOTS} screenshots`);
    });
  });

  it('sorts whole paths, whatever order the folders were walked in', () => {
    const dir = tree({
      'a/z.png': 'x',
      'a.png': 'x',
      'a-b/y.png': 'x',
      'b/a.png': 'x',
      'ab.png': 'x',
      'c.png': 'x',
    });
    expect(shotsIn(dir)).toEqual(['a-b/y.png', 'a.png', 'a/z.png', 'ab.png', 'b/a.png', 'c.png']);
  });
});

describe('tallShots: the line between one screen and a page', () => {
  const at = (width: number, height: number): Change => ({
    file: 'a.png',
    kind: 'added',
    after: 'x',
    size: { width, height },
  });
  it('lets exactly the most through, and names a pixel more', () => {
    expect(MAX_SHOT_ASPECT).toBe(2.4);
    expect(tallShots([at(100, 240)])).toEqual([]);
    expect(tallShots([at(100, 241)])).toEqual(['a.png']);
  });
});

describe('compareShots: the edges', () => {
  const png = (bytes: number) => {
    const head = Buffer.from(testPng(4, 4).subarray(0, 33));
    return Buffer.concat([head, Buffer.alloc(bytes - head.length)]);
  };
  it('takes a shot of exactly 10 MB, and refuses one byte more', () => {
    const before = tree({});
    const ok = compareShots({
      before,
      after: tree({ 'a.png': png(MAX_SHOT_BYTES) }),
      ratio: 0,
      pixels,
    });
    expect(ok.map((c) => c.kind)).toEqual(['added']);
    expect(() => compareShots({ before, after: tree({ 'a.png': png(MAX_SHOT_BYTES + 1) }), ratio: 0, pixels })).toThrow(
      'a.png is over 10 MB',
    );
  });

  it('lists the changes in path order, the gone and the new together', () => {
    const got = compareShots({
      before: tree({ 'b.png': testPng(4, 4), 'd.png': testPng(4, 4) }),
      after: tree({ 'a.png': testPng(4, 4), 'c.png': testPng(4, 4) }),
      ratio: 0,
      pixels,
    });
    expect(got.map((c) => `${c.file}:${c.kind}`)).toEqual([
      'a.png:added',
      'b.png:removed',
      'c.png:added',
      'd.png:removed',
    ]);
  });
});
