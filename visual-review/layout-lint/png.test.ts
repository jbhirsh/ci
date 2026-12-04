import { deflateSync } from 'node:zlib';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { PIXELS } from '../../lib/pixels.ts';
import type { Image } from '../../lib/pixels.ts';
import { readPng } from './png.ts';

/** A picture's size and pixels, whatever else a decoder hangs on it. */
const pixels = (i: Image) => ({ width: i.width, height: i.height, data: Buffer.from(i.data) });

/** A picture of noise and flat runs, so every filter has something to do. */
function picture(width: number, height: number, seed = 1): PNG {
  const png = new PNG({ width, height });
  let s = seed;
  for (let i = 0; i < png.data.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    png.data[i] = (i >> 6) % 3 === 0 ? 40 : s >> 16;
  }
  return png;
}

const encoded = (
  png: PNG,
  options: Partial<{
    colorType: 2 | 6;
    filterType: number;
    bitDepth: 8 | 16;
    inputHasAlpha: boolean;
  }>,
) => PNG.sync.write(png, options as Parameters<typeof PNG.sync.write>[1]);

describe('readPng', () => {
  for (const colorType of [2, 6] as const)
    for (const filterType of [0, 1, 2, 3, 4, -1])
      it(`reads what pngjs reads: colour ${colorType}, filter ${filterType}`, () => {
        const bytes = encoded(picture(37, 23), { colorType, filterType });
        expect(pixels(readPng(bytes))).toEqual(pixels(PIXELS.read(bytes)));
      });

  it('hands a picture it does not read itself to pngjs (16 bits a channel)', () => {
    const bytes = encoded(picture(5, 4), { colorType: 6, bitDepth: 16 });
    expect(pixels(readPng(bytes))).toEqual(pixels(PIXELS.read(bytes)));
  });

  it('hands a filter PNG does not have to pngjs, which refuses it', () => {
    const good = encoded(picture(4, 2), { colorType: 6, filterType: 0 });
    // the same picture, its rows given a filter byte of 9
    const rows = Buffer.alloc(2 * (4 * 4 + 1));
    rows[0] = 9;
    const idat = deflateSync(rows);
    const chunk = Buffer.alloc(12 + idat.length);
    chunk.writeUInt32BE(idat.length, 0);
    chunk.write('IDAT', 4, 'latin1');
    idat.copy(chunk, 8);
    const ihdrEnd = 8 + 25;
    const bad = Buffer.concat([good.subarray(0, ihdrEnd), chunk, good.subarray(good.length - 12)]);
    expect(() => readPng(bad)).toThrow();
  });

  it('refuses bytes that are not a picture, as pngjs does', () => {
    expect(() => readPng(Buffer.from('not a png at all, not even close'))).toThrow();
  });
});
