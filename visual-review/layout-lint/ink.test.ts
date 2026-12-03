import { describe, expect, it } from 'vitest';
import { inkBox, scaleBox } from './ink.ts';
import type { Image } from '../../lib/pixels.ts';

/** A white image with black rectangles painted into it. */
function image(w: number, h: number, rects: [number, number, number, number][]): Image {
  const data = new Uint8Array(w * h * 4).fill(255);
  for (const [x, y, rw, rh] of rects) {
    for (let j = y; j < y + rh; j++) {
      for (let i = x; i < x + rw; i++) data.set([0, 0, 0, 255], (j * w + i) * 4);
    }
  }
  return { width: w, height: h, data };
}

describe('inkBox', () => {
  it('finds the glyph pixels, not the region', () => {
    const img = image(40, 40, [[10, 12, 6, 8]]);
    expect(inkBox(img, { x: 2, y: 2, w: 36, h: 36 })).toEqual({ x: 10, y: 12, w: 6, h: 8 });
  });

  it("takes a control's fill as the background when an inset is given, rounded corners or not", () => {
    // a dark fill with the page's white showing in its corners, and a glyph in it
    const img = image(40, 20, [[0, 0, 40, 20]]);
    for (const [x, y] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [39, 0],
      [0, 19],
      [39, 19],
    ])
      img.data.set([255, 255, 255, 255], (y * 40 + x) * 4);
    for (let j = 8; j < 12; j++)
      for (let i = 25; i < 31; i++) img.data.set([255, 255, 255, 255], (j * 40 + i) * 4);
    expect(inkBox(img, { x: 0, y: 0, w: 40, h: 20 }, 2)).toEqual({ x: 25, y: 8, w: 6, h: 4 });
  });

  it('is null for an empty region', () => {
    expect(inkBox(image(20, 20, []), { x: 0, y: 0, w: 20, h: 20 })).toBeNull();
  });

  it("skips a border with `inset`, so a button's edge isn't its glyph", () => {
    const img = image(40, 40, [
      [0, 0, 40, 1],
      [18, 18, 4, 4],
    ]);
    expect(inkBox(img, { x: 0, y: 0, w: 40, h: 40 }, 2)).toEqual({ x: 18, y: 18, w: 4, h: 4 });
  });

  it('ignores faint differences from the background', () => {
    const img = image(10, 10, []);
    img.data.set([250, 250, 250, 255], (5 * 10 + 5) * 4);
    expect(inkBox(img, { x: 0, y: 0, w: 10, h: 10 })).toBeNull();
  });

  it('stays inside the image', () => {
    const img = image(10, 10, [[8, 8, 2, 2]]);
    expect(inkBox(img, { x: -5, y: -5, w: 40, h: 40 })).toEqual({ x: 8, y: 8, w: 2, h: 2 });
  });
});

describe('scaleBox', () => {
  it('scales every side', () => {
    expect(scaleBox({ x: 4, y: 8, w: 12, h: 16 }, 0.25)).toEqual({ x: 1, y: 2, w: 3, h: 4 });
  });
});
