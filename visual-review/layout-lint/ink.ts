// Finds a glyph's own pixels: rows and columns with anything but background. Boxes include unfilled
// ascender and descender space. The keywords thread's labels were within 0.5px by box, yet looked
// 1.5px off.

import type { Image } from '../../lib/pixels.ts';
import type { Box } from './types.ts';

/** How far, summed over R, G and B, a pixel differs from the background to count as ink. */
const THRESHOLD = 120;

/**
 * The ink's bounding box in `region`, image pixels, or null if all background. Regions keep a margin
 * round the glyph.
 *
 * @param image screenshot
 * @param region where to look
 * @param inset skipped on every side, excluding button borders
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
  // background is the edge's commonest color, since round fill corners show a photo behind. With an
  // inset, it is the left-middle pixel, inside the control's rounded fill.
  const o =
    inset > 0
      ? at(x0, Math.floor(y0 + h / 2))
      : edgeColour(
          image,
          edgeKeys(w, h, edge).map((k) => at(x0 + (k % w), y0 + Math.floor(k / w))),
        );
  const [br, bg, bb] = [image.data[o], image.data[o + 1], image.data[o + 2]];
  const ink = inkMask(image, x0, y0, w, h, br, bg, bb);
  // ink reaching in from the edge (photo or page in rounded corners) isn't glyph, so drop it unless
  // all. Inside an inset, a link's glyph may touch the edge: drop only what lies wholly in corners.
  const corner = inset > 0 ? Math.ceil(Math.min(w, h) / 3) : Infinity;
  const inner = withoutEdge(ink, w, h, edge, corner);
  return boundsOf(inner.includes(1) ? inner : ink, w, x0, y0);
}

// These visit millions of pixels on long 4x pages, so they use typed arrays. Offset arrays or
// tuples per pixel took most of a page lint's time.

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
 * The ink mask minus edge-touching connected runs lying within `corner` pixels of a corner. Runs are
 * found on a copy with a clear border, so steps off a row need no guard.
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
