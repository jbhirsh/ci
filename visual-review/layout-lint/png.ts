// Decodes the lint's screenshots fast. A tall 4x picture is 5880 by 32000 pixels; pngjs took 5s each
// (80 per page step), this about 2s.

import { inflateSync } from 'node:zlib';
import { PIXELS } from '../../lib/pixels.ts';
import type { Image } from '../../lib/pixels.ts';
import { must } from '../../lib/must.ts';

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/** The picture's pixels, RGBA, as `PIXELS.read` gives them. */
export function readPng(png: Buffer): Image {
  return fastRead(png) ?? PIXELS.read(png);
}

/** The picture's size and pixel layout, from its header; only 8 bit RGB or RGBA, not interlaced. */
function header(png: Buffer): { width: number; height: number; bpp: number } | undefined {
  if (png.length < 33 || SIGNATURE.some((b, i) => png[i] !== b)) return undefined;
  if (png.toString('latin1', 12, 16) !== 'IHDR') return undefined;
  const [depth, colour, , , interlace] = png.subarray(24, 29);
  if (depth !== 8 || (colour !== 2 && colour !== 6) || interlace !== 0) return undefined;
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20), bpp: colour === 6 ? 4 : 3 };
}

/** The compressed picture data: every IDAT chunk up to the end. */
function idat(png: Buffer): Buffer {
  const parts: Buffer[] = [];
  for (let p = 8; p + 8 <= png.length;) {
    const len = png.readUInt32BE(p);
    const type = png.toString('latin1', p + 4, p + 8);
    if (type === 'IDAT') parts.push(png.subarray(p + 8, p + 8 + len));
    if (type === 'IEND') break;
    p += 12 + len;
  }
  return Buffer.concat(parts);
}

/** Spreads one row of RGB pixels into the picture's RGBA, opaque. */
function spread(cur: Uint8Array, data: Uint8Array, at: number) {
  for (let x = 0, o = at; x * 3 < cur.length; x++, o += 4) {
    data[o] = must(cur[x * 3]);
    data[o + 1] = must(cur[x * 3 + 1]);
    data[o + 2] = must(cur[x * 3 + 2]);
    data[o + 3] = 255;
  }
}

/**
 * The pixels of an 8-bit RGB or RGBA picture that is not interlaced, or undefined for any other. One
 * zlib inflate and one pass over the rows: WebKit's output. Others go to pngjs, so pixels match
 * (png.test.ts).
 */
function fastRead(png: Buffer): Image | undefined {
  const head = header(png);
  if (!head) return undefined;
  const { width, height, bpp } = head;
  const stride = width * bpp;
  const raw = inflateSync(idat(png));
  if (raw.length < height * (stride + 1)) return undefined;
  const data = new Uint8Array(width * height * 4);
  // RGBA rows are unfiltered in place, in the picture; RGB rows in a row of their own, then spread
  let prev = new Uint8Array(stride);
  let spare = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const at = y * (stride + 1);
    const filter = must(raw[at]);
    const row = raw.subarray(at + 1, at + 1 + stride);
    const cur = bpp === 4 ? data.subarray(y * stride, (y + 1) * stride) : spare;
    if (!unfilter(filter, row, cur, prev, bpp)) return undefined;
    if (bpp === 3) spread(cur, data, y * width * 4);
    [spare, prev] = [prev, cur];
  }
  return { width, height, data };
}

type Rows = { row: Uint8Array; cur: Uint8Array; prev: Uint8Array; bpp: number };

/** Filter 1, sub: each byte on the one a pixel to its left. */
function sub({ row, cur, bpp }: Rows) {
  for (let i = 0; i < bpp; i++) cur[i] = must(row[i]);
  for (let i = bpp; i < row.length; i++) cur[i] = (must(row[i]) + must(cur[i - bpp])) & 255;
}

/** Filter 2, up: each byte on the one above. */
function up({ row, cur, prev }: Rows) {
  for (let i = 0; i < row.length; i++) cur[i] = (must(row[i]) + must(prev[i])) & 255;
}

/** Filter 3, average: each byte on the mean of the left and the upper. */
function average({ row, cur, prev, bpp }: Rows) {
  for (let i = 0; i < bpp; i++) cur[i] = (must(row[i]) + (must(prev[i]) >> 1)) & 255;
  for (let i = bpp; i < row.length; i++) cur[i] = (must(row[i]) + ((must(cur[i - bpp]) + must(prev[i])) >> 1)) & 255;
}

/** The one of left, upper and upper left nearest to left + upper - upper left. */
function paethOf(a: number, b: number, c: number): number {
  const pa = Math.abs(b - c);
  const pb = Math.abs(a - c);
  const pc = Math.abs(a + b - 2 * c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Filter 4, Paeth. */
function paeth({ row, cur, prev, bpp }: Rows) {
  for (let i = 0; i < bpp; i++) cur[i] = (must(row[i]) + must(prev[i])) & 255;
  for (let i = bpp; i < row.length; i++) {
    cur[i] = (must(row[i]) + paethOf(must(cur[i - bpp]), must(prev[i]), must(prev[i - bpp]))) & 255;
  }
}

const UNFILTERS = [({ row, cur }: Rows) => cur.set(row), sub, up, average, paeth];

/** Undoes one row's filter (PNG's five), into `cur`; false for a filter PNG does not have. */
function unfilter(filter: number, row: Uint8Array, cur: Uint8Array, prev: Uint8Array, bpp: number): boolean {
  const undo = UNFILTERS[filter];
  undo?.({ row, cur, prev, bpp });
  return !!undo;
}
