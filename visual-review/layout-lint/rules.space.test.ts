// The edges of the spacing rules: exactly at a limit, one past it, and each condition on its own.

import { describe, expect, it } from 'vitest';
import { centred, headingSize, labelRoom } from './rules.ts';
import type { Item, Screen } from './types.ts';

const screen = (...items: Item[]): Screen => ({ width: 402, height: 600, items });

const painted = { color: 'rgb(255, 255, 255)', bg: 'rgb(40, 40, 46)', border: '', radius: 10 };
// a 32px high, 100px wide button, words `l` from its left edge and `r` from its right
const button = (
  id: string,
  x: number,
  y: number,
  { l = 2, r = 2, over = {} }: { l?: number; r?: number; over?: Partial<Item> } = {},
): Item => ({
  id,
  label: `"${id}"`,
  kind: 'control',
  box: { x, y, w: 100, h: 32 },
  wordsBox: { x: x + l, y: y + 6, w: 100 - l - r, h: 18 },
  container: id,
  font: { size: 14, weight: 600, family: 'f' },
  style: painted,
  ...over,
});
const rooms = (...items: Item[]) => labelRoom(screen(...items)).map((f) => f.item);

describe('a label in a painted control', () => {
  const first = button('a', 100, 100);
  it.each([
    ['2px to its right', 202, 100, []],
    ['2px to its left', -2, 100, []],
    ['3px to its right', 203, 100, ['a', 'b']],
    ['3px to its left', -3, 100, ['a', 'b']],
    ['overlapping its rows from below', 200, 120, []],
    ['only meeting its bottom edge', 200, 132, ['a', 'b']],
    ['only meeting its top edge', 200, 68, ['a', 'b']],
    ['on another row', 200, 300, ['a', 'b']],
    ['on a row far above', 200, 0, ['a', 'b']],
  ])('is part of a track with a neighbour %s, or not', (_, x, y, flagged) => {
    expect(rooms(first, button('b', x, y))).toEqual(flagged);
  });

  it('is not part of a track with an unpainted neighbour', () => {
    const bare = button('b', 200, 100, { l: 20, r: 20, over: { style: { ...painted, bg: 'rgba(0, 0, 0, 0)' } } });
    expect(rooms(first, bare)).toEqual(['a']);
  });

  it('is left alone without a measured label, a font or a rounded corner', () => {
    expect(rooms(button('a', 0, 0, { l: 2, r: 2, over: { wordsBox: undefined } }))).toEqual([]);
    expect(rooms(button('a', 0, 0, { l: 2, r: 2, over: { font: undefined } }))).toEqual([]);
    expect(rooms(button('a', 0, 0, { l: 2, r: 2, over: { style: { ...painted, radius: 0 } } }))).toEqual([]);
  });

  it('names the tighter side', () => {
    const title = (l: number, r: number) => labelRoom(screen(button('a', 0, 0, { l, r })))[0].title;
    expect(title(2, 30)).toBe('"a" has no room on its left side');
    expect(title(30, 2)).toBe('"a" has no room on its right side');
    expect(title(2, 2)).toBe('"a" has no room on its right side');
  });

  it('is off the middle from over 1px to 12px', () => {
    expect(rooms(button('a', 0, 0, { l: 16, r: 17 }))).toEqual([]);
    expect(rooms(button('a', 0, 0, { l: 16, r: 28 }))).toEqual(['a']);
    expect(rooms(button('a', 0, 0, { l: 16, r: 29 }))).toEqual([]);
  });
});

const words = (id: string, y: number, size: number, over: Partial<Item> = {}): Item => ({
  id,
  label: `"${id}"`,
  kind: 'text',
  box: { x: 20, y, w: 300, h: 20 },
  font: { size, weight: 400, family: 'f' },
  ...over,
});

describe('the body under a heading', () => {
  // the heading's box ends at y 120
  const heading = words('h', 100, 14, { heading: true });
  const judged = (...body: Item[]) => headingSize(screen(heading, ...body)).map((f) => f.item);

  it('starts 1px above the heading end and reaches 320px under it', () => {
    expect(judged(words('b', 119, 16))).toEqual(['h']);
    expect(judged(words('b', 118, 16))).toEqual([]);
    expect(judged(words('b', 440, 16))).toEqual(['h']);
    expect(judged(words('b', 441, 16))).toEqual([]);
  });

  it('is the highest text under it, the first listed of two level ones', () => {
    expect(judged(words('low', 200, 12), words('high', 130, 16))).toEqual(['h']);
    expect(judged(words('high', 130, 16), words('low', 200, 12))).toEqual(['h']);
    expect(judged(words('one', 130, 16), words('two', 130, 12))).toEqual(['h']);
    expect(judged(words('one', 130, 12), words('two', 130, 16))).toEqual([]);
  });

  it('is judged without a component or an area', () => {
    expect(judged(words('b', 130, 16))).toEqual(['h']);
    expect(judged(words('b', 130, 16, { area: ['x'] }))).toEqual([]);
  });
});

const box = (
  id: string,
  x: number,
  y: number,
  { w, h, over = {} }: { w: number; h: number; over?: Partial<Item> },
): Item => ({
  id,
  label: id,
  kind: 'box',
  box: { x, y, w, h },
  ...over,
});

describe('a painted disc behind an icon among words', () => {
  const row = box('row', 0, 0, { w: 200, h: 40, over: { kind: 'control', container: 'row' } });
  const word = box('word', 60, 10, {
    w: 80,
    h: 20,
    over: {
      kind: 'text',
      container: 'row',
      centres: { x: true, y: true },
      ink: { x: 100, y: 10, w: 40, h: 20 },
    },
  });
  // with the disc's width the pair is centred (60 to 140); the word alone is 20px right of the middle
  const disc = box('disc', 60, 10, { w: 20, h: 20, over: { container: 'row' } });
  const icon = (container: string, kind: Item['kind'] = 'icon') =>
    box('i', 65, 15, { w: 10, h: 10, over: { kind, container } });
  const off = (...items: Item[]) => centred(screen(row, word, ...items)).map((f) => f.item);

  it('counts toward the width of its row', () => {
    expect(off(disc, icon('disc'))).toEqual([]);
  });

  it.each([
    ['holds no icon', [disc, icon('disc', 'image')]],
    ['has its icon elsewhere', [disc, icon('row')]],
    ['is in another container', [{ ...disc, container: 'other' }, icon('disc')]],
    ['lies outside the word box it centres', [{ ...disc, box: { x: 30, y: 10, w: 20, h: 20 } }, icon('disc')]],
  ])('does not count when it %s', (_, items) => {
    expect(off(...items)).toEqual(['word']);
  });
});
