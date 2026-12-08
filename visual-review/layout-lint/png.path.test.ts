// Which decoder read a picture: readPng's own reader or the pngjs fallback. Both give the same
// pixels (png.test.ts), so only a stand-in fallback that answers a marker tells them apart.
import { deflateSync } from 'node:zlib';
import { PNG } from 'pngjs';
import { describe, expect, it, vi } from 'vitest';
import type { Image } from '../../lib/pixels.ts';

const FALLBACK: Image = { width: -1, height: -1, data: new Uint8Array(0) };

vi.mock('../../lib/pixels.ts', () => ({ PIXELS: { read: () => FALLBACK } }));

const { readPng } = await import('./png.ts');

function picture(width: number, height: number): PNG {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i++) png.data[i] = (i * 37 + (i >> 3)) & 255;
  return png;
}

const encode = (colorType: 2 | 6, filterType: number, w = 7, h = 5) =>
  PNG.sync.write(picture(w, h), { colorType, filterType } as Parameters<typeof PNG.sync.write>[1]);

/** The chunks of a PNG as [start, type, length]. */
function chunks(png: Buffer): [number, string, number][] {
  const out: [number, string, number][] = [];
  for (let p = 8; p < png.length;) {
    const len = png.readUInt32BE(p);
    out.push([p, png.toString('latin1', p + 4, p + 8), len]);
    p += 12 + len;
  }
  return out;
}

const patched = (png: Buffer, at: number, value: number | string) => {
  const copy = Buffer.from(png);
  if (typeof value === 'string') copy.write(value, at, 'latin1');
  else copy[at] = value;
  return copy;
};

describe('readPng reads with its own reader', () => {
  for (const colorType of [2, 6] as const)
    for (const filterType of [0, 1, 2, 3, 4, -1])
      it(`colour ${colorType}, filter ${filterType}`, () => {
        const got = readPng(encode(colorType, filterType));
        expect(got).not.toBe(FALLBACK);
        expect(got.width).toBe(7);
        expect(got.height).toBe(5);
      });

  it('reads a picture of one row and one of one pixel', () => {
    expect(readPng(encode(6, 4, 9, 1))).not.toBe(FALLBACK);
    expect(readPng(encode(2, 4, 1, 3))).not.toBe(FALLBACK);
  });

  it('reads a picture with no IEND, and stops at the IEND it has', () => {
    const png = encode(6, 1);
    const iend = chunks(png).find(([, t]) => t === 'IEND')![0];
    const noEnd = png.subarray(0, iend);
    expect(readPng(noEnd)).not.toBe(FALLBACK);
    // a stray IDAT after IEND is not part of the picture
    const stray = Buffer.concat([
      png,
      Buffer.from([0, 0, 0, 3, 73, 68, 65, 84, 1, 2, 3, 0, 0, 0, 0]),
    ]);
    expect(readPng(stray)).not.toBe(FALLBACK);
  });

  it('puts an RGB picture opaque', () => {
    const got = readPng(encode(2, 0, 2, 1));
    expect(got.data[3]).toBe(255);
    expect(got.data[7]).toBe(255);
  });
});

describe('readPng hands anything else to the fallback', () => {
  const good = encode(6, 0);
  it('a picture under 33 bytes, or whose signature differs in any byte', () => {
    expect(readPng(good.subarray(0, 20))).toBe(FALLBACK);
    for (let i = 0; i < 8; i++) expect(readPng(patched(good, i, good[i] ^ 1))).toBe(FALLBACK);
  });
  it('a header of 33 bytes with no data is no picture for the own reader (it fails)', () => {
    expect(() => readPng(good.subarray(0, 33))).toThrow();
  });
  it('a first chunk that is not IHDR', () => {
    expect(readPng(patched(good, 12, 'IHDX'))).toBe(FALLBACK);
  });
  it('16 bits, other colour types, interlacing', () => {
    expect(readPng(patched(good, 24, 16))).toBe(FALLBACK);
    // flat rows, so a reader that took these for RGB or RGBA would find valid filter bytes and read them
    const flat = PNG.sync.write(new PNG({ width: 7, height: 5 }), {
      colorType: 6,
      filterType: 0,
    } as Parameters<typeof PNG.sync.write>[1]);
    expect(readPng(flat)).not.toBe(FALLBACK);
    for (const colour of [0, 3, 4]) expect(readPng(patched(flat, 25, colour))).toBe(FALLBACK);
    expect(readPng(patched(flat, 24, 16))).toBe(FALLBACK);
    expect(readPng(patched(flat, 28, 1))).toBe(FALLBACK);
    expect(readPng(patched(good, 28, 1))).toBe(FALLBACK);
  });
  it('less data than the rows need, and exactly as much as they need', () => {
    const idat = chunks(good).find(([, t]) => t === 'IDAT')!;
    const head = good.subarray(0, idat[0]);
    const tail = good.subarray(idat[0] + 12 + idat[2]);
    const withRows = (raw: Buffer) => {
      const z = deflateSync(raw);
      const c = Buffer.alloc(12 + z.length);
      c.writeUInt32BE(z.length, 0);
      c.write('IDAT', 4, 'latin1');
      z.copy(c, 8);
      return Buffer.concat([head, c, tail]);
    };
    const need = 5 * (7 * 4 + 1);
    expect(readPng(withRows(Buffer.alloc(need - 1)))).toBe(FALLBACK);
    expect(readPng(withRows(Buffer.alloc(need)))).not.toBe(FALLBACK);
    expect(readPng(withRows(Buffer.alloc(need + 1)))).not.toBe(FALLBACK);
  });
  it('a filter PNG does not have', () => {
    const idat = chunks(good).find(([, t]) => t === 'IDAT')!;
    const raw = Buffer.alloc(5 * (7 * 4 + 1));
    raw[0] = 9;
    const z = deflateSync(raw);
    const c = Buffer.alloc(12 + z.length);
    c.writeUInt32BE(z.length, 0);
    c.write('IDAT', 4, 'latin1');
    z.copy(c, 8);
    const bad = Buffer.concat([
      good.subarray(0, idat[0]),
      c,
      good.subarray(idat[0] + 12 + idat[2]),
    ]);
    expect(readPng(bad)).toBe(FALLBACK);
  });
});
