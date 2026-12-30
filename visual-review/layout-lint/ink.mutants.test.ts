import { describe, expect, it } from 'vitest';
import type { Image } from '../../lib/pixels.ts';
import { inkBox } from './ink.ts';

const blank = (w: number, h: number, v = 255): Image => ({
  width: w,
  height: h,
  data: new Uint8Array(w * h * 4).fill(v),
});
const paint = (img: Image, x: number, y: number, { w, h, rgb }: { w: number; h: number; rgb: number[] }) => {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) img.data.set([...rgb, 255], (j * img.width + i) * 4);
};

describe('inkBox edges', () => {
  it('skips the inset on every side, and no more', () => {
    const img = blank(30, 30);
    // inked ring just outside the inset, a glyph inside it
    paint(img, 0, 0, { w: 30, h: 1, rgb: [0, 0, 0] });
    paint(img, 0, 0, { w: 1, h: 30, rgb: [0, 0, 0] });
    paint(img, 19, 5, { w: 1, h: 10, rgb: [0, 0, 0] });
    paint(img, 5, 19, { w: 10, h: 1, rgb: [0, 0, 0] });
    paint(img, 8, 8, { w: 4, h: 4, rgb: [0, 0, 0] });
    // region 0..20, inset 2: reads 2..18 on each side
    expect(inkBox(img, { x: 0, y: 0, w: 20, h: 20 }, 2)).toEqual({ x: 8, y: 8, w: 4, h: 4 });
  });
  it('takes its background from the middle of the left edge when there is an inset', () => {
    const img = blank(30, 30, 0);
    // a lighter fill in the middle, dark at the corner of the inset region
    paint(img, 2, 8, { w: 1, h: 4, rgb: [255, 255, 255] });
    paint(img, 10, 10, { w: 2, h: 2, rgb: [255, 255, 255] });
    paint(img, 2, 2, { w: 1, h: 1, rgb: [0, 0, 0] });
    // the mid-edge pixel (2, 10) is white: the dark corner counts as ink with an inset
    expect(inkBox(img, { x: 0, y: 0, w: 20, h: 20 }, 2)?.x).toBe(2);
    // with no inset the corner pixel (0, 0) is the background: the white marks are the ink
    expect(inkBox(img, { x: 0, y: 0, w: 20, h: 20 })).toEqual({ x: 2, y: 8, w: 10, h: 4 });
  });
  it('finds ink in the first column, which is not an empty region', () => {
    const img = blank(10, 10);
    paint(img, 0, 3, { w: 1, h: 2, rgb: [0, 0, 0] });
    expect(inkBox(img, { x: 0, y: 0, w: 10, h: 10 })).toEqual({ x: 0, y: 3, w: 1, h: 2 });
  });
});

describe('inkBox colour', () => {
  const one = (rgb: number[]) => {
    const img = blank(10, 10);
    paint(img, 4, 4, { w: 1, h: 1, rgb });
    return inkBox(img, { x: 0, y: 0, w: 10, h: 10 });
  };
  it('counts a difference in any one channel of the background', () => {
    expect(one([125, 255, 255])).toEqual({ x: 4, y: 4, w: 1, h: 1 });
    expect(one([255, 125, 255])).toEqual({ x: 4, y: 4, w: 1, h: 1 });
    expect(one([255, 255, 125])).toEqual({ x: 4, y: 4, w: 1, h: 1 });
  });
  it('adds the channels', () => {
    expect(one([214, 214, 214])).toEqual({ x: 4, y: 4, w: 1, h: 1 });
    expect(one([255, 214, 214])).toBeNull();
  });
  it('needs more than 120 of difference', () => {
    expect(one([135, 255, 255])).toBeNull();
    expect(one([134, 255, 255])).toEqual({ x: 4, y: 4, w: 1, h: 1 });
  });
});
