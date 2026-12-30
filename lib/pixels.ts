// Compares screenshots for readme-screenshots and visual-review, with pngjs and
// pixelmatch. These are this repo's `dependencies`, installed by the compare
// actions, so apps list neither.

import { readFileSync } from 'node:fs';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { must } from './must.ts';

export type Image = { width: number; height: number; data: Uint8Array };

export type Pixels = {
  /** decodes a PNG */
  read: (png: Buffer) => Image;
  /** encodes one */
  write: (image: Image) => Buffer;
  /** counts differing pixels, painting them into `out` if given (`diffMask`: only differing ones) */
  match: (
    a: Uint8Array,
    b: Uint8Array,
    out: Uint8Array | null,
    width: number,
    height: number,
    options: { threshold: number; diffMask?: boolean },
  ) => number;
};

/**
 * pixelmatch and pngjs.
 */
export const PIXELS: Pixels = Object.freeze({
  read: (png) => PNG.sync.read(png),
  write: (image) => PNG.sync.write(image as PNG),
  match: pixelmatch,
});

/**
 * Decodes the PNG at `file`, naming it when pngjs can't.
 */
export function readPng(file: string): Image {
  try {
    return PIXELS.read(readFileSync(file));
  } catch (error) {
    throw new Error(`${file} is not a PNG pngjs reads: ${(error as Error).message}`, {
      cause: error,
    });
  }
}

/**
 * Share of differing pixels (threshold 0.1, ignoring anti-aliasing), or 1 if sizes differ (`resized`). `withImage`
 * adds the diff image. A share under `maskBelow` adds a `mask` and size.
 */
export function diff(
  a: Buffer,
  b: Buffer,
  pixels: Pixels,
  { withImage = false, maskBelow = 0 }: { withImage?: boolean; maskBelow?: number } = {},
): {
  ratio: number;
  resized?: true;
  image?: Buffer;
  mask?: Uint8Array;
  width?: number;
  height?: number;
} {
  const before = pixels.read(a);
  const after = pixels.read(b);
  const { width, height } = before;
  if (width !== after.width || height !== after.height || width * height === 0) {
    return { ratio: 1, resized: true };
  }
  const out = withImage ? new Uint8Array(width * height * 4) : null;
  const differing = pixels.match(before.data, after.data, out, width, height, { threshold: 0.1 });
  const ratio = differing / (width * height);
  const result: {
    ratio: number;
    image?: Buffer;
    mask?: Uint8Array;
    width?: number;
    height?: number;
  } = { ratio };
  if (out) result.image = pixels.write({ width, height, data: out });
  if (ratio > 0 && ratio < maskBelow) {
    const painted = new Uint8Array(width * height * 4);
    pixels.match(before.data, after.data, painted, width, height, {
      threshold: 0.1,
      diffMask: true,
    });
    const mask = new Uint8Array(width * height);
    for (let i = 0; i < mask.length; i++) if (must(painted[i * 4 + 3]) > 0) mask[i] = 1;
    result.mask = mask;
    result.width = width;
    result.height = height;
  }
  return result;
}
