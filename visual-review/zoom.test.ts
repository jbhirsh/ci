import { describe, expect, it } from 'vitest';
import {
  crop,
  enlarge,
  lookAt,
  outlined,
  padded,
  places,
  scaleFor,
  sideBySide,
  zoomWidth,
} from './zoom.ts';

/**
 * A mask `w`×`h` with these pixels set.
 */
function mask(w: number, h: number, set: [number, number][]) {
  const m = new Uint8Array(w * h);
  for (const [x, y] of set) m[y * w + x] = 1;
  return m;
}

describe('places', () => {
  it('finds none in an empty mask', () => {
    expect(places(new Uint8Array(100), 10, 10)).toEqual([]);
  });

  it('joins pixels near each other and splits those far apart, largest first', () => {
    const m = mask(200, 100, [
      [10, 10],
      [13, 12],
      [14, 14],
      [150, 80],
    ]);
    expect(places(m, 200, 100)).toEqual([
      { x: 10, y: 10, w: 5, h: 5 },
      { x: 150, y: 80, w: 1, h: 1 },
    ]);
  });

  it('outlines at most five places', () => {
    const set = Array.from({ length: 9 }, (_, i) => [i * 30, 5]) as [number, number][];
    expect(places(mask(300, 20, set), 300, 20)).toHaveLength(5);
  });

  /** The places in a `w`×`h` shot with these pixels set, each written "x,y". */
  const placesOf = (w: number, h: number, ...set: string[]) =>
    places(
      mask(
        w,
        h,
        set.map((p) => p.split(',').map(Number) as [number, number]),
      ),
      w,
      h,
    );

  // The cells are 8 pixels a side: pixels in cells that touch at a side or
  // a corner are one place, wherever the cells' pixels are in them.
  it('joins cells that touch beside, below and at a corner', () => {
    // Cells (0, 0) and (1, 0): side by side.
    expect(placesOf(40, 40, '7,0', '8,0')).toEqual([{ x: 7, y: 0, w: 2, h: 1 }]);
    // Cells (1, 0) and (0, 1): a corner, down and to the left.
    expect(placesOf(40, 40, '8,0', '7,8')).toEqual([{ x: 7, y: 0, w: 2, h: 9 }]);
    // Cells (0, 0) and (0, 1): one under the other.
    expect(placesOf(40, 40, '3,7', '3,8')).toEqual([{ x: 3, y: 7, w: 1, h: 2 }]);
    // Cells (0, 0), (1, 1) and (2, 0): the third reached only back up from the second.
    expect(placesOf(24, 16, '0,0', '8,8', '16,0')).toEqual([{ x: 0, y: 0, w: 17, h: 9 }]);
  });

  it("never joins cells across the shot's left or right edge", () => {
    // 20 pixels wide is three cells a row, numbered on across the rows: the
    // cell right of (2, 0) would be (0, 1), and the one down and to the left
    // of (0, 0) would be (2, 0), were the edges not checked.
    expect(placesOf(20, 16, '19,0', '0,8')).toEqual([
      { x: 19, y: 0, w: 1, h: 1 },
      { x: 0, y: 8, w: 1, h: 1 },
    ]);
    expect(placesOf(20, 16, '0,0', '19,0')).toEqual([
      { x: 0, y: 0, w: 1, h: 1 },
      { x: 19, y: 0, w: 1, h: 1 },
    ]);
  });

  it('counts each pixel of a place once, however many cells it spans', () => {
    // Two pixels in two cells against three in one: the three come first.
    expect(placesOf(16, 40, '0,0', '8,0', '0,30', '1,30', '2,30')).toEqual([
      { x: 0, y: 30, w: 3, h: 1 },
      { x: 0, y: 0, w: 9, h: 1 },
    ]);
  });

  it('puts the most pixels first, then the highest, then the leftmost', () => {
    // A one-pixel place, then a two-pixel one lower down: the larger first.
    expect(placesOf(40, 40, '0,0', '30,30', '31,30')).toEqual([
      { x: 30, y: 30, w: 2, h: 1 },
      { x: 0, y: 0, w: 1, h: 1 },
    ]);
    // Three one-pixel places, none at the top: the highest first.
    expect(placesOf(40, 60, '5,50', '20,30', '35,10')).toEqual([
      { x: 35, y: 10, w: 1, h: 1 },
      { x: 20, y: 30, w: 1, h: 1 },
      { x: 5, y: 50, w: 1, h: 1 },
    ]);
    // Five pixels each, both from the top row: the one reaching further
    // left comes first, though the other's top pixel is the first found.
    const narrow = ['16,0', '17,0', '18,0', '19,0', '20,0'];
    const slanted = ['40,0', '32,8', '24,16', '16,24', '8,32'];
    expect(placesOf(48, 40, ...narrow, ...slanted)).toEqual([
      { x: 8, y: 0, w: 33, h: 33 },
      { x: 16, y: 0, w: 5, h: 1 },
    ]);
    // The same a row down, so their tops are equal but not 0.
    const down = (p: string) => p.replace(/\d+$/, (y) => String(Number(y) + 1));
    expect(placesOf(48, 41, ...narrow.map(down), ...slanted.map(down))).toEqual([
      { x: 8, y: 1, w: 33, h: 33 },
      { x: 16, y: 1, w: 5, h: 1 },
    ]);
  });
});

