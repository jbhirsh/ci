// The edge of compare.ts that compare.test.ts leaves open: the order of what it
// replaces, whatever order the folder is read in.

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakePixels as pixels, fakePng as png } from '../lib/test-pixels.ts';
import { compare } from './compare.ts';

const temp = () => mkdtempSync(path.join(tmpdir(), 'shots-mutants-'));

describe('compare', () => {
  it('lists what it replaced sorted, whichever order the shots were written in', () => {
    const names = ['d', 'b', 'e', 'a', 'c'].map((n) => `${n}.png`);
    for (const order of [names, [...names].sort(), [...names].sort().reverse()]) {
      const fresh = temp();
      for (const name of order) writeFileSync(path.join(fresh, name), png());
      expect(compare({ fresh, docs: temp(), out: path.join(temp(), 'out'), pixels })).toEqual(
        [...names].sort(),
      );
    }
  });
});
