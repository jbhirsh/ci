import { describe, expect, it } from 'vitest';
import { sidesOf, withRegions } from './regions.ts';
import type { RegionState } from './regions.ts';

const piece = { x: 10, y: 10, w: 40, h: 20 };
const state = (item: Record<string, unknown>): RegionState => ({
  size: { mock: [402, 600], build: [402, 600] },
  pieces: { mock: [], build: [] },
  units: [{ items: [{ parts: [], ...item }] }],
});

describe('sidesOf', () => {
  it('cuts a piece on both pictures for each', () => {
    expect(sidesOf({ mock: piece, build: piece })).toEqual(['mock', 'build']);
  });
  it('cuts a piece on one picture for that one', () => {
    expect(sidesOf({ mock: piece })).toEqual(['mock']);
    expect(sidesOf({ build: piece })).toEqual(['build']);
  });
  it('cuts any other for both at once', () => {
    expect(sidesOf({})).toEqual(['both']);
  });
});

describe('withRegions', () => {
  it('stores a crop box for every side an item is cut for, inside the picture', () => {
    const [st] = withRegions([state({ mock: piece, build: piece })]);
    const reg = st.units[0].items[0].reg!;
    expect(Object.keys(reg)).toEqual(['mock', 'build']);
    for (const r of Object.values(reg)) {
      expect(r.w).toBeGreaterThanOrEqual(piece.w);
      expect(r.x + r.w).toBeLessThanOrEqual(402);
    }
  });
  it('stores nothing for a side the item is not on', () => {
    const [st] = withRegions([state({ mock: piece })]);
    expect(st.units[0].items[0].reg).not.toHaveProperty('build');
  });
});

describe('withRegions: each side is cut for itself', () => {
  it('cuts the mock’s crop round the mock’s piece alone, and the build’s round the build’s', () => {
    const [st] = withRegions([
      state({ mock: { x: 10, y: 10, w: 40, h: 20 }, build: { x: 300, y: 10, w: 40, h: 20 } }),
    ]);
    const reg = st.units[0].items[0].reg!;
    expect(reg.mock.x + reg.mock.w).toBeLessThan(200);
    expect(reg.build.x).toBeGreaterThan(200);
    expect(reg.mock.x).toBeLessThanOrEqual(10);
    expect(reg.build.x + reg.build.w).toBeGreaterThanOrEqual(340);
  });
});
