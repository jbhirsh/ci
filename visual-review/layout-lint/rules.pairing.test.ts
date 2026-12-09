// A mock piece is paired with one build piece at most (pairOf's doc says a taken one is excluded).
// The pairs were all made before any piece was recorded as taken, so two build pieces with the
// same key both paired with the same mock piece.

import { describe, expect, it } from 'vitest';
import { matchesMock } from './rules.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, y: number, w: number): Item => ({
  id,
  label: 'A',
  kind: 'text',
  key: 'a#1',
  box: { x: 0, y, w, h: 20 },
});
const scr = (...items: Item[]): Screen => ({ width: 402, height: 600, items });

describe('matchesMock pairing', () => {
  it('pairs one mock piece with one build piece', () => {
    const found = matchesMock(scr(item('M', 0, 100)), scr(item('A1', 0, 150), item('A2', 50, 150)));
    expect(found.map((f) => f.item)).toEqual(['A1']);
  });
});
