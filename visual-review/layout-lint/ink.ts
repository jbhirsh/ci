// Finds a glyph's own pixels: rows and columns with anything but background. Boxes include unfilled
// ascender and descender space. The keywords thread's labels were within 0.5px by box, yet looked
// 1.5px off.

import type { Image } from '../../lib/pixels.ts';
import type { Box } from './types.ts';
import { must } from '../../lib/must.ts';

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
  // An element with no area in the picture has no pixel to take a background from.
  if (!w || !h) return null;
  const at = (x: number, y: number) => (y * image.width + x) * 4;
  const edge = edgeKeys(w, h);
  // background is the edge's commonest color, since round fill corners show a photo behind. With an
  // inset, it is the left-middle pixel, inside the control's rounded fill.
  const o =
    inset > 0
      ? at(x0, Math.floor(y0 + h / 2))
      : edgeColour(
          image,
          edge.map((k) => at(x0 + (k % w), y0 + Math.floor(k / w))),
        );
  const [br, bg, bb] = [image.data[o], image.data[o + 1], image.data[o + 2]];
  const ink = inkMask(image, { x0, y0, w, h }, [must(br), must(bg), must(bb)]);
  // ink reaching in from the edge (photo or page in rounded corners) isn't glyph, so drop it unless
  // all. Inside an inset, a link's glyph may touch the edge: drop only what lies wholly in corners.
  const corner = inset > 0 ? Math.ceil(Math.min(w, h) / 3) : Infinity;
  const inner = withoutEdge(ink, w, h, edge, corner);
  return boundsOf(inner, w, h, x0, y0) ?? boundsOf(ink, w, h, x0, y0);
}

// These visit millions of pixels on long 4x pages, so they are plain loops over typed arrays. A
// callback a pixel, with a division in it to find its row, took most of a capture's time.

/** 1 for each pixel of the region that differs enough from the background, row by row. */
function inkMask(
  image: Image,
  { x0, y0, w, h }: { x0: number; y0: number; w: number; h: number },
  [br, bg, bb]: [number, number, number],
) {
  const { data } = image;
  const ink = new Uint8Array(w * h);
  for (let y = 0, k = 0; y < h; y++) {
    let i = ((y0 + y) * image.width + x0) * 4;
    for (const end = k + w; k < end; k++, i += 4)
      if (
        Math.abs(must(data[i]) - br) + Math.abs(must(data[i + 1]) - bg) + Math.abs(must(data[i + 2]) - bb) >
        THRESHOLD
      )
        ink[k] = 1;
  }
  return ink;
}

/** The keys (row by row from the top left) of a region's outermost pixels, in order. */
function edgeKeys(w: number, h: number): number[] {
  const keys: number[] = [];
  for (let y = 0; y < h; y++) {
    // a middle row has only its two ends on the edge
    const step = y === 0 || y === h - 1 ? 1 : Math.max(1, w - 1);
    for (let x = 0; x < w; x += step) keys.push(y * w + x);
  }
  return keys;
}

/**
 * The ink mask minus edge-touching connected runs lying within `corner` pixels of a corner. Runs are
 * found on a copy with a clear border, so steps off a row need no guard.
 */
function withoutEdge(ink: Uint8Array, w: number, h: number, edge: number[], corner: number): Uint8Array {
  const W = w + 2;
  const grid = new Uint8Array(W * (h + 2));
  for (let y = 0; y < h; y++) grid.set(ink.subarray(y * w, (y + 1) * w), (y + 1) * W + 1);
  const inCorner = (q: number) => {
    const x = (q % W) - 1;
    const y = Math.floor(q / W) - 1;
    return (x < corner || x >= w - corner) && (y < corner || y >= h - corner);
  };
  const out = Uint8Array.from(ink);
  for (const k of edge) {
    const start = (Math.floor(k / w) + 1) * W + (k % w) + 1;
    if (grid[start] !== 1) continue;
    // the run so far, which is also the list of pixels still to look round
    const run = [start];
    grid[start] = 2;
    const step = (n: number) => {
      if (grid[n] !== 1) return;
      grid[n] = 2;
      run.push(n);
    };
    for (const q of run) {
      step(q - 1);
      step(q + 1);
      step(q - W);
      step(q + W);
    }
    if (run.every(inCorner)) for (const q of run) out[(Math.floor(q / W) - 1) * w + (q % W) - 1] = 0;
  }
  return out;
}

/** The bounding box of a mask's set pixels, in the image's pixels, or null when none is set. */
function boundsOf(mask: Uint8Array, w: number, h: number, x0: number, y0: number): Box | null {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (let y = 0; y < h; y++) {
    const row = mask.subarray(y * w, (y + 1) * w);
    const first = row.indexOf(1);
    if (first < 0) continue;
    left = Math.min(left, first);
    right = Math.max(right, row.lastIndexOf(1));
    top = Math.min(top, y);
    bottom = y;
  }
  if (left === Infinity) return null;
  return { x: x0 + left, y: y0 + top, w: right - left + 1, h: bottom - top + 1 };
}

/** The offset of a pixel of the colour found most often among `offsets` (the first such). */
function edgeColour(image: Image, offsets: number[]): number {
  const counts = new Map<number, { n: number; o: number }>();
  for (const o of offsets) {
    const key = (must(image.data[o]) << 16) | (must(image.data[o + 1]) << 8) | must(image.data[o + 2]);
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
