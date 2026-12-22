// Finds a glyph's own pixels on a screenshot: the rows and columns that hold anything other than
// the background. Centring is judged on these, not on an element's box, which includes the
// ascender and descender space a glyph never fills (the keywords thread's labels were within 0.5px
// by box and still 1.5px off to the eye).

import type { Image } from '../../lib/pixels.ts';
import type { Box } from './types.ts';

/** How far, summed over R, G and B, a pixel differs from the background to count as ink. */
const THRESHOLD = 120;

/**
 * The bounding box of the ink inside `region`, in the image's own pixels, or null when the region
 * is all background. The background is the region's top left pixel (the middle of its left
 * edge with an inset), which is never ink: a region is cut with a margin round the glyph.
 *
 * @param image the screenshot
 * @param region where to look, in the image's pixels
 * @param inset skipped on every side, to keep a button's own border out of the glyph
 */
export function inkBox(image: Image, region: Box, inset = 0): Box | null {
  const x0 = Math.max(0, Math.floor(region.x + inset));
  const y0 = Math.max(0, Math.floor(region.y + inset));
  const w = Math.max(0, Math.min(image.width, Math.ceil(region.x + region.w - inset)) - x0);
  const h = Math.max(0, Math.min(image.height, Math.ceil(region.y + region.h - inset)) - y0);
  const at = (x: number, y: number) => (y * image.width + x) * 4;
  // the region's pixels, row by row: k is (k % w, k / w) from its top left
  const edge = (k: number) => {
    const x = k % w;
    const y = Math.floor(k / w);
    return x === 0 || y === 0 || x === w - 1 || y === h - 1;
  };
  // the background is the colour round the region's edge most often (a round fill's corners show what
  // is behind the fill, a photo, and are a few pixels of the edge), or with an inset (a control's own
  // fill, whose rounded corner is outside the fill) the pixel at the middle of the left edge
  const o =
    inset > 0
      ? at(x0, Math.floor(y0 + h / 2))
      : edgeColour(
          image,
          edgeKeys(w, h, edge).map((k) => at(x0 + (k % w), y0 + Math.floor(k / w))),
        );
  const [br, bg, bb] = [image.data[o], image.data[o + 1], image.data[o + 2]];
  const ink = inkMask(image, x0, y0, w, h, br, bg, bb);
  // what reaches in from the region's edge (a photo in a round fill's corners, or the page in a
  // control's rounded corners inside the inset) is not the glyph, which the margin keeps off the edge:
  // it is left out, unless it is all there is. Inside an inset the glyph may touch the edge (a link
  // with no padding): there only what lies wholly in the corners, where a rounded corner shows, goes
  const corner = inset > 0 ? Math.ceil(Math.min(w, h) / 3) : Infinity;
  const inner = withoutEdge(ink, w, h, edge, corner);
  return boundsOf(inner.includes(1) ? inner : ink, w, x0, y0);
}

// These visit every pixel of every item on a 4x picture, millions on a long page, so they fill and
// walk typed arrays: an array of offsets or a tuple a pixel made them most of a page lint's time.

/** 1 for each pixel of the region that differs enough from the background, row by row. */
function inkMask(image: Image, x0: number, y0: number, w: number, h: number, br: number, bg: number, bb: number) {
  const { data } = image;
  const ink = new Uint8Array(w * h);
  ink.forEach((_, k) => {
    const i = ((y0 + Math.floor(k / w)) * image.width + x0 + (k % w)) * 4;
    if (Math.abs(data[i] - br) + Math.abs(data[i + 1] - bg) + Math.abs(data[i + 2] - bb) > THRESHOLD) ink[k] = 1;
  });
  return ink;
}

/** The keys (row by row from the top left) of a region's outermost pixels, in order. */
function edgeKeys(w: number, h: number, edge: (k: number) => boolean): number[] {
  const keys: number[] = [];
  new Uint8Array(w * h).forEach((_, k) => {
    if (edge(k)) keys.push(k);
  });
  return keys;
}

/**
 * The ink mask without each run of ink pixels side by side that touches the region's edge and lies
 * wholly within `corner` pixels of a corner, both ways. The runs are found on a copy of the mask with
 * a clear pixel all round it, so a step off a row's end lands on clear ground: no step needs a guard.
 */
function withoutEdge(ink: Uint8Array, w: number, h: number, edge: (k: number) => boolean, corner: number): Uint8Array {
  const W = w + 2;
  const padded = (k: number) => (Math.floor(k / w) + 1) * W + (k % w) + 1;
  const grid = new Uint8Array(W * (h + 2));
  ink.forEach((v, k) => {
    grid[padded(k)] = v;
  });
  const inCorner = (q: number) => {
    const x = (q % W) - 1;
    const y = Math.floor(q / W) - 1;
    return (x < corner || x >= w - corner) && (y < corner || y >= h - corner);
  };
  const out = Uint8Array.from(ink);
  for (const start of edgeKeys(w, h, edge).map(padded)) {
    if (grid[start] !== 1) continue;
    const run: number[] = [];
    const stack = [start];
    grid[start] = 2;
    for (let q = stack.pop(); q !== undefined; q = stack.pop()) {
      run.push(q);
      for (const n of [q - 1, q + 1, q - W, q + W]) {
        if (grid[n] !== 1) continue;
        grid[n] = 2;
        stack.push(n);
      }
    }
    if (run.every(inCorner)) for (const q of run) out[(Math.floor(q / W) - 1) * w + (q % W) - 1] = 0;
  }
  return out;
}

/** The bounding box of a mask's set pixels, in the image's pixels, or null when none is set. */
function boundsOf(mask: Uint8Array, w: number, x0: number, y0: number): Box | null {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  // a loop rather than Math.min(...xs): a region a whole screen wide holds millions of pixels
  mask.forEach((v, k) => {
    if (v !== 1) return;
    left = Math.min(left, k % w);
    right = Math.max(right, k % w);
    top = Math.min(top, Math.floor(k / w));
    bottom = Math.max(bottom, Math.floor(k / w));
  });
  if (left === Infinity) return null;
  return { x: x0 + left, y: y0 + top, w: right - left + 1, h: bottom - top + 1 };
}

/** The offset of a pixel of the colour found most often among `offsets` (the first such). */
function edgeColour(image: Image, offsets: number[]): number {
  const counts = new Map<number, { n: number; o: number }>();
  for (const o of offsets) {
    const key = (image.data[o] << 16) | (image.data[o + 1] << 8) | image.data[o + 2];
    const c = counts.get(key);
    if (c) c.n++;
    else counts.set(key, { n: 1, o });
  }
  let best = { n: 0, o: 0 };
  for (const c of counts.values()) if (c.n > best.n) best = c;
  return best.o;
}

/** Scales a box by `k` (device pixels to CSS pixels is 1/4 on a 4x capture). */
export const scaleBox = (b: Box, k: number): Box => ({
  x: b.x * k,
  y: b.y * k,
  w: b.w * k,
  h: b.h * k,
});
