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
  const x1 = Math.min(image.width, Math.ceil(region.x + region.w - inset));
  const y1 = Math.min(image.height, Math.ceil(region.y + region.h - inset));
  const at = (x: number, y: number) => (y * image.width + x) * 4;
  // the background is the corner pixel, or with an inset (a control's own fill, whose rounded corner
  // is outside the fill) the pixel at the middle of the left edge
  const o = inset > 0 ? at(x0, Math.min(y1 - 1, Math.floor((y0 + y1) / 2))) : at(x0, y0);
  const [br, bg, bb] = [image.data[o], image.data[o + 1], image.data[o + 2]];
  let left = Infinity;
  let right = -1;
  let top = Infinity;
  let bottom = -1;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = at(x, y);
      const diff =
        Math.abs(image.data[i] - br) +
        Math.abs(image.data[i + 1] - bg) +
        Math.abs(image.data[i + 2] - bb);
      if (diff <= THRESHOLD) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < 0) return null;
  return { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

/** Scales a box by `k` (device pixels to CSS pixels is 1/4 on a 4x capture). */
export const scaleBox = (b: Box, k: number): Box => ({
  x: b.x * k,
  y: b.y * k,
  w: b.w * k,
  h: b.h * k,
});
