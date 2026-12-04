// placedAlike: the same buttons in a row sit the same way in their box wherever they appear.
import { describe, expect, it } from 'vitest';
import { placedAlike } from './rules.ts';
import type { Item, Screen } from './types.ts';

const ctl = (id: string, key: string, stack: string, x: number, y = 100, w = 40, h = 30): Item => ({
  id,
  label: key,
  key,
  kind: 'control',
  explicit: true,
  stack,
  box: { x, y, w, h },
});
const boxAt = (id: string, x: number, y: number, w: number, h: number): Item => ({
  id,
  label: id,
  key: id,
  kind: 'box',
  box: { x, y, w, h },
});
/** A row of two buttons (left edge `at`, 40px wide each, 10px apart, so 90px) in its own stack. */
const row = (n: number, at: number, y = 100, suffix = '') => [
  ctl(`r${n}a`, `back${suffix}#1`, `s${n}`, at, y),
  ctl(`r${n}b`, `next${suffix}#1`, `s${n}`, at + 50, y),
];
const scr = (...items: Item[]): Screen => ({ width: 402, height: 600, items });
const titles = (s: Screen) => placedAlike(s).map((f) => f.title);

describe('placedAlike', () => {
  // each row's box is 300px wide from x=20, so a row at 20 sits left, at 125 in the middle, at 230 right
  const panel = (n: number, y = 90) => boxAt(`p${n}`, 20, y, 300, 50);

  it('names the one row that sits differently, and how many sit the usual way', () => {
    const s = scr(
      panel(1),
      panel(2, 200),
      panel(3, 300),
      ...row(1, 125),
      ...row(2, 125, 210),
      ...row(3, 20, 310),
    );
    const f = placedAlike(s);
    expect(f).toHaveLength(1);
    expect(f[0].item).toBe('r3a');
    expect(f[0].rule).toBe('placed-alike');
    expect(f[0].title).toBe(
      'back and next sit at the left here, but in the middle of their box in the other 2 places',
    );
    expect(f[0].measured).toBe('gap 0px before and 210px after the row, left');
  });

  it('says place, not places, for one, and says the right side and "at the left" for a usual left', () => {
    const s = scr(panel(1), panel(2, 200), ...row(1, 230), ...row(2, 20, 210));
    const f = placedAlike(s);
    // a tie goes to the first row, so the second is the odd one
    expect(f.map((x) => x.title)).toEqual([
      'back and next sit at the left here, but at the right of their box in the other 1 place',
    ]);
    expect(f[0].measured).toBe('gap 0px before and 210px after the row, left');
  });

  it('reports a row at the right, and a row at the middle against a usual right', () => {
    const s = scr(
      panel(1),
      panel(2, 200),
      panel(3, 300),
      ...row(1, 20),
      ...row(2, 20, 210),
      ...row(3, 230, 310),
    );
    expect(titles(s)).toEqual([
      'back and next sit at the right here, but at the left of their box in the other 2 places',
    ]);
    const t = scr(
      panel(1),
      panel(2, 200),
      panel(3, 300),
      ...row(1, 20),
      ...row(2, 20, 210),
      ...row(3, 125, 310),
    );
    expect(titles(t)).toEqual([
      'back and next sit at the middle here, but at the left of their box in the other 2 places',
    ]);
  });

  it('finds nothing when every row sits the same way, or only one row has a box', () => {
    expect(titles(scr(panel(1), panel(2, 200), ...row(1, 20), ...row(2, 20, 210)))).toEqual([]);
    expect(titles(scr(panel(1), ...row(1, 20), ...row(2, 125, 210)))).toEqual([]);
  });

  it('judges the row by where its box ends and how near the middle it is', () => {
    // 4px either way of the middle is still the middle (2 × CENTRED_ROW); more is a side
    const mid = (shift: number) =>
      scr(
        panel(1),
        panel(2, 200),
        panel(3, 300),
        ...row(1, 20),
        ...row(2, 20, 210),
        ...row(3, 125 + shift / 2, 310),
      );
    expect(titles(mid(4))[0]).toContain('sit at the middle');
    expect(titles(mid(5))[0]).toContain('sit at the');
    expect(titles(mid(5))[0]).not.toContain('sit at the middle');
    // before and after the row differ by 2 × shift
  });

  it('needs a box wider than the row by more than 8px, that holds the row to within 1px', () => {
    const wide = (w: number) => boxAt('p', 20, 90, w, 50);
    const pair = (w: number, x: number) =>
      scr(
        wide(w),
        panel(2, 200),
        panel(3, 300),
        ...row(1, x),
        ...row(2, 125, 210),
        ...row(3, 125, 310),
      );
    // the row is 90px wide: a 98px box is not wider by more than 8, a 98.5px box is
    expect(titles(pair(98, 20))).toEqual([]);
    expect(titles(pair(98.5, 20))).toHaveLength(1);
    // the box must start no more than 1px right of the row's left edge, and end no more than 1px short of its right edge
    expect(titles(pair(300, 19))).toHaveLength(1);
    expect(titles(pair(300, 20)).length).toBe(1);
    const edge = (boxX: number, rowX: number) =>
      scr(
        boxAt('p', boxX, 90, 300, 50),
        panel(2, 200),
        panel(3, 300),
        ...row(1, rowX),
        ...row(2, 125, 210),
        ...row(3, 125, 310),
      );
    expect(titles(edge(21, 20))).toHaveLength(1);
    expect(titles(edge(21.5, 20))).toEqual([]);
    expect(titles(edge(19, 230))).toHaveLength(1);
    expect(titles(edge(18.5, 230))).toEqual([]);
  });

  it("needs the box to reach the row's top and bottom to within 1px", () => {
    const tall = (y: number, h: number) =>
      scr(
        boxAt('p', 20, y, 300, h),
        panel(2, 200),
        panel(3, 300),
        ...row(1, 20),
        ...row(2, 125, 210),
        ...row(3, 125, 310),
      );
    // the row is at y=100 to 130
    expect(titles(tall(90, 50))).toHaveLength(1);
    expect(titles(tall(101, 50))).toHaveLength(1);
    expect(titles(tall(101.5, 50))).toEqual([]);
    expect(titles(tall(90, 39))).toHaveLength(1);
    expect(titles(tall(90, 38.5))).toEqual([]);
  });

  it('takes the smallest box round the row', () => {
    const big = boxAt('big', 0, 80, 402, 90);
    const s = scr(
      big,
      panel(1),
      panel(2, 200),
      panel(3, 300),
      ...row(1, 20),
      ...row(2, 20, 210),
      ...row(3, 125, 310),
    );
    // in the small panel the row (20) is flush left; in the 402px box it would be 20 before and 292 after: both are left, so this
    // row's finding is for the middle one
    expect(titles(s)).toEqual([
      'back and next sit at the middle here, but at the left of their box in the other 2 places',
    ]);
  });

  it('keeps rows of different buttons apart, strips a number of any length, and sorts a row by its left edge', () => {
    const other = [ctl('x1', 'save#1', 'sx', 20, 100), ctl('x2', 'cancel#1', 'sx', 70, 100)];
    expect(
      titles(
        scr(
          panel(1),
          panel(2, 200),
          panel(3, 300),
          ...row(1, 20),
          ...row(2, 20, 210),
          ...row(3, 125, 310),
          ...other,
        ),
      ),
    ).toHaveLength(1);
    const ten = [ctl('a', 'back#12', 's1', 20), ctl('b', 'next#10', 's1', 70)];
    const ten2 = [ctl('c', 'back#3', 's2', 20, 210), ctl('d', 'next#4', 's2', 70, 210)];
    const ten3 = [ctl('e', 'next#1', 's3', 175, 310), ctl('f', 'back#1', 's3', 125, 310)];
    const s = scr(panel(1), panel(2, 200), panel(3, 300), ...ten, ...ten2, ...ten3);
    // the third row is listed right-to-left in the data, yet is the same pair: back then next
    expect(titles(s)).toEqual([
      'back and next sit at the middle here, but at the left of their box in the other 2 places',
    ]);
  });

  it('ignores controls that are not explicitly keyed, not controls, or alone in a stack', () => {
    const s = scr(
      panel(1),
      panel(2, 200),
      panel(3, 300),
      ...row(1, 20),
      ...row(2, 20, 210),
      ...row(3, 125, 310),
    );
    const plain = s.items.map((i) => (i.id === 'r3a' ? { ...i, explicit: undefined } : i));
    expect(titles({ ...s, items: plain })).toEqual([]);
    const text = s.items.map((i) => (i.id === 'r3a' ? { ...i, kind: 'text' as const } : i));
    expect(titles({ ...s, items: text })).toEqual([]);
    const nokey = s.items.map((i) => (i.id === 'r3a' ? { ...i, key: undefined } : i));
    expect(titles({ ...s, items: nokey })).toEqual([]);
    const nostack = s.items.map((i) => (i.id === 'r3a' ? { ...i, stack: undefined } : i));
    expect(titles({ ...s, items: nostack })).toEqual([]);
  });
});
