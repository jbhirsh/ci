// compare names what it replaced sorted even when the folder is read in another order:
// readdirSync is made to answer in reverse.

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fakePixels as pixels, fakePng as png } from '../lib/test-pixels.ts';

vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  return {
    ...real,
    readdirSync: ((...args: Parameters<typeof real.readdirSync>) => {
      const found = real.readdirSync(...args);
      return Array.isArray(found) ? [...found].sort().reverse() : found;
    }) as typeof real.readdirSync,
  };
});

const { compare } = await import('./compare.ts');

describe('compare', () => {
  it('lists what it replaced sorted, whatever order the folder is read in', () => {
    const temp = () => mkdtempSync(path.join(tmpdir(), 'shots-readdir-'));
    const fresh = temp();
    for (const n of ['a', 'b', 'c']) writeFileSync(path.join(fresh, `${n}.png`), png());
    expect(compare({ fresh, docs: temp(), out: path.join(temp(), 'out'), pixels })).toEqual([
      'a.png',
      'b.png',
      'c.png',
    ]);
  });
});
