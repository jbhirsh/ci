// The edges of timeline.ts that timeline.test.ts leaves open: its default frame,
// the exact limits of its comparisons, and JPEG segments of every kind.

import { describe, expect, it } from 'vitest';
import { concatList, cropFilter, jpegSize, restsOutside, thinner, timeline } from './timeline.ts';
import type { Shot } from './timeline.ts';

const shot = (at: number, hash: string = `h${at}`): Shot => ({ file: `f${at}.png`, at, hash });

describe('timeline', () => {
  it('cuts a stall by the usual 15 frames a second when no frame is given', () => {
    // 140 ms is over two frames of 66.7; the one tick says the page was moving.
    expect(
      timeline([shot(0), shot(140)], 210, undefined, { ticks: [{ t: 70, moving: true }] }),
    ).toEqual([
      { file: 'f0.png', ms: 70 },
      { file: 'f140.png', ms: 70 },
    ]);
  });

  it('leaves a frame of exactly two frames alone', () => {
    expect(
      timeline([shot(0), shot(100)], 150, undefined, {
        ticks: [{ t: 50, moving: true }],
        frame: 50,
      }).map((s) => s.ms),
    ).toEqual([100, 50]);
  });

  it('merges a frame into the one before it that is identical', () => {
    expect(timeline([shot(0, 'a'), shot(100, 'a')], 200)).toEqual([{ file: 'f0.png', ms: 200 }]);
  });
});

describe('thinner', () => {
  function keep(times: number[], gap = 40) {
    const thin = thinner<{ at: number }>(gap);
    return times
      .map((at) => thin.push({ at }))
      .concat(thin.flush())
      .flatMap((f) => (f ? [f.at] : []));
  }

  it('keeps a frame that stayed on screen exactly a gap', () => {
    expect(keep([0, 10, 50])).toEqual([0, 10, 50]);
  });

  it('keeps a frame that came exactly a gap after the last one kept', () => {
    expect(keep([0, 40, 50])).toEqual([0, 40, 50]);
  });
});

/** A JPEG of the given segments, each a marker and its bytes (length included by the caller). */
const jpeg = (...bytes: number[]) => Uint8Array.from([0xff, 0xd8, ...bytes]);
const SOF = [0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x20, 0x03, 0x01];

describe('jpegSize', () => {
  it('reads a header that ends the bytes exactly, of length 7 at the least', () => {
    expect(jpegSize(jpeg(0xff, 0xc0, 0x00, 0x07, 0x08, 0x00, 0x10, 0x00, 0x20))).toEqual({
      width: 32,
      height: 16,
    });
    expect(jpegSize(jpeg(0xff, 0xc0, 0x00, 0x05, 0x08, 0x00, 0x10, 0x00, 0x20, 0x00))).toBeNull();
  });

  it('wants the start of image, and a marker right after it', () => {
    expect(jpegSize(Uint8Array.from([0x00, 0x00, ...SOF]))).toBeNull();
    expect(jpegSize(Uint8Array.from([0xff]))).toBeNull();
    expect(jpegSize(jpeg(0x00, ...SOF))).toBeNull();
  });

  it.each([
    ['TEM', [0xff, 0x01]],
    ['RST0', [0xff, 0xd0]],
    ['RST7', [0xff, 0xd7]],
  ])('steps over %s, which has no length', (_name, marker) => {
    expect(jpegSize(jpeg(...marker, ...SOF))).toEqual({ width: 32, height: 16 });
  });

  it.each([
    ['SOS', 0xda],
    ['EOI', 0xd9],
  ])('stops at %s, after which no header can come', (_name, marker) => {
    expect(jpegSize(jpeg(0xff, marker, 0x00, 0x04, 0xaa, 0xbb, ...SOF))).toBeNull();
  });

  it('takes SOF15 for a header, but not DHT, JPG, DAC or a marker before SOF0', () => {
    expect(jpegSize(jpeg(0xff, 0xcf, ...SOF.slice(2)))).toEqual({ width: 32, height: 16 });
    for (const marker of [0xc4, 0xc8, 0xcc, 0x02]) {
      expect(
        jpegSize(jpeg(0xff, marker, 0x00, 0x04, 0xaa, 0xbb, ...SOF)),
        marker.toString(16),
      ).toEqual({ width: 32, height: 16 });
    }
  });

  it('wants a header to hold at least its own length', () => {
    expect(jpegSize(jpeg(0xff, 0xe0, 0x00, 0x01, 0xff, 0xc0))).toBeNull();
  });
});

describe('cropFilter', () => {
  it('cuts a clip that runs past the frame back to its edge', () => {
    expect(
      cropFilter(
        { x: 60, y: 60, width: 60, height: 60 },
        { width: 150, height: 150 },
        { width: 100, height: 100 },
      ),
    ).toBe('crop=60:60:90:90');
  });
});

describe('restsOutside', () => {
  const clip = { x: 100, y: 100, width: 200, height: 200 };
  const rest = (x: number, y: number) => restsOutside([{ x, y, t: 0 }], clip, 0, 1000);

  it('takes each edge of the clip as in shot', () => {
    expect(rest(100, 200)).toEqual([]);
    expect(rest(200, 100)).toEqual([]);
    expect(rest(300, 200)).toEqual([]);
    expect(rest(200, 300)).toEqual([]);
  });

  it('finds the pointer just past each edge, and left of or above the clip', () => {
    for (const [x, y] of [
      [99, 200],
      [200, 99],
      [301, 200],
      [200, 301],
    ]) {
      expect(rest(x, y), `${x},${y}`).toEqual([{ x, y, at: 0, ms: 1000 }]);
    }
  });

  it('counts a rest of exactly the least that matters', () => {
    expect(restsOutside([{ x: 0, y: 0, t: 0 }], clip, 0, 500)).toEqual([
      { x: 0, y: 0, at: 0, ms: 500 },
    ]);
    expect(restsOutside([{ x: 0, y: 0, t: 0 }], clip, 0, 499)).toEqual([]);
  });
});

describe('concatList', () => {
  it('lists the last frame once more, whatever how many there are', () => {
    const still = (n: number) => ({ file: `f${n}.jpg`, ms: 100 });
    for (const count of [1, 2, 3, 5]) {
      const lines = concatList(Array.from({ length: count }, (_, n) => still(n))).split('\n');
      expect(lines.at(-3)).toBe(`file 'f${count - 1}.jpg'`);
    }
  });
});
