import { describe, expect, it } from 'vitest';
import { PIXELS } from '../../lib/pixels.ts';
import { align } from './align.ts';

const img = (width: number, height: number, px: number[][]) => ({
  width,
  height,
  data: new Uint8Array(px.flat()),
});

describe('align: the sheet of three screens', () => {
  const mock = img(2, 1, [
    [10, 20, 30, 255],
    [40, 50, 60, 255],
  ]);
  const build = img(2, 2, [
    [10, 20, 30, 255],
    [40, 50, 60, 255],
    [70, 80, 90, 255],
    [70, 80, 90, 255],
  ]);
  const a = align(mock, build, PIXELS);
  const at = (x: number, y: number) => [
    ...a.sheet.data.subarray((y * a.sheet.width + x) * 4, (y * a.sheet.width + x) * 4 + 4),
  ];

  it('is as wide as the screens and the gaps between, and as tall as the taller screen', () => {
    expect(a.sheet).toMatchObject({ width: 2 * 3 + 8 * 2, height: 2 });
    expect(a.sheet.data).toHaveLength(a.sheet.width * 2 * 4);
    expect([a.width, a.height, a.mockHeight, a.buildHeight]).toEqual([2, 2, 1, 2]);
  });

  it('puts the mock first, with magenta where it is shorter than the build', () => {
    expect([at(0, 0), at(1, 0)]).toEqual([
      [10, 20, 30, 255],
      [40, 50, 60, 255],
    ]);
    expect([at(0, 1), at(1, 1)]).toEqual([
      [255, 0, 255, 255],
      [255, 0, 255, 255],
    ]);
  });

  it('leaves a white gap of eight pixels after each screen', () => {
    for (const x of [2, 9, 12, 19]) expect(at(x, 0)).toEqual([255, 255, 255, 255]);
  });

  it('draws the differences over the mock in the middle, and only where there is one', () => {
    expect([at(10, 0), at(11, 0)]).toEqual([
      [10, 20, 30, 255],
      [40, 50, 60, 255],
    ]);
    for (const x of [10, 11]) {
      const painted = at(x, 1);
      expect(painted[3]).toBe(255);
      expect(painted).not.toEqual([255, 0, 255, 255]);
    }
  });

  it('puts the build last', () => {
    expect([at(20, 0), at(21, 0), at(20, 1), at(21, 1)]).toEqual([
      [10, 20, 30, 255],
      [40, 50, 60, 255],
      [70, 80, 90, 255],
      [70, 80, 90, 255],
    ]);
  });
});
