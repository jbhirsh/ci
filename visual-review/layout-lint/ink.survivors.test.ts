import { describe, expect, it } from 'vitest';
import type { Image } from '../../lib/pixels.ts';
import { inkBox } from './ink.ts';

const grey = (w: number, h: number): Image => ({
  width: w,
  height: h,
  data: new Uint8Array(w * h * 4).fill(128),
});
const paint = (img: Image, x: number, y: number, rgb: number[]) =>
  img.data.set([...rgb, 255], (y * img.width + x) * 4);

describe('inkBox: where the background is read', () => {
  it('reads it at the corner with no inset, never from the middle of the left edge', () => {
    const img = grey(20, 20);
    paint(img, 0, 10, [255, 255, 255]);
    expect(inkBox(img, { x: 0, y: 0, w: 20, h: 20 })).toEqual({ x: 0, y: 10, w: 1, h: 1 });
  });

  it('reads it at the middle of the left edge with an inset, never at the corner', () => {
    const img = grey(20, 20);
    paint(img, 2, 2, [0, 0, 0]);
    expect(inkBox(img, { x: 0, y: 0, w: 20, h: 20 }, 2)).toEqual({ x: 2, y: 2, w: 1, h: 1 });
  });
});

describe('inkBox: ink on the first row', () => {
  it('is one pixel high for a mark in row 0', () => {
    const img = grey(10, 10);
    paint(img, 3, 0, [255, 255, 255]);
    expect(inkBox(img, { x: 0, y: 0, w: 10, h: 10 })).toEqual({ x: 3, y: 0, w: 1, h: 1 });
  });
});
