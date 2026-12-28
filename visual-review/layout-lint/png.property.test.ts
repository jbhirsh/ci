import * as fc from 'fast-check';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { parts } from '../../lib/test-parts.ts';
import { PIXELS } from '../../lib/pixels.ts';
import type { Image } from '../../lib/pixels.ts';
import { readPng } from './png.ts';

/** A picture's size and pixels, whatever else a decoder hangs on it. */
const pixels = (i: Image) => ({ width: i.width, height: i.height, data: Buffer.from(i.data) });

// any picture, in either colour type and with any filter, reads back as pngjs reads it
describe('readPng, for any picture', () => {
  it.each(parts(3))('gives the pixels pngjs gives (part %i)', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 24 }),
        fc.integer({ min: 1, max: 12 }),
        fc.constantFrom(2, 6),
        fc.constantFrom(0, 1, 2, 3, 4, -1),
        fc.uint8Array({ minLength: 24 * 12 * 4, maxLength: 24 * 12 * 4 }),
        (width, height, colorType, filterType, bytes) => {
          const png = new PNG({ width, height });
          png.data.set(bytes.subarray(0, width * height * 4));
          const file = PNG.sync.write(png, { colorType, filterType } as Parameters<typeof PNG.sync.write>[1]);
          expect(pixels(readPng(file))).toEqual(pixels(PIXELS.read(file)));
        },
      ),
      { numRuns: 100 },
    );
  });
});