describe('padded and scaleFor', () => {
  it('pads a place, grows it to the least side and keeps it inside the shot', () => {
    expect(padded({ x: 50, y: 50, w: 4, h: 4 }, 400, 400)).toEqual({ x: 37, y: 37, w: 30, h: 30 });
    expect(padded({ x: 0, y: 0, w: 4, h: 4 }, 400, 400)).toEqual({ x: 0, y: 0, w: 30, h: 30 });
    expect(padded({ x: 396, y: 396, w: 4, h: 4 }, 400, 400)).toEqual({
      x: 370,
      y: 370,
      w: 30,
      h: 30,
    });
    expect(padded({ x: 1, y: 1, w: 3, h: 3 }, 20, 10)).toEqual({ x: 0, y: 0, w: 20, h: 10 });
  });

  it('pads a place already over the least side by 8 pixels each way, centred', () => {
    expect(padded({ x: 100, y: 100, w: 40, h: 50 }, 400, 400)).toEqual({
      x: 92,
      y: 92,
      w: 56,
      h: 66,
    });
  });

  it('scales by a whole number that fits 220 pixels', () => {
    expect(scaleFor({ x: 0, y: 0, w: 30, h: 30 })).toBe(7);
    expect(scaleFor({ x: 0, y: 0, w: 100, h: 20 })).toBe(2);
    expect(scaleFor({ x: 0, y: 0, w: 400, h: 20 })).toBe(1);
  });
});

describe('lookAt', () => {
  it('plans the zoom of the largest place, and calls a place over 64 pixels large', () => {
    const small = lookAt(mask(200, 100, [[10, 10]]), 200, 100);
    expect(small).toMatchObject({ large: false, scale: 7, width: 200, height: 100 });
    const wide = lookAt(
      mask(
        200,
        100,
        [
          [10, 10],
          [80, 10],
        ].flatMap(([x, y]) => Array.from({ length: 70 }, (_, i) => [x + i, y])),
      ),
      200,
      100,
    );
    expect(wide?.large).toBe(true);
    expect(lookAt(new Uint8Array(10), 5, 2)).toBeNull();
  });

  it('calls a place large only past 64 pixels, wide or high', () => {
    /** A look at a line of `n` pixels from (10, 10), across or down. */
    const line = (n: number, down: boolean) =>
      lookAt(
        mask(
          100,
          100,
          Array.from({ length: n }, (_, i) => (down ? [10, 10 + i] : [10 + i, 10])),
        ),
        100,
        100,
      )?.large;
    expect([line(64, false), line(65, false), line(64, true), line(65, true)]).toEqual([
      false,
      true,
      false,
      true,
    ]);
  });
});

describe('pictures', () => {
  /** A 4×2 image whose pixel i is [i, 0, 0, 255]. */
  const image = {
    width: 4,
    height: 2,
    data: Uint8Array.from(Array.from({ length: 8 }, (_, i) => [i, 0, 0, 255]).flat()),
  };

  it('crops a box and enlarges by whole pixels', () => {
    const c = crop(image, { x: 1, y: 1, w: 2, h: 1 });
    expect([c.width, c.height, [...c.data]]).toEqual([2, 1, [5, 0, 0, 255, 6, 0, 0, 255]]);
    const e = enlarge(c, 2);
    expect([e.width, e.height]).toEqual([4, 2]);
    expect([...e.data.subarray(0, 8)]).toEqual([5, 0, 0, 255, 5, 0, 0, 255]);
  });

  it('shrinks a wide screen to the thumbnail and draws red around a place', () => {
    const wide = { width: 400, height: 40, data: new Uint8Array(400 * 40 * 4).fill(255) };
    const out = outlined(wide, [{ x: 100, y: 10, w: 20, h: 10 }]);
    expect([out.width, out.height]).toEqual([160, 16]);
    const reds = [...Array(out.width * out.height).keys()].filter((i) => out.data[i * 4] === 220);
    expect(reds.length).toBeGreaterThan(10);
    expect(outlined(image, []).width).toBe(4);
  });
});

