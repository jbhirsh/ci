import { describe, expect, it } from 'vitest';
import { PIXELS } from '../../lib/pixels.ts';
import { changedBoxes, joined } from './regions.ts';
import type { Image } from '../../lib/pixels.ts';

const blank = (width: number, height: number): Image => {
  const data = Buffer.alloc(width * height * 4, 255);
  return { width, height, data } as Image;
};
const paint = (img: Image, x: number, y: number, w: number, h: number) => {
  for (let j = y; j < y + h; j++)
    for (let i = x; i < x + w; i++) img.data.fill(0, (j * img.width + i) * 4, (j * img.width + i) * 4 + 3);
  return img;
};

describe('changedBoxes', () => {
  it('finds nothing in two equal pictures', () => {
    expect(changedBoxes(blank(64, 64), blank(64, 64), PIXELS)).toEqual([]);
  });

  it('outlines a change with room round it, kept inside the picture', () => {
    expect(changedBoxes(blank(100, 100), paint(blank(100, 100), 40, 40, 10, 10), PIXELS)).toEqual([
      { x: 34, y: 34, w: 22, h: 22 },
    ]);
    expect(changedBoxes(blank(40, 40), paint(blank(40, 40), 0, 0, 40, 40), PIXELS)).toEqual([
      { x: 0, y: 0, w: 40, h: 40 },
    ]);
  });

  it('joins changes close together and keeps far ones apart, top first', () => {
    const near = paint(paint(blank(200, 200), 20, 20, 8, 8), 36, 20, 8, 8);
    expect(changedBoxes(blank(200, 200), near, PIXELS)).toHaveLength(1);
    const far = paint(paint(blank(200, 200), 150, 150, 8, 8), 20, 20, 8, 8);
    expect(changedBoxes(blank(200, 200), far, PIXELS).map((b) => b.y)).toEqual([14, 144]);
  });

  it('makes one outline of places that would overlap or nearly touch, however they chain', () => {
    const chain = [20, 60, 100].reduce((img, x) => paint(img, x, 20, 8, 8), blank(200, 200));
    expect(changedBoxes(blank(200, 200), chain, PIXELS)).toEqual([{ x: 14, y: 14, w: 100, h: 20 }]);
  });

  it('joins outlines exactly the gap apart, and no further, whichever way round', () => {
    // two 4px marks: their outlines are 24px apart when the marks start 40px apart
    const at = (x: number, y: number) => paint(paint(blank(120, 120), 20, 20, 4, 4), x, y, 4, 4);
    for (const [x, y] of [
      [60, 20],
      [20, 60],
    ]) {
      expect(changedBoxes(blank(120, 120), at(x, y), PIXELS)).toHaveLength(1);
    }
    for (const [x, y] of [
      [61, 20],
      [20, 61],
    ]) {
      expect(changedBoxes(blank(120, 120), at(x, y), PIXELS)).toHaveLength(2);
    }
  });

  it('hugs the pixels of a mark whose rows start at different places', () => {
    const slant = paint(paint(paint(blank(64, 64), 36, 32, 2, 1), 32, 33, 1, 1), 39, 34, 1, 1);
    expect(changedBoxes(blank(64, 64), slant, PIXELS)).toEqual([{ x: 26, y: 26, w: 20, h: 15 }]);
  });

  it('keeps that order when a join moves an outline to the end of the list', () => {
    const marks = [
      [20, 10],
      [150, 10],
      [20, 40],
    ].reduce((img, [x, y]) => paint(img, x, y, 4, 4), blank(200, 80));
    expect(changedBoxes(blank(200, 80), marks, PIXELS).map((b) => [b.x, b.y])).toEqual([
      [14, 4],
      [144, 4],
    ]);
  });

  it('puts the higher outline first, wherever it sits across', () => {
    const marks = paint(paint(blank(200, 120), 150, 10, 4, 4), 20, 90, 4, 4);
    expect(changedBoxes(blank(200, 120), marks, PIXELS).map((b) => b.y)).toEqual([4, 84]);
  });

  it('orders outlines on one line left to right', () => {
    const two = paint(paint(blank(200, 40), 150, 10, 4, 4), 20, 10, 4, 4);
    expect(changedBoxes(blank(200, 40), two, PIXELS).map((b) => b.x)).toEqual([14, 144]);
  });

  it('outlines nothing when the width or the height changed', () => {
    expect(changedBoxes(blank(80, 64), blank(64, 64), PIXELS)).toEqual([]);
  });

  it('outlines nothing when the size changed', () => {
    expect(changedBoxes(blank(64, 64), blank(64, 80), PIXELS)).toEqual([]);
  });
});

describe('joined', () => {
  const box = (x: number, y: number, w = 10, h = 6) => ({ x, y, w, h });

  it('makes one box of two within the gap on any side, and leaves two further apart', () => {
    const kept = box(100, 100, 30, 20);
    // [a box exactly the gap away, the same one pixel further]
    for (const [near, far] of [
      [box(154, 100), box(155, 100)],
      [box(66, 100), box(65, 100)],
      [box(100, 144), box(100, 145)],
      [box(100, 70), box(100, 69)],
    ]) {
      expect(joined([kept, near])).toHaveLength(1);
      expect(joined([kept, far])).toHaveLength(2);
    }
  });

  it('covers both, whichever reaches further', () => {
    expect(joined([box(0, 0, 50, 40), box(10, 10, 5, 5)])).toEqual([box(0, 0, 50, 40)]);
    expect(joined([box(10, 10, 5, 5), box(0, 0, 50, 40)])).toEqual([box(0, 0, 50, 40)]);
  });

  it('keeps joining as a box grows to reach others', () => {
    expect(joined([box(0, 0), box(66, 0), box(34, 0)])).toEqual([box(0, 0, 76, 6)]);
  });
});
