import { describe, expect, it } from 'vitest';
import { overlapping, sameSize } from './rules.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, kind: Item['kind'], y: number, more: Partial<Item> = {}): Item =>
  ({ id, label: id, kind, box: { x: 0, y, w: 100, h: 40 }, ...more }) as Item;
const screen = (...items: Item[]): Screen => ({ width: 402, height: 874, items }) as unknown as Screen;

// each pair overlaps by 20px: like with like (the first loop) and words into a control (the second)
const PAIRS = [
  ['control', 'control'],
  ['text', 'text'],
  ['text', 'control'],
] as const;

describe.each(PAIRS)('a %s under a pinned %s', (under, bar) => {
  const page = (more: Partial<Item>) => item('page', under, 0, more);
  const pinned = (more: Partial<Item>) => item('bar', bar, 20, more);
  const found = (a: Item, b: Item) => overlapping(screen(a, b)).length;

  it('is passed when scrolling frees it, whichever comes first', () => {
    const a = page({ underBar: true });
    const b = pinned({ pinned: 'bottom' });
    expect(found(a, b)).toBe(0);
    expect(found(b, a)).toBe(0);
  });

  it('is reported when no scroll frees it', () => {
    const a = page({});
    const b = pinned({ pinned: 'bottom' });
    expect(found(a, b)).toBe(1);
    expect(found(b, a)).toBe(1);
  });

  it('is reported when the other piece is not pinned', () => {
    const a = page({ underBar: true });
    const b = pinned({});
    expect(found(a, b)).toBe(1);
    expect(found(b, a)).toBe(1);
  });
});

describe('a box for several lines of typing', () => {
  const field = (id: string, h: number, more: Partial<Item> = {}) =>
    item(id, 'control', 0, { group: 'g', box: { x: 0, y: 0, w: 300, h }, ...more });

  it('is not held to the height of the one-line fields', () => {
    expect(
      sameSize(screen(field('a', 48), field('b', 48), field('c', 48), field('d', 128, { multiline: true }))),
    ).toEqual([]);
  });

  it('is held to the other boxes like it', () => {
    const found = sameSize(screen(field('a', 96, { multiline: true }), field('b', 128, { multiline: true })));
    expect(found).toHaveLength(1);
  });
});
