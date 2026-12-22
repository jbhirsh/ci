import { describe, expect, it } from 'vitest';
import { PIXELS } from '../../lib/pixels.ts';
import { changedBoxes } from './regions.ts';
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

  it('outlines nothing when the size changed', () => {
    expect(changedBoxes(blank(64, 64), blank(64, 80), PIXELS)).toEqual([]);
  });
});
