import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { diff, PIXELS, readPng } from './pixels.ts';
import { fakePixels as pixels, fakePng as png, testPng } from './test-pixels.ts';
import type { Json } from './test-json.ts';

describe('diff', () => {
  it('gives the share of pixels that differ', () => {
    expect(diff(png(), png(), pixels)).toEqual({ ratio: 0 });
    expect(diff(png(), png(10, 10, 25), pixels)).toEqual({ ratio: 0.25 });
  });

  it('counts a different size, or an empty image, as wholly changed', () => {
    const resized = { ratio: 1, resized: true };
    expect(diff(png(10, 10), png(10, 20), pixels, { withImage: true })).toEqual(resized);
    expect(diff(png(10, 10), png(20, 10), pixels)).toEqual(resized);
    expect(diff(png(0, 0), png(0, 0), pixels)).toEqual(resized);
  });

  it('tells a wholly changed image of the same size from a resized one', () => {
    expect(diff(png(2, 1), png(2, 1, 2), pixels)).toEqual({ ratio: 1 });
  });

  it('paints the diff when asked', () => {
    const { ratio, image } = diff(png(2, 1), png(2, 1, 1), pixels, { withImage: true });
    expect(ratio).toBe(0.5);
    const painted = JSON.parse(String(image)) as Json;
    expect([painted.w, painted.h, painted.px.length]).toEqual([2, 1, 8]);
    expect(painted.px[0]).toBe(1);
  });
});

describe('diff, with the pixels that differ', () => {
  const real = PIXELS;
  const marked = (n: number) => new Uint8Array(100).fill(0).map((_, i) => (i < n ? 1 : 0));

  it('says which pixels differ when fewer than maskBelow do, and the size', () => {
    const found = diff(testPng(10, 10), testPng(10, 10, 5), real, { maskBelow: 0.5 });
    expect(found.ratio).toBe(0.05);
    expect(found.mask).toEqual(marked(5));
    expect([found.width, found.height]).toEqual([10, 10]);
  });

  it('says nothing of which differ when none do, when as many as maskBelow do, or when it is not asked', () => {
    expect(diff(testPng(), testPng(), real, { maskBelow: 0.5 })).toEqual({ ratio: 0 });
    expect(diff(testPng(), testPng(10, 10, 5), real, { maskBelow: 0.05 })).toEqual({ ratio: 0.05 });
    expect(diff(testPng(), testPng(10, 10, 5), real)).toEqual({ ratio: 0.05 });
    expect(diff(testPng(), testPng(10, 10, 5), real, { maskBelow: 0.06 }).mask).toBeDefined();
  });

  it('asks pixelmatch for a colour threshold of 0.1, and for only the differing pixels the second time', () => {
    const match = vi.fn(real.match);
    diff(testPng(), testPng(10, 10, 5), { ...real, match }, { maskBelow: 0.5 });
    expect(match.mock.calls.map((c) => c[5])).toEqual([{ threshold: 0.1 }, { threshold: 0.1, diffMask: true }]);
  });
});

describe('PIXELS', () => {
  it('compares real PNGs with pixelmatch and pngjs', () => {
    const real = PIXELS;
    expect(diff(testPng(), testPng(10, 10, 10), real).ratio).toBe(0.1);
    const { image } = diff(testPng(2, 1), testPng(2, 1, 1), real, { withImage: true });
    expect(real.read(image as Buffer)).toMatchObject({ width: 2, height: 1 });
  });
});

describe('readPng', () => {
  it('decodes a PNG, and names a file pngjs cannot read', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'pixels-'));
    writeFileSync(path.join(dir, 'a.png'), testPng(3, 2));
    writeFileSync(path.join(dir, 'b.png'), 'not a png');
    expect(readPng(path.join(dir, 'a.png'))).toMatchObject({ width: 3, height: 2 });
    expect(() => readPng(path.join(dir, 'b.png'))).toThrow(`${path.join(dir, 'b.png')} is not a PNG pngjs reads: `);
    let error: unknown;
    try {
      readPng(path.join(dir, 'b.png'));
    } catch (e) {
      error = e;
    }
    expect((error as Error).cause).toBeInstanceOf(Error);
  });
});
