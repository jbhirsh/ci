// A picture the lint wrote that shows nothing (ci#250): a screenshot cut from a place the page
// never drew (a scope off the page, images that never loaded) is one flat colour, and a review
// page showing it is a grey box beside a real screen. Found by the share of pixels that are the
// most common colour, so a page with a few words on it still counts as drawn.

import type { Image } from '../../lib/pixels.ts';
import { readPng } from './png.ts';

/** The share of one colour above which a picture is a placeholder, not a screen. */
export const BLANK_SHARE = 0.995;

/**
 * Whether a PNG is (almost) all one colour.
 *
 * @param png the picture's bytes; bytes that are not a PNG are not judged
 * @returns the share of the most common colour, or null when it can't be read
 */
export function flatShare(png: Buffer): number | null {
  let img: Image;
  try {
    img = readPng(png);
  } catch {
    return null;
  }
  const counts = new Map<number, number>();
  const px = img.data;
  for (let i = 0; i < px.length; i += 4) {
    const key = ((px[i] << 24) | (px[i + 1] << 16) | (px[i + 2] << 8) | px[i + 3]) >>> 0;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const total = px.length / 4;
  // a loop, not Math.max(...counts.values()): a photograph holds millions of colours, and a spread that wide overflows the stack
  let most = 0;
  for (const n of counts.values()) most = Math.max(most, n);
  return total === 0 ? null : most / total;
}

/** Throws when the picture is a flat placeholder. */
export function mustShowSomething(png: Buffer, what: string): void {
  const share = flatShare(png) ?? 0; // bytes that are not a PNG are not judged
  if (share >= BLANK_SHARE)
    throw new Error(
      `the ${what} picture is blank (${Math.round(share * 1000) / 10}% one colour): the screenshot was cut from a place the page did not draw, so check the url, the scope and that the page's images loaded`,
    );
}
