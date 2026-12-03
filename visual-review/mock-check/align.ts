// Lines a mockup's picture up with the finished screen's and says where they differ
// (ci#243): both are cut to the same width, the shorter is padded at the bottom with
// a colour that always counts as different, and pixelmatch's verdict is counted for
// each pixel row, so a caller can ask about any box or 48px band of the screen.
//
// It never rescales: a pair of different widths is a different capture, and every band
// of it would differ for no reason an agent could fix by editing the checklist.

import type { Image, Pixels } from '../../lib/pixels.ts';

/** The height of one band of the screen, in pixels. */
export const BAND = 48;
/** Magenta, opaque: padding no screenshot is expected to contain. */
const PADDING = [255, 0, 255, 255];

/** What a pair's comparison found. */
export type Aligned = {
  width: number;
  /** the taller of the two */
  height: number;
  mockHeight: number;
  buildHeight: number;
  /** how many pixels differ in each pixel row */
  rows: number[];
  /** the diff, mock and build side by side, as one image */
  sheet: Image;
};

/** `image` padded at the bottom to `height` rows. */
function padded(image: Image, height: number) {
  const data = new Uint8Array(image.width * height * 4);
  data.set(image.data);
  for (let i = image.width * image.height; i < image.width * height; i++) data.set(PADDING, i * 4);
  return data;
}

/**
 * Compares a mock with a build.
 *
 * @throws {Error} when the widths differ, naming both
 */
export function align(mock: Image, build: Image, pixels: Pixels): Aligned {
  if (mock.width !== build.width) {
    throw new Error(
      `the mock is ${mock.width}px wide and the build ${build.width}px: capture both at the same width (402px for a phone) instead of rescaling one`,
    );
  }
  const { width } = mock;
  const height = Math.max(mock.height, build.height);
  const a = padded(mock, height);
  const b = padded(build, height);
  const painted = new Uint8Array(width * height * 4);
  pixels.match(a, b, painted, width, height, { threshold: 0.1, diffMask: true });
  const rows = Array.from({ length: height }, (_, y) => {
    let n = 0;
    for (let x = 0; x < width; x++) if (painted[(y * width + x) * 4 + 3] > 0) n++;
    return n;
  });
  // mock | diff | build, with an 8px white gap
  const gap = 8;
  const sheetWidth = width * 3 + gap * 2;
  const data = new Uint8Array(sheetWidth * height * 4).fill(255);
  const put = (from: Uint8Array, left: number, over: boolean) => {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const s = (y * width + x) * 4;
        const d = (y * sheetWidth + left + x) * 4;
        if (over && from[s + 3] === 0) continue;
        data.set(from.subarray(s, s + 4), d);
      }
    }
  };
  put(a, 0, false);
  put(a, width + gap, false);
  put(painted, width + gap, true);
  put(b, (width + gap) * 2, false);
  return {
    width,
    height,
    mockHeight: mock.height,
    buildHeight: build.height,
    rows,
    sheet: { width: sheetWidth, height, data },
  };
}

/**
 * The share of the pixels in rows `y` to `y + h` that differ.
 */
export function share(rows: readonly number[], width: number, y: number, h: number) {
  const from = Math.max(0, Math.floor(y));
  const to = Math.min(rows.length, Math.ceil(y + h));
  if (to <= from) return 0;
  let n = 0;
  for (let r = from; r < to; r++) n += rows[r];
  return n / ((to - from) * width);
}
