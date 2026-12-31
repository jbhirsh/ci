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
    for (let j = 8; j < 12; j++) for (let i = 25; i < 31; i++) img.data.set([255, 255, 255, 255], (j * 40 + i) * 4);
    expect(inkBox(img, { x: 0, y: 0, w: 40, h: 20 }, 2)).toEqual({ x: 25, y: 8, w: 6, h: 4 });
  });

  it("takes the colour round most of the region's edge as the background, not a corner showing a photo", () => {
    // a dark disc filling all but the region's corners, which show other-colored photo, with a white glyph inside
    const img = image(20, 20, [[0, 0, 20, 20]]);
    for (const [x, y] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [19, 0],
      [18, 0],
      [19, 1],
      [0, 19],
      [19, 19],
    ])
      img.data.set([200, 120, 40, 255], (y * 20 + x) * 4);
    for (let j = 8; j < 12; j++) for (let i = 6; i < 14; i++) img.data.set([255, 255, 255, 255], (j * 20 + i) * 4);
    expect(inkBox(img, { x: 0, y: 0, w: 20, h: 20 })).toEqual({ x: 6, y: 8, w: 8, h: 4 });
  });

  it("leaves out a control's rounded corners that reach inside the inset, where the page shows", () => {
    // a dark fill 40 by 20 whose corners show the white page two pixels in, and a glyph in it
    const img = image(40, 20, [[0, 0, 40, 20]]);
    for (const [x, y] of [
      [1, 1],
      [2, 1],
      [1, 2],
      [38, 18],
      [37, 18],
      [38, 17],
    ])
      img.data.set([255, 255, 255, 255], (y * 40 + x) * 4);
    for (let j = 8; j < 12; j++) for (let i = 25; i < 31; i++) img.data.set([255, 255, 255, 255], (j * 40 + i) * 4);
    expect(inkBox(img, { x: 0, y: 0, w: 40, h: 20 }, 1)).toEqual({ x: 25, y: 8, w: 6, h: 4 });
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

/** Paints one pixel. */
const dot = (img: Image, x: number, y: number, rgb: [number, number, number]) =>
  img.data.set([...rgb, 255], (y * img.width + x) * 4);

describe('inkBox, at its edges', () => {
  it('finds no ink in a region with no pixels in the picture, inset or not', () => {
    const img = image(20, 20, [[5, 5, 4, 4]]);
    for (const region of [
      { x: 30, y: 2, w: 8, h: 8 }, // past the right edge
      { x: 2, y: 30, w: 8, h: 8 }, // past the bottom
      { x: 2, y: 2, w: 0, h: 8 },
      { x: 2, y: 2, w: 8, h: 0 },
    ])
      for (const inset of [0, 2]) expect(inkBox(img, region, inset)).toBeNull();
  });

  it('counts a pixel as ink only past the threshold, summed over the three channels', () => {
    const img = image(10, 10, []);
    dot(img, 2, 2, [215, 215, 215]); // 120 off: not ink
    dot(img, 6, 6, [255, 255, 134]); // 121 off, in blue alone
    expect(inkBox(img, { x: 0, y: 0, w: 10, h: 10 })).toEqual({ x: 6, y: 6, w: 1, h: 1 });
    const red = image(10, 10, []);
    dot(red, 3, 4, [134, 255, 255]);
    expect(inkBox(red, { x: 0, y: 0, w: 10, h: 10 })).toEqual({ x: 3, y: 4, w: 1, h: 1 });
    const green = image(10, 10, []);
    dot(green, 4, 3, [255, 134, 255]);
    expect(inkBox(green, { x: 0, y: 0, w: 10, h: 10 })).toEqual({ x: 4, y: 3, w: 1, h: 1 });
  });

  it('rounds a fractional region outwards, to whole pixels', () => {
    const img = image(20, 20, [
      [2, 2, 1, 1],
      [9, 9, 1, 1],
    ]);
    expect(inkBox(img, { x: 2.6, y: 2.6, w: 6.6, h: 6.6 })).toEqual({ x: 2, y: 2, w: 8, h: 8 });
    expect(inkBox(img, { x: 3.2, y: 3.2, w: 6.2, h: 6.2 })).toEqual({ x: 9, y: 9, w: 1, h: 1 });
  });

  it('is null for a region outside the image', () => {
    const img = image(10, 10, [[0, 0, 10, 10]]);
    expect(inkBox(img, { x: 12, y: 0, w: 5, h: 5 })).toBeNull();
    expect(inkBox(img, { x: 0, y: 12, w: 5, h: 5 })).toBeNull();
    expect(inkBox(img, { x: 2, y: 2, w: 6, h: 6 }, 3)).toBeNull();
  });

  it('takes the background from the middle of the left edge with an inset, not its top', () => {
    // top half dark, bottom half white; a low dark mark. On white, the dark band (no corner's) and mark
    // are ink, not the white half.
    const img = image(20, 20, [
      [0, 0, 20, 9],
      [12, 14, 2, 2],
    ]);
    expect(inkBox(img, { x: 0, y: 0, w: 20, h: 20 }, 1)).toEqual({ x: 1, y: 1, w: 18, h: 15 });
  });

  it("keeps a glyph that touches an inset's edge, as a link with no padding does, and leaves out each corner's page", () => {
    // a dark 60 by 24 control, white page in its corners, inset 2. Words touch the inset's edges away
    // from corners. The left-middle row is the background sample, so those words sit above.
    const img = image(60, 24, [[0, 0, 60, 24]]);
    for (const [x, y] of [
      [2, 2],
      [3, 2],
      [2, 3],
      [57, 2],
      [56, 2],
      [57, 3],
      [2, 21],
      [3, 21],
      [2, 20],
      [57, 21],
      [56, 21],
      [57, 20],
    ])
      dot(img, x, y, [255, 255, 255]);
    const words = (rects: [number, number, number, number][]) => {
      const out = image(60, 24, [[0, 0, 60, 24]]);
      out.data.set(img.data);
      for (const [x, y, w, h] of rects)
        for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) dot(out, i, j, [255, 255, 255]);
      return out;
    };
    const at = (rects: [number, number, number, number][]) => inkBox(words(rects), { x: 0, y: 0, w: 60, h: 24 }, 2);
    expect(at([[20, 8, 20, 8]])).toEqual({ x: 20, y: 8, w: 20, h: 8 });
    expect(at([[20, 2, 20, 8]])).toEqual({ x: 20, y: 2, w: 20, h: 8 });
    expect(at([[20, 14, 20, 8]])).toEqual({ x: 20, y: 14, w: 20, h: 8 });
    expect(at([[2, 5, 10, 4]])).toEqual({ x: 2, y: 5, w: 10, h: 4 });
    expect(at([[48, 9, 10, 6]])).toEqual({ x: 48, y: 9, w: 10, h: 6 });
    // a run reaching just past a corner's reach (a third of the shorter side, 7px) is a glyph's
    expect(
      at([
        [30, 9, 2, 2],
        [9, 2, 1, 1],
      ]),
    ).toEqual({ x: 9, y: 2, w: 23, h: 9 });
    expect(
      at([
        [30, 9, 2, 2],
        [8, 2, 1, 1],
      ]),
    ).toEqual({ x: 30, y: 9, w: 2, h: 2 });
    expect(
      at([
        [30, 9, 2, 2],
        [50, 2, 1, 1],
      ]),
    ).toEqual({ x: 30, y: 2, w: 21, h: 9 });
    expect(
      at([
        [30, 9, 2, 2],
        [51, 2, 1, 1],
      ]),
    ).toEqual({ x: 30, y: 9, w: 2, h: 2 });
    expect(
      at([
        [30, 9, 2, 2],
        [2, 9, 1, 1],
      ]),
    ).toEqual({ x: 2, y: 9, w: 30, h: 2 });
    expect(
      at([
        [30, 9, 2, 2],
        [2, 8, 1, 1],
      ]),
    ).toEqual({ x: 30, y: 9, w: 2, h: 2 });
    expect(
      at([
        [30, 9, 2, 2],
        [2, 14, 1, 1],
      ]),
    ).toEqual({ x: 2, y: 9, w: 30, h: 6 });
    expect(
      at([
        [30, 9, 2, 2],
        [2, 15, 1, 1],
      ]),
    ).toEqual({ x: 30, y: 9, w: 2, h: 2 });
  });

  it("takes the fill from the inset's left edge even where bold words cover most of its edge", () => {
    // a dark fill with a white block of words touching the inset's top and bottom across most of its width
    const img = image(40, 20, [[0, 0, 40, 20]]);
    for (let j = 2; j < 18; j++) for (let i = 6; i < 34; i++) dot(img, i, j, [255, 255, 255]);
    expect(inkBox(img, { x: 0, y: 0, w: 40, h: 20 }, 2)).toEqual({ x: 6, y: 2, w: 28, h: 16 });
  });

  it('takes the first of two colours found as often round the edge, from the top left', () => {
    // the left half of the edge is white, the right half red, a red mark in the white
    const img = image(20, 10, []);
    for (let y = 0; y < 10; y++) for (let x = 10; x < 20; x++) dot(img, x, y, [255, 0, 0]);
    dot(img, 4, 5, [255, 0, 0]);
    expect(inkBox(img, { x: 0, y: 0, w: 20, h: 10 })).toEqual({ x: 4, y: 5, w: 1, h: 1 });
    // the same with the colours swapped: red is found first, and only a white mark in the red is ink
    const swapped = image(20, 10, []);
    for (let y = 0; y < 10; y++) for (let x = 0; x < 10; x++) dot(swapped, x, y, [255, 0, 0]);
    dot(swapped, 5, 5, [255, 255, 255]);
    expect(inkBox(swapped, { x: 0, y: 0, w: 20, h: 10 })).toEqual({ x: 5, y: 5, w: 1, h: 1 });
  });

  it('tells colours apart in every channel when counting the edge', () => {
    // a black region, white mark; top row white, bottom white but one channel. Two colors of 12
    // each lose to black's 20 sides, so black is background.
    for (const c of [0, 1, 2]) {
      const img = image(12, 12, [[0, 0, 12, 12]]);
      const bottom: [number, number, number] = [255, 255, 255];
      bottom[c] = 0;
      for (let x = 0; x < 12; x++) {
        dot(img, x, 0, [255, 255, 255]);
        dot(img, x, 11, bottom);
      }
      dot(img, 6, 5, [255, 255, 255]);
      expect(inkBox(img, { x: 0, y: 0, w: 12, h: 12 })).toEqual({ x: 6, y: 5, w: 1, h: 1 });
    }
  });

  it('counts a one-row and a one-column region once round its edge', () => {
    // a white row with three dark pixels: white is the background either way
    const row = image(10, 1, [[2, 0, 3, 1]]);
    expect(inkBox(row, { x: 0, y: 0, w: 10, h: 1 })).toEqual({ x: 2, y: 0, w: 3, h: 1 });
    const col = image(1, 10, [[0, 2, 1, 3]]);
    expect(inkBox(col, { x: 0, y: 0, w: 1, h: 10 })).toEqual({ x: 0, y: 2, w: 1, h: 3 });
    // a row mostly dark: dark is the background, counted once per pixel
    const dark = image(5, 1, [[0, 0, 3, 1]]);
    expect(inkBox(dark, { x: 0, y: 0, w: 5, h: 1 })).toEqual({ x: 3, y: 0, w: 2, h: 1 });
    const tall = image(1, 5, [[0, 0, 1, 3]]);
    expect(inkBox(tall, { x: 0, y: 0, w: 1, h: 5 })).toEqual({ x: 0, y: 3, w: 1, h: 2 });
  });

  it('counts the left and right edges between the corners, not the corners twice', () => {
    // dark top and bottom rows, white sides: 2*6 dark against 2*4 white, so dark wins
    const img = image(6, 6, [
      [0, 0, 6, 1],
      [0, 5, 6, 1],
    ]);
    expect(inkBox(img, { x: 0, y: 0, w: 6, h: 6 })).toEqual({ x: 0, y: 1, w: 6, h: 4 });
    // dark left and right columns, white top and bottom: the corners are dark, 2*6 dark against 2*4 white
    const sides = image(6, 6, [
      [0, 0, 1, 6],
      [5, 0, 1, 6],
    ]);
    expect(inkBox(sides, { x: 0, y: 0, w: 6, h: 6 })).toEqual({ x: 1, y: 0, w: 4, h: 6 });
    // a region one pixel in from the image's corner reads its own edge, not the image's
    const offset = image(8, 8, [
      [0, 0, 8, 1],
      [0, 0, 1, 8],
      [4, 4, 1, 1],
    ]);
    expect(inkBox(offset, { x: 1, y: 1, w: 7, h: 7 })).toEqual({ x: 4, y: 4, w: 1, h: 1 });
  });

  it('leaves out ink that reaches in from each edge, through any turn', () => {
    // a glyph in the middle, and a hook from each edge that turns back towards it
    const img = image(30, 30, [
      [13, 13, 4, 4],
      [5, 0, 1, 6],
      [1, 5, 5, 1],
      [24, 29, 1, 1],
      [24, 22, 1, 8],
      [24, 22, 5, 1],
      [0, 20, 6, 1],
      [5, 20, 1, 6],
      [29, 9, 1, 1],
      [22, 9, 8, 1],
      [22, 4, 1, 6],
    ]);
    expect(inkBox(img, { x: 0, y: 0, w: 30, h: 30 }, 0)).toEqual({ x: 13, y: 13, w: 4, h: 4 });
  });

  it('keeps ink that touches the edge only at a corner, diagonally', () => {
    const img = image(10, 10, [
      [1, 1, 1, 1],
      [0, 9, 1, 1],
    ]);
    // (1, 1) touches the edge pixel (0, 0)? no: (0, 0) is background, and the corner dot at (0, 9) is edge ink
    expect(inkBox(img, { x: 0, y: 0, w: 10, h: 10 })).toEqual({ x: 1, y: 1, w: 1, h: 1 });
  });

  it('keeps what touches the edge when nothing else is there', () => {
    const img = image(10, 10, [[0, 3, 4, 2]]);
    expect(inkBox(img, { x: 0, y: 0, w: 10, h: 10 })).toEqual({ x: 0, y: 3, w: 4, h: 2 });
    const right = image(10, 10, [[6, 3, 4, 2]]);
    expect(inkBox(right, { x: 0, y: 0, w: 10, h: 10 })).toEqual({ x: 6, y: 3, w: 4, h: 2 });
    const bottom = image(10, 10, [[3, 7, 2, 3]]);
    expect(inkBox(bottom, { x: 0, y: 0, w: 10, h: 10 })).toEqual({ x: 3, y: 7, w: 2, h: 3 });
  });

  it('looks only inside the region, not above, left of, right of or below it', () => {
    const img = image(20, 20, [
      [9, 2, 1, 1],
      [2, 9, 1, 1],
      [15, 9, 1, 1],
      [9, 15, 1, 1],
    ]);
    expect(inkBox(img, { x: 5, y: 5, w: 10, h: 10 })).toBeNull();
    expect(inkBox(img, { x: 5, y: 5, w: 10, h: 10 }, 1)).toBeNull();
  });

  it("keeps an inset off every side, a mark just inside the region's own edge included", () => {
    const img = image(20, 20, [
      [9, 1, 1, 1],
      [1, 9, 1, 1],
      [18, 9, 1, 1],
      [9, 18, 1, 1],
      [9, 9, 2, 2],
    ]);
    expect(inkBox(img, { x: 0, y: 0, w: 20, h: 20 }, 2)).toEqual({ x: 9, y: 9, w: 2, h: 2 });
  });

  it("leaves out ink on a region's right and bottom edges where the region doesn't start at the image's corner", () => {
    const img = image(30, 30, [
      [24, 12, 1, 3],
      [12, 24, 3, 1],
      [15, 15, 2, 2],
    ]);
    expect(inkBox(img, { x: 6, y: 6, w: 19, h: 19 })).toEqual({ x: 15, y: 15, w: 2, h: 2 });
  });

  it('bounds several marks together, each side by its furthest mark', () => {
    const img = image(30, 30, [
      [5, 12, 1, 1],
      [20, 6, 2, 1],
      [11, 22, 1, 3],
      [14, 14, 1, 1],
    ]);
    expect(inkBox(img, { x: 0, y: 0, w: 30, h: 30 })).toEqual({ x: 5, y: 6, w: 17, h: 19 });
    const rev = image(30, 30, [
      [14, 14, 1, 1],
      [11, 22, 1, 3],
      [20, 6, 2, 1],
      [5, 12, 1, 1],
    ]);
    expect(inkBox(rev, { x: 1, y: 1, w: 28, h: 28 })).toEqual({ x: 5, y: 6, w: 17, h: 19 });
  });
});

describe('scaleBox', () => {
  it('scales every side', () => {
    expect(scaleBox({ x: 4, y: 8, w: 12, h: 16 }, 0.25)).toEqual({ x: 1, y: 2, w: 3, h: 4 });
  });
});
