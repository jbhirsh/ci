// A pill, button or words drawn partly over a picture or icon beside them (the timer's count pill over the edge of
// its dial). The page's hit test cannot see it when the picture's layer takes no clicks, so the boxes are compared.
import { describe, expect, it } from 'vitest';
import { overlapping } from './rules.ts';
import type { Item, Screen } from './types.ts';

const pill = (over: Partial<Item> = {}): Item => ({
  id: 'p',
  label: '"1:30"',
  kind: 'control',
  box: { x: 300, y: 20, w: 60, h: 32 },
  ...over,
});
const dial = (over: Partial<Item> = {}): Item => ({
  id: 'd',
  label: 'an image',
  kind: 'image',
  svg: true,
  box: { x: 30, y: 40, w: 336, h: 336 },
  ...over,
});
const screen = (...items: Item[]): Screen => ({ width: 402, height: 600, items });
const found = (...items: Item[]) =>
  overlapping(screen(...items)).map((f) => [f.item, f.title, f.measured]);

describe('a control over a picture', () => {
  it('flags a pill that crosses the edge of a picture, and says by how much', () => {
    expect(found(pill(), dial())).toEqual([
      ['p', '"1:30" overlaps an image', 'they share 60 by 12px'],
    ]);
    expect(found(pill({ kind: 'text' }), dial({ kind: 'icon', label: 'an icon' }))).toEqual([
      ['p', '"1:30" overlaps an icon', 'they share 60 by 12px'],
    ]);
  });
  it('passes a pill clear of the picture, touching it, or in it by two pixels or less', () => {
    expect(found(pill({ box: { x: 300, y: 4, w: 60, h: 32 } }), dial())).toEqual([]);
    expect(found(pill({ box: { x: 300, y: 8, w: 60, h: 32 } }), dial())).toEqual([]);
    expect(found(pill({ box: { x: 300, y: 10, w: 60, h: 32 } }), dial())).toEqual([]);
    expect(found(pill({ box: { x: 300, y: 11, w: 60, h: 32 } }), dial())).toHaveLength(1);
    expect(found(pill({ box: { x: 365, y: 100, w: 60, h: 32 } }), dial())).toEqual([]);
    expect(found(pill({ box: { x: 364, y: 100, w: 60, h: 32 } }), dial())).toEqual([]);
    expect(found(pill({ box: { x: 363, y: 100, w: 60, h: 32 } }), dial())).toHaveLength(1);
  });
  it('leaves a piece wholly inside the picture, or holding it, and a button with its own icon', () => {
    expect(found(pill({ box: { x: 100, y: 100, w: 60, h: 32 } }), dial())).toEqual([]);
    expect(found(pill({ box: { x: 0, y: 0, w: 500, h: 500 } }), dial())).toEqual([]);
    expect(found(pill({ container: 'd' }), dial())).toEqual([]);
    expect(found(pill({ nested: 'd' }), dial())).toEqual([]);
    expect(found(pill(), dial({ nested: 'p' }))).toEqual([]);
  });
  it('leaves a photo or a map tile, a backdrop, and a drawing pinned to an edge', () => {
    expect(found(pill(), dial({ svg: undefined }))).toEqual([]);
    expect(found(pill(), dial({ box: { x: 0, y: 0, w: 402, h: 300 } }))).toEqual([]);
    expect(found(pill(), dial({ pinned: 'top' }))).toEqual([]);
    expect(found(pill({ pinned: 'bottom' }), dial())).toEqual([]);
    // just under nine tenths of the width is still a drawing
    expect(found(pill(), dial({ box: { x: 30, y: 40, w: 361, h: 299 } }))).toHaveLength(1);
    expect(found(pill(), dial({ box: { x: 30, y: 40, w: 362, h: 299 } }))).toEqual([]);
  });
  it('takes nine tenths of the width as the backdrop line, to the pixel', () => {
    const on = (w: number) =>
      overlapping({
        width: 400,
        height: 600,
        items: [pill(), dial({ box: { x: 30, y: 40, w, h: 300 } })],
      });
    expect(on(360)).toEqual([]);
    expect(on(359.5)).toHaveLength(1);
  });
  it('leaves a layer laid over by design, and a box or heading', () => {
    expect(found(pill({ floating: true }), dial())).toEqual([]);
    expect(found(pill(), dial({ floating: true }))).toEqual([]);
    expect(found(pill(), dial({ kind: 'box' }))).toEqual([]);
    expect(found(pill({ kind: 'box' }), dial())).toEqual([]);
  });
});
