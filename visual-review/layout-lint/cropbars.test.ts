// A component's picture holds only the bars that lie wholly inside it, with its corner as 0,0.
import { describe, expect, it } from 'vitest';
import { cropScreen } from './capture.ts';
import type { Screen } from './types.ts';

const base: Screen = { width: 402, height: 800, items: [] };
const crop = { x: 10, y: 20, w: 100, h: 60, sx: 3, sy: 4 };
const bar = (x: number, y: number, w: number, h: number) => ({
  box: { x, y, w, h },
  clear: false,
});
const bars = (...b: ReturnType<typeof bar>[]) => cropScreen({ ...base, bars: b }, crop, 800).bars;

describe('cropScreen with bars', () => {
  it('moves a bar so the component corner, scroll included, is 0,0', () => {
    expect(bars(bar(30, 50, 40, 20))).toEqual([bar(17, 26, 40, 20)]);
  });

  it('keeps a bar that exactly fills the component, and no screen with no bars gets any', () => {
    expect(bars(bar(13, 24, 100, 60))).toEqual([bar(0, 0, 100, 60)]);
    expect(cropScreen(base, crop, 800)).not.toHaveProperty('bars');
  });

  it('drops a bar that starts past an edge or runs over one', () => {
    expect(bars(bar(12, 24, 100, 60))).toEqual([]);
    expect(bars(bar(13, 23, 100, 60))).toEqual([]);
    expect(bars(bar(14, 24, 100, 60))).toEqual([]);
    expect(bars(bar(13, 25, 100, 60))).toEqual([]);
  });

  it('drops a bar that lies below what the viewport shows of the component', () => {
    expect(cropScreen({ ...base, bars: [bar(13, 24, 100, 60)] }, crop, 70).bars).toEqual([]);
  });

  it('keeps each bar on its own: one inside stays when another is outside', () => {
    expect(bars(bar(500, 24, 10, 10), bar(13, 24, 10, 10), bar(13, 500, 10, 10))).toEqual([
      bar(0, 0, 10, 10),
    ]);
  });
});
