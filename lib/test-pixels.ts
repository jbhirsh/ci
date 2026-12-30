// PNGs for screenshot tests (lib/pixels.ts's users): real ones and readable
// stand-ins.

import { PNG } from 'pngjs';
import type { Image, Pixels } from './pixels.ts';

/**
 * Encodes `image` as a real PNG with no row filter, for tests. pngjs otherwise tries all five
 * filters on every row, which takes longer than most tests' own work.
 */
export const quickPng = (image: Image): Buffer => PNG.sync.write(image as PNG, { filterType: 0, deflateLevel: 1 });

/**
 * A real PNG `width`×`height`, white with its first `marked` pixels black.
 */
export function testPng(width = 10, height = 10, marked = 0): Buffer {
  const data = new Uint8Array(width * height * 4).fill(255);
  for (let i = 0; i < marked; i++) data.fill(0, i * 4, i * 4 + 3);
  return quickPng({ width, height, data });
}

/** Stand-in pixels: JSON `{w, h, px}` (fakePng); `match` counts and marks differing positions. */
export const fakePixels: Pixels = {
  read: (png) => {
    const { w, h, px } = JSON.parse(png.toString()) as { w: number; h: number; px: number[] };
    return { width: w, height: h, data: Uint8Array.from(px) };
  },
  write: (image) => Buffer.from(JSON.stringify({ w: image.width, h: image.height, px: [...image.data] })),
  match: (a, b, out) =>
    Array.from(a).reduce((n, v, i) => {
      if (v === b[i]) return n;
      if (out) out[i] = 1;
      return n + 1;
    }, 0),
};

/** A stand-in PNG for fakePixels, `width`×`height`, its first `marked` pixels set. */
export function fakePng(width = 10, height = 10, marked = 0) {
  return Buffer.from(
    JSON.stringify({
      w: width,
      h: height,
      px: Array.from({ length: width * height }, (_, i) => (i < marked ? 1 : 0)),
    }),
  );
}
