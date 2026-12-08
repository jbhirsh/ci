import { describe, expect, it } from 'vitest';
import { share } from './align.ts';
import type { Aligned } from './align.ts';
import { crossCheck, entriesOf, failures } from './check.ts';
import type { Entry } from './check.ts';

/** a measured pair `height` rows tall with `width` columns, `diff` pixels differing in the named rows */
const pair = (width: number, height: number, diff: Record<number, number> = {}): Aligned => ({
  width,
  height,
  mockHeight: height,
  buildHeight: height,
  rows: Array.from({ length: height }, (_, r) => diff[r] ?? 0),
  sheet: { width: 1, height: 1, data: new Uint8Array(4) },
});
const e = (y: number, h: number, status: Entry['status'] = 'match', name = 'x'): Entry => ({
  name,
  y,
  h,
  status,
  ...(status === 'match' ? {} : { reason: 'on purpose' }),
});

describe('entriesOf: each field of an element', () => {
  it('names an element that is missing altogether', () => {
    expect(() => entriesOf([undefined], 'f')).toThrow('f: element 1 needs name');
  });

  const good = { name: 'a', y: 0, h: 5, status: 'match' };
  it('takes an element with or without a reason', () => {
    expect(entriesOf([good, { ...good, reason: 'why' }], 'f')).toHaveLength(2);
  });
  it('names the element that is wrong, for each field', () => {
    for (const bad of [
      null,
      'a',
      { ...good, name: 3 },
      { ...good, name: undefined },
      { ...good, y: '0' },
      { ...good, h: '5' },
      { ...good, status: 'other' },
      { ...good, status: undefined },
      { ...good, reason: 3 },
    ])
      expect(() => entriesOf([good, bad], 'f')).toThrow(
        'f: element 2 needs name, y, h, and status',
      );
  });
  it('wants a list', () => {
    expect(() => entriesOf({}, 'f')).toThrow('f: expected a list of elements');
  });
});

describe('failures: the box of an element', () => {
  it('refuses a box with no height, a negative top, or a bottom past the screen', () => {
    expect(failures(pair(100, 100), [e(0, 0)])).toEqual([
      '"x": its box (y 0, h 0) is outside the 100px screen',
    ]);
    expect(failures(pair(100, 100), [e(-1, 10)])).toHaveLength(1);
    expect(failures(pair(100, 100), [e(95, 6)])).toHaveLength(1);
    expect(failures(pair(100, 100), [e(0, -5)])).toHaveLength(1);
    expect(failures(pair(100, 100), [e(90, 10), e(0, 10)])).toEqual([]);
  });

  it('judges a match against 0.2% of its pixels, no more', () => {
    // 10 rows of 1000 pixels: 20 differing is exactly 0.2%
    expect(failures(pair(1000, 100, { 5: 20 }), [e(0, 10), e(10, 90)])).toEqual([]);
    const f = failures(pair(1000, 100, { 5: 21 }), [e(0, 10), e(10, 90)]);
    expect(f).toEqual([
      '"x" is marked match but differs from the mock at y 0-10: fix the build, or mark it a deviation with a reason',
    ]);
  });

  it('does not judge a deviation by its pixels, but wants its reason', () => {
    expect(failures(pair(100, 100, { 5: 100 }), [e(0, 10, 'deviation'), e(10, 90)])).toEqual([]);
    expect(
      failures(pair(100, 100), [{ name: 'd', y: 0, h: 10, status: 'extra', reason: '  ' }]),
    ).toEqual(['"d" is a extra with no reason: say why the build differs']);
  });
});

