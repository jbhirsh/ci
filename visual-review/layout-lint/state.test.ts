import { describe, expect, it } from 'vitest';
import { PIXELS } from '../../lib/pixels.ts';
import { fitPng, fitTo } from './state.ts';

describe('fitTo and fitPng', () => {
  it('cuts a screen and its items to the shared top-left area (good: inside stays, bad: outside goes)', () => {
    const it = (id: string, y: number) => ({
      id,
      label: id,
      kind: 'text' as const,
      box: { x: 0, y, w: 10, h: 10 },
    });
    const out = fitTo({ width: 100, height: 300, items: [it('a', 10), it('b', 250)] }, 90, 200);
    expect([out.width, out.height, out.items.map((i) => i.id)]).toEqual([90, 200, ['a']]);
  });
  it('cuts a picture to the same area', () => {
    const W = 100 * 4;
    const png = PIXELS.write({
      width: W,
      height: 300 * 4,
      data: new Uint8Array(W * 300 * 4 * 4).fill(255),
    });
    const img = PIXELS.read(fitPng(png, 90, 200));
    expect([img.width, img.height]).toEqual([360, 800]);
  });
});