/** An image `w`×`h` whose pixel (x, y) is [x, y, 7, 255], so each says where it came from. */
function grid(w: number, h: number) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) data.set([x, y, 7, 255], (y * w + x) * 4);
  }
  return { width: w, height: h, data };
}

/** The pixels of an image, as [r, g, b, a] rows. */
function rows(image: { width: number; height: number; data: Uint8Array }) {
  return Array.from({ length: image.height }, (_, y) =>
    Array.from({ length: image.width }, (_, x) => [
      ...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4),
    ]),
  );
}

/**
 * An outlined picture as text: `R` for the outline's red, `.` for the
 * screen's pixel at (x, y) times `step` (the thumbnail's own scale), `?` for
 * anything else.
 */
function drawing(out: { width: number; height: number; data: Uint8Array }, step: number) {
  return rows(out).map((row, y) =>
    row
      .map((p, x) =>
        p.join() === '220,38,38,255'
          ? 'R'
          : p.join() === `${x * step},${y * step},7,255`
            ? '.'
            : '?',
      )
      .join(''),
  );
}

describe('pictures, pixel by pixel', () => {
  it('crops each row of the box', () => {
    expect(rows(crop(grid(4, 3), { x: 1, y: 1, w: 2, h: 2 }))).toEqual([
      [
        [1, 1, 7, 255],
        [2, 1, 7, 255],
      ],
      [
        [1, 2, 7, 255],
        [2, 2, 7, 255],
      ],
    ]);
  });

  it('enlarges each pixel into a square', () => {
    const [a, b, c, d] = [
      [0, 0, 7, 255],
      [1, 0, 7, 255],
      [0, 1, 7, 255],
      [1, 1, 7, 255],
    ];
    expect(rows(enlarge(grid(2, 2), 2))).toEqual([
      [a, a, b, b],
      [a, a, b, b],
      [c, c, d, d],
      [c, c, d, d],
    ]);
  });

  it('outlines a place one pixel out from it, keeping the rest of the screen', () => {
    expect(drawing(outlined(grid(10, 8), [{ x: 4, y: 3, w: 2, h: 2 }]), 1)).toEqual([
      '..........',
      '..RRRRRR..',
      '..R....R..',
      '..R....R..',
      '..R....R..',
      '..R....R..',
      '..RRRRRR..',
      '..........',
    ]);
  });

  it('draws only the part of an outline inside the screen, at every edge', () => {
    expect(drawing(outlined(grid(6, 4), [{ x: 0, y: 0, w: 1, h: 1 }]), 1)).toEqual([
      '..R...',
      '..R...',
      'RRR...',
      '......',
    ]);
    expect(drawing(outlined(grid(6, 4), [{ x: 4, y: 2, w: 2, h: 2 }]), 1)).toEqual([
      '..RRRR',
      '..R...',
      '..R...',
      '..R...',
    ]);
  });

  it('shrinks the screen and its outline by the same scale', () => {
    // 16 pixels into 8: each thumbnail pixel is the screen's at twice its place.
    expect(drawing(outlined(grid(16, 16), [{ x: 6, y: 4, w: 2, h: 2 }], 8), 2)).toEqual([
      '........',
      '..RRRR..',
      '..R..R..',
      '..R..R..',
      '..RRRR..',
      '........',
      '........',
      '........',
    ]);
  });

  it('lines patches of different heights up at the top, white around them', () => {
    const white = [255, 255, 255, 255];
    const dot = { width: 1, height: 1, data: Uint8Array.from([9, 9, 9, 255]) };
    expect(rows(sideBySide([grid(2, 2), dot]))).toEqual([
      [[0, 0, 7, 255], [1, 0, 7, 255], ...Array(6).fill(white), [9, 9, 9, 255]],
      [[0, 1, 7, 255], [1, 1, 7, 255], ...Array(7).fill(white)],
    ]);
  });
});

describe('the zoom picture', () => {
  it('puts the three patches side by side, 6 pixels apart, and says its width', () => {
    const patch = { width: 2, height: 1, data: Uint8Array.from([1, 2, 3, 255, 4, 5, 6, 255]) };
    const out = sideBySide([patch, patch, patch]);
    expect([out.width, out.height]).toEqual([6 + 12, 1]);
    expect([...out.data.subarray(0, 4)]).toEqual([1, 2, 3, 255]);
    expect([...out.data.subarray(8, 12)]).toEqual([255, 255, 255, 255]);
    const look = lookAt(mask(200, 100, [[10, 10]]), 200, 100) as NonNullable<
      ReturnType<typeof lookAt>
    >;
    expect(zoomWidth(look)).toBe(3 * 30 * 7 + 12);
    expect(look.zoom.w * look.scale).toBeLessThanOrEqual(220);
  });
});