describe('failures: a difference no element explains', () => {
  const lone = (rows: Record<number, number>, height = 96) =>
    failures(pair(1000, height, rows), [e(0, 1)]);

  it('allows 0.2% of a band, and says where it is when over', () => {
    // a 48-row band of 1000 columns: 96 pixels is exactly 0.2%
    expect(lone({ 20: 96 })).toEqual([]);
    expect(lone({ 20: 97 })).toEqual([
      'unexplained difference at y 0-48: no element of the checklist covers it',
    ]);
  });

  it('measures the last band by its own height', () => {
    // 12 rows left: 24 pixels is exactly 0.2% of them
    expect(lone({ 59: 24 }, 60)).toEqual([]);
    expect(lone({ 59: 25 }, 60)).toEqual([
      'unexplained difference at y 48-60: no element of the checklist covers it',
    ]);
  });

  it('keeps a band to its own rows', () => {
    expect(lone({ 48: 300 })).toEqual([
      'unexplained difference at y 48-96: no element of the checklist covers it',
    ]);
  });

  it('counts the rows an element covers as explained, up to but not including its bottom', () => {
    expect(failures(pair(1000, 96, { 9: 900 }), [e(0, 10, 'deviation')])).toEqual([]);
    expect(failures(pair(1000, 96, { 10: 900 }), [e(0, 10, 'deviation')])).toHaveLength(1);
    expect(failures(pair(1000, 96, { 10: 900 }), [e(0, 10.5, 'deviation')])).toEqual([]);
  });
});

describe('failures: how much of the screen deviates', () => {
  it('allows exactly 15%, counts from the top of each box, and says the share', () => {
    expect(failures(pair(100, 100), [e(0, 15, 'deviation'), e(15, 85)])).toEqual([]);
    expect(failures(pair(100, 100), [e(50, 15, 'deviation'), e(0, 50), e(65, 35)])).toEqual([]);
    expect(failures(pair(100, 100), [e(50, 10, 'deviation'), e(0, 50), e(60, 40)])).toEqual([]);
    expect(failures(pair(100, 100), [e(0, 16, 'extra'), e(16, 84)])).toEqual([
      'deviations and extras cover 16% of the screen (the most is 15%): build the screen as the mock shows it',
    ]);
  });

  it('counts overlapping boxes once', () => {
    expect(failures(pair(100, 100), [e(0, 10, 'deviation'), e(5, 10, 'extra'), e(15, 85)])).toEqual(
      [],
    );
  });
});

describe('crossCheck: what overlaps', () => {
  const lacks = (a: Entry[], r: Entry[]) => crossCheck(a, r).length;

  it('wants half of the smaller box in common', () => {
    expect(lacks([e(0, 20)], [e(10, 20)])).toBe(0);
    expect(lacks([e(0, 20)], [e(11, 20)])).toBe(2);
    expect(lacks([e(0, 20)], [e(15, 20)])).toBe(2);
    // a small box inside a large one is the smaller box's half
    expect(lacks([e(0, 10)], [e(0, 100)])).toBe(0);
    expect(lacks([e(0, 100)], [e(90, 10)])).toBe(0);
  });

  it('takes boxes that only touch, or have no height, for apart', () => {
    expect(lacks([e(0, 10)], [e(10, 10)])).toBe(2);
    expect(lacks([e(10, 0)], [e(10, 0)])).toBe(2);
    expect(lacks([e(10, 0)], [e(0, 20)])).toBe(2);
  });

  it('says where the other list lacks it', () => {
    expect(crossCheck([e(0, 10, 'match', 'a')], [e(50, 10, 'match', 'r')])).toEqual([
      'the reviewer lists "r" at y 50-60, which the author\'s checklist lacks',
      'the author lists "a" at y 0-10, which the reviewer\'s checklist lacks',
    ]);
  });
});

describe('share', () => {
  it('is none for no rows, and divides by the rows it counts', () => {
    expect(share([0, 10, 0], 10, 1, 0)).toBe(0);
    expect(share([0, 10, 0], 10, 1, 1)).toBe(1);
    expect(share([0, 10, 0], 10, 5, 1)).toBe(0);
    expect(share([5, 10, 0, 7], 10, 0.5, 2.5)).toBeCloseTo(15 / 30);
  });
});
