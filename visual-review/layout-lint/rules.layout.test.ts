import { describe, expect, it } from 'vitest';
import { aligned, buttonsBeside, placedAlike, sameEdges, sameSize } from './rules.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'box',
  box: { x: 0, y: 0, w: 100, h: 40 },
  ...over,
});
const screen = (items: Item[], width = 402, height = 800): Screen => ({ width, height, items });
const btn = (id: string, x: number, over: Partial<Item> = {}) =>
  item(id, {
    kind: 'control',
    stack: 's',
    box: { x, y: 0, w: 100, h: 40 },
    font: { size: 16, weight: 500, family: 'f' },
    ...over,
  });
const titles = (f: { title: string }[]) => f.map((x) => x.title);

describe('buttonsBeside', () => {
  it('compares the heights of two buttons in one row, in x order, the right one named', () => {
    const [f] = buttonsBeside(
      screen([btn('b', 110, { box: { x: 110, y: 0, w: 100, h: 60 } }), btn('a', 0)]),
    );
    expect(f.title).toBe('b is about 1.5 times taller than a beside it');
    expect(f.measured).toBe('height 60px against 40px (limit 1px)');
    expect(f.item).toBe('b');
    expect(f.other).toBe('a');
    expect(f.rule).toBe('same-size');
    expect(
      titles(
        buttonsBeside(
          screen([btn('a', 0), btn('b', 110, { box: { x: 110, y: 0, w: 100, h: 20 } })]),
        ),
      ),
    ).toEqual(['b is about 2 times shorter than a beside it']);
  });
  it('lets a difference of 1px through', () => {
    expect(
      buttonsBeside(screen([btn('a', 0), btn('b', 110, { box: { x: 110, y: 0, w: 100, h: 41 } })])),
    ).toEqual([]);
    expect(
      buttonsBeside(
        screen([btn('a', 0), btn('b', 110, { box: { x: 110, y: 0, w: 100, h: 41.1 } })]),
      ),
    ).toHaveLength(1);
  });
  it('holds only controls in one stack, 0 to 24px apart, in one row, and not fields', () => {
    const tall = (x: number, over: Partial<Item> = {}) =>
      btn('b', x, { box: { x, y: 0, w: 100, h: 60 }, ...over });
    expect(buttonsBeside(screen([btn('a', 0), tall(124)]))).toHaveLength(1);
    expect(buttonsBeside(screen([btn('a', 0), tall(125)]))).toEqual([]);
    expect(buttonsBeside(screen([btn('a', 0), tall(100)]))).toHaveLength(1);
    expect(buttonsBeside(screen([btn('a', 0), tall(99)]))).toEqual([]);
    expect(buttonsBeside(screen([btn('a', 0), tall(110, { field: true })]))).toEqual([]);
    expect(buttonsBeside(screen([btn('a', 0, { field: true }), tall(110)]))).toEqual([]);
    expect(buttonsBeside(screen([btn('a', 0), tall(110, { stack: 'other' })]))).toEqual([]);
    expect(buttonsBeside(screen([btn('a', 0), tall(110, { kind: 'text' })]))).toEqual([]);
    expect(buttonsBeside(screen([btn('a', 0), tall(110, { stack: undefined })]))).toEqual([]);
  });
  it('wants the two to share half the shorter height of a row', () => {
    const at = (y: number) => btn('b', 110, { box: { x: 110, y, w: 100, h: 60 } });
    // a is 0..40 and b starts at y: the overlap is 40 - y, half the shorter is 20
    expect(buttonsBeside(screen([btn('a', 0), at(20)]))).toHaveLength(1);
    expect(buttonsBeside(screen([btn('a', 0), at(21)]))).toEqual([]);
  });
  it('skips the height of two buttons of one group, and of none a group when they differ', () => {
    const tall = (over: Partial<Item>) =>
      btn('b', 110, { box: { x: 110, y: 0, w: 100, h: 60 }, ...over });
    expect(buttonsBeside(screen([btn('a', 0, { group: 'g' }), tall({ group: 'g' })]))).toEqual([]);
    expect(buttonsBeside(screen([btn('a', 0, { group: 'g' }), tall({ group: 'h' })]))).toHaveLength(
      1,
    );
    expect(buttonsBeside(screen([btn('a', 0, { group: 'g' }), tall({})]))).toHaveLength(1);
    expect(buttonsBeside(screen([btn('a', 0), tall({ group: 'g' })]))).toHaveLength(1);
    expect(buttonsBeside(screen([btn('a', 0), tall({})]))).toHaveLength(1);
  });
  it('compares text size past half a pixel, then weight from 100, and only when both have text', () => {
    const f = (b: Partial<Item>) => buttonsBeside(screen([btn('a', 0), btn('b', 110, b)]));
    expect(f({ font: { size: 16.5, weight: 500, family: 'f' } })).toEqual([]);
    const [s] = f({ font: { size: 18, weight: 500, family: 'f' } });
    expect(s.title).toBe('b has a bit bigger text than a beside it');
    expect(s.measured).toBe('text 18px against 16px');
    expect(f({ font: { size: 12, weight: 500, family: 'f' } })[0].title).toBe(
      'b has a quarter smaller text than a beside it',
    );
    expect(f({ font: { size: 16.6, weight: 500, family: 'f' } })).toHaveLength(1);
    const [w] = f({ font: { size: 16, weight: 600, family: 'f' } });
    expect(w.title).toBe('b is bolder than a beside it');
    expect(w.measured).toBe('weight 600 against 500');
    expect(f({ font: { size: 16, weight: 400, family: 'f' } })[0].title).toBe(
      'b is lighter than a beside it',
    );
    expect(f({ font: { size: 16, weight: 599, family: 'f' } })).toEqual([]);
    // a size difference is said, a weight difference with it is not
    expect(f({ font: { size: 18, weight: 700, family: 'f' } })).toHaveLength(1);
    expect(f({ font: undefined })).toEqual([]);
    expect(buttonsBeside(screen([btn('a', 0, { font: undefined }), btn('b', 110)]))).toEqual([]);
  });
  it('compares neighbours in turn along a row of three, and rows of different stacks apart', () => {
    const r = buttonsBeside(
      screen([
        btn('a', 0),
        btn('b', 110, { box: { x: 110, y: 0, w: 100, h: 60 } }),
        btn('c', 220, { box: { x: 220, y: 0, w: 100, h: 60 } }),
      ]),
    );
    expect(titles(r)).toEqual(['b is about 1.5 times taller than a beside it']);
  });
});

describe('placedAlike', () => {
  const box = (id: string, x: number, y: number, w: number, h = 100) =>
    item(id, { kind: 'box', box: { x, y, w, h } });
  const pair = (n: number, y: number, at: number, w = 80) => [
    item(`ok${n}`, {
      kind: 'control',
      explicit: true,
      key: `ok#${n}`,
      stack: `s${n}`,
      box: { x: at, y: y + 10, w: w / 2, h: 30 },
    }),
    item(`no${n}`, {
      kind: 'control',
      explicit: true,
      key: `no#${n}`,
      stack: `s${n}`,
      box: { x: at + w / 2 + 4, y: y + 10, w: w / 2 - 4, h: 30 },
    }),
  ];
  // a 300px box with a pair in it: the pair is `w` wide
  it('names a row that sits another way than most, saying how many places do', () => {
    const items = [
      box('b0', 0, 0, 300),
      ...pair(0, 0, 110),
      box('b1', 0, 200, 300),
      ...pair(1, 200, 110),
      box('b2', 0, 400, 300),
      ...pair(2, 400, 0),
    ];
    const f = placedAlike(screen(items));
    expect(f).toHaveLength(1);
    expect(f[0].title).toBe(
      'ok and no sit at the left here, but in the middle of their box in the other 2 places',
    );
    expect(f[0].measured).toBe('gap 0px before and 220px after the row, left');
    expect(f[0].item).toBe('ok2');
    expect(f[0].rule).toBe('placed-alike');
  });
  it('says the middle for a centred odd one out, one other place in the singular, and a side', () => {
    const items = [
      box('b0', 0, 0, 300),
      ...pair(0, 0, 0),
      box('b1', 0, 200, 300),
      ...pair(1, 200, 110),
    ];
    const f = placedAlike(screen(items));
    expect(f).toHaveLength(1);
    expect(f[0].title).toBe(
      'ok and no sit at the middle here, but at the left of their box in the other 1 place',
    );
    const right = [
      box('b0', 0, 0, 300),
      ...pair(0, 0, 110),
      box('b1', 0, 200, 300),
      ...pair(1, 200, 220),
    ];
    expect(placedAlike(screen(right))[0].title).toContain(
      'at the right here, but in the middle of their box',
    );
  });
  it('lets a tie go to the first, and needs two ways', () => {
    const items = [
      box('b0', 0, 0, 300),
      ...pair(0, 0, 110),
      box('b1', 0, 200, 300),
      ...pair(1, 200, 110),
    ];
    expect(placedAlike(screen(items))).toEqual([]);
    expect(placedAlike(screen([...items.slice(0, 3)]))).toEqual([]);
  });
  it('centres within 4px of each side, and takes the smallest box that holds the row', () => {
    const near = [
      box('b0', 0, 0, 300),
      ...pair(0, 0, 110),
      box('b1', 0, 200, 300),
      ...pair(1, 200, 112),
    ];
    expect(placedAlike(screen(near))).toEqual([]);
    const off = [
      box('b0', 0, 0, 300),
      ...pair(0, 0, 110),
      box('b1', 0, 200, 300),
      ...pair(1, 200, 115.5),
    ];
    expect(placedAlike(screen(off))).toHaveLength(1);
    // a bigger box round the first row too: the smaller wins
    const nested = [
      box('big', -50, -50, 500, 300),
      box('b0', 0, 0, 300),
      ...pair(0, 0, 110),
      box('b1', 0, 200, 300),
      ...pair(1, 200, 0),
      box('b2', 0, 400, 300),
      ...pair(2, 400, 110),
    ];
    const f = placedAlike(screen(nested));
    expect(f).toHaveLength(1);
    expect(f[0].item).toBe('ok1');
  });
  it('ignores a box no wider than the row plus 8, one that does not hold it, and rows of one', () => {
    const tight = [
      box('b0', 0, 0, 88),
      ...pair(0, 0, 4),
      box('b1', 0, 200, 300),
      ...pair(1, 200, 110),
    ];
    expect(placedAlike(screen(tight))).toEqual([]);
    const miss = [
      box('b0', 0, 0, 300, 20),
      ...pair(0, 0, 110),
      box('b1', 0, 200, 300),
      ...pair(1, 200, 0),
    ];
    expect(placedAlike(screen(miss))).toEqual([]);
    const single = [
      item('only', {
        kind: 'control',
        explicit: true,
        key: 'k',
        stack: 's',
        box: { x: 0, y: 0, w: 5, h: 5 },
      }),
    ];
    expect(placedAlike(screen(single))).toEqual([]);
  });
  it('needs explicit names and a stack to take a control into a row', () => {
    const base = [
      box('b0', 0, 0, 300),
      ...pair(0, 0, 110),
      box('b1', 0, 200, 300),
      ...pair(1, 200, 0),
    ];
    expect(placedAlike(screen(base))).toHaveLength(1);
    for (const strip of [
      { explicit: false },
      { key: undefined },
      { stack: undefined },
      { kind: 'text' as const },
    ]) {
      const items = base.map((i) => (i.id === 'ok1' ? { ...i, ...strip } : i));
      expect(placedAlike(screen(items))).toEqual([]);
    }
  });
  it('reads a name without its #number, and a different set of names as another row', () => {
    const other = [
      box('b0', 0, 0, 300),
      ...pair(0, 0, 110),
      box('b1', 0, 200, 300),
      ...pair(1, 200, 0).map((i) => ({ ...i, key: `x${i.key}` })),
    ];
    expect(placedAlike(screen(other))).toEqual([]);
  });
});

describe('aligned', () => {
  const row = item('row', { box: { x: 0, y: 0, w: 300, h: 80 } });
  const piece = (id: string, y: number, h = 20, over: Partial<Item> = {}) =>
    item(id, {
      kind: 'text',
      container: 'row',
      centres: { x: false, y: true },
      box: { x: 0, y, w: 20, h },
      ink: { x: 0, y, w: 20, h },
      ...over,
    });
  it('names the item off the middle line of its row, and says how far in words', () => {
    const f = aligned(screen([row, piece('a', 30), piece('b', 30), piece('c', 31)]));
    expect(f).toHaveLength(1);
    expect(f[0].title).toBe('c is a little lower than the others beside it');
    expect(f[0].measured).toBe("ink centre is 1px from the row's middle line (limit 0.5px)");
    expect(f[0].rule).toBe('aligned');
    expect(aligned(screen([row, piece('a', 30), piece('b', 30), piece('c', 28)]))[0].title).toBe(
      'c is some way higher than the others beside it',
    );
    expect(aligned(screen([row, piece('a', 30), piece('b', 30), piece('c', 30.5)]))).toEqual([]);
  });
  it('takes the middle by the median of the ink centres', () => {
    expect(
      aligned(screen([row, piece('a', 30), piece('b', 31), piece('c', 31)])).map((x) => x.item),
    ).toEqual(['a']);
  });
  it('needs ink, a container, and a y centring, and two or more items', () => {
    const odd = (over: Partial<Item>) =>
      aligned(screen([row, piece('a', 30), piece('b', 30), piece('c', 31, 20, over)]));
    expect(odd({})).toHaveLength(1);
    expect(odd({ ink: undefined })).toEqual([]);
    expect(odd({ container: undefined })).toEqual([]);
    expect(odd({ centres: { x: true, y: false } })).toEqual([]);
    expect(odd({ centres: undefined })).toEqual([]);
    expect(aligned(screen([row, piece('a', 30)]))).toEqual([]);
  });
  it('holds apart two rows of one container, and does not hold a small mark to the middle', () => {
    expect(aligned(screen([row, piece('a', 0), piece('b', 40)]))).toEqual([]);
    // 10px apart of 20px tall overlap exactly half: one row
    expect(
      aligned(screen([row, piece('a', 0), piece('b', 10), piece('c', 10)])).map((x) => x.item),
    ).toEqual(['a']);
    expect(aligned(screen([row, piece('a', 0), piece('b', 11), piece('c', 11)]))).toEqual([]);
    // a mark of under half the tallest is left out, one of exactly half is held
    expect(aligned(screen([row, piece('a', 30), piece('b', 30), piece('dot', 45, 4)]))).toEqual([]);
    expect(
      aligned(screen([row, piece('a', 30), piece('b', 30), piece('dash', 36, 10)])).map(
        (x) => x.item,
      ),
    ).toEqual(['dash']);
    expect(aligned(screen([row, piece('a', 30), piece('b', 30), piece('dash', 35, 9.9)]))).toEqual(
      [],
    );
  });
});

describe('sameSize', () => {
  const chip = (id: string, w: number, h: number, over: Partial<Item> = {}) =>
    item(id, { kind: 'control', group: 'g', box: { x: 0, y: 0, w, h }, ...over });
  it('says how the second of two differs from the first', () => {
    const f = sameSize(screen([chip('a', 100, 40), chip('b', 150, 40)]));
    expect(titles(f)).toEqual(['b is about 1.5 times wider than a beside it']);
    expect(f[0].measured).toBe('width 150px against 100px (limit 1px)');
    expect(f[0].other).toBe('a');
    expect(titles(sameSize(screen([chip('a', 100, 40), chip('b', 100, 20)])))).toEqual([
      'b is about 2 times shorter than a beside it',
    ]);
    expect(sameSize(screen([chip('a', 100, 40), chip('b', 101, 41)]))).toEqual([]);
    expect(sameSize(screen([chip('a', 100, 40)]))).toEqual([]);
  });
  it('names the odd one out of three or more against the usual size', () => {
    const f = sameSize(
      screen([chip('a', 100, 40), chip('b', 100, 40), chip('c', 160, 40), chip('d', 100.5, 40)]),
    );
    expect(titles(f)).toEqual(['c is about 1.6 times wider than the others like it']);
    expect(f[0].measured).toBe('width 160px, the rest 100px (limit 1px)');
    expect(f[0].other).toBeUndefined();
    expect(sameSize(screen([chip('a', 100, 40), chip('b', 100, 40), chip('c', 101, 40)]))).toEqual(
      [],
    );
    expect(
      sameSize(screen([chip('a', 100, 40), chip('b', 100, 40), chip('c', 70, 40)]))[0].title,
    ).toContain('narrower');
    expect(
      sameSize(screen([chip('a', 100, 40), chip('b', 100, 40), chip('c', 100, 60)]))[0].title,
    ).toBe('c is about 1.5 times taller than the others like it');
  });
  it('does not hold a pill to the width of the others, nor a thin bar to anything', () => {
    expect(sameSize(screen([chip('a', 100, 40), chip('b', 150, 40, { hugs: true })]))).toEqual([]);
    expect(sameSize(screen([chip('a', 100, 40), chip('b', 150, 41, { hugs: true })]))).toEqual([]);
    expect(sameSize(screen([chip('a', 100, 40), chip('b', 100, 60, { hugs: true })]))).toHaveLength(
      1,
    );
    const bar = (id: string, w: number, h: number) =>
      item(id, { kind: 'box', group: 'g', box: { x: 0, y: 0, w, h } });
    expect(sameSize(screen([bar('a', 100, 7), bar('b', 200, 7)]))).toEqual([]);
    expect(sameSize(screen([bar('a', 100, 8), bar('b', 200, 8)]))).toHaveLength(1);
    expect(sameSize(screen([bar('a', 100, 40), bar('b', 7, 40)]))).toEqual([]);
  });
  it('holds words that wrap to the height of those with as many lines', () => {
    expect(sameSize(screen([chip('a', 100, 40), chip('b', 100, 60, { lines: 2 })]))).toEqual([]);
    expect(
      sameSize(screen([chip('a', 100, 40, { lines: 2 }), chip('b', 100, 60, { lines: 2 })])),
    ).toHaveLength(1);
    // the width of those wrapping is held to all
    expect(sameSize(screen([chip('a', 100, 40), chip('b', 150, 60, { lines: 2 })]))).toHaveLength(
      1,
    );
  });
  it('keeps icons apart when far, and together when near', () => {
    const icon = (id: string, x: number, y: number, w: number) =>
      item(id, { kind: 'icon', group: 'g', box: { x, y, w, h: 20 } });
    // side by side: 24px gap holds them together, 25px apart does not
    expect(sameSize(screen([icon('a', 0, 0, 20), icon('b', 44, 0, 30)]))).toHaveLength(1);
    expect(sameSize(screen([icon('a', 0, 0, 20), icon('b', 45, 0, 30)]))).toEqual([]);
    // one above another
    expect(sameSize(screen([icon('a', 0, 0, 20), icon('b', 0, 44, 30)]))).toHaveLength(1);
    expect(sameSize(screen([icon('a', 0, 0, 20), icon('b', 0, 45, 30)]))).toEqual([]);
    // sorted by x, then y: a third icon far right does not join the first two
    expect(
      sameSize(screen([icon('c', 200, 30, 40), icon('a', 0, 0, 20), icon('b', 0, 30, 30)])).map(
        (f) => f.item,
      ),
    ).toEqual(['b']);
    // a run of one is dropped
    expect(
      sameSize(screen([icon('a', 0, 0, 20), icon('b', 100, 0, 30), icon('c', 300, 0, 30)])),
    ).toEqual([]);
  });
});

describe('sameEdges', () => {
  const row = (id: string, x: number, y: number, over: Partial<Item> = {}) =>
    item(id, { kind: 'control', stack: 'col', box: { x, y, w: 100, h: 40 }, ...over });
  it('names an item that starts away from the left edge of its stack, in words', () => {
    const f = sameEdges(screen([row('a', 0, 0), row('b', 0, 60), row('c', 5, 120)]));
    expect(titles(f)).toEqual(['c starts some way further right than the others in its stack']);
    expect(f[0].measured).toBe('left edge 5px, the rest 0px (limit 1px)');
    expect(f[0].rule).toBe('same-edges');
    expect(titles(sameEdges(screen([row('a', 5, 0), row('b', 5, 60), row('c', 0, 120)])))).toEqual([
      'c starts some way further left than the others in its stack',
    ]);
    expect(sameEdges(screen([row('a', 0, 0), row('b', 0, 60), row('c', 1, 120)]))).toEqual([]);
  });
  it('lets a stack line up by its middle or its right edge', () => {
    const w = (id: string, x: number, wd: number, y: number) =>
      row(id, x, y, { box: { x, y, w: wd, h: 40 } });
    expect(sameEdges(screen([w('a', 0, 100, 0), w('b', 25, 50, 60), w('c', 25, 50, 120)]))).toEqual(
      [],
    );
    expect(sameEdges(screen([w('a', 0, 100, 0), w('b', 50, 50, 60), w('c', 50, 50, 120)]))).toEqual(
      [],
    );
    expect(
      sameEdges(screen([w('a', 0, 100, 0), w('b', 20, 50, 60), w('c', 50, 50, 120)])),
    ).toHaveLength(2);
  });
  it('judges a side-by-side row not a stack, and a grid of equal widths column by column', () => {
    expect(sameEdges(screen([row('a', 0, 0), row('b', 110, 0), row('c', 220, 5)]))).toEqual([]);
    const grid = [
      row('a', 0, 0),
      row('b', 120, 0),
      row('c', 0, 60),
      row('d', 120, 60),
      row('e', 0, 120),
      row('f', 120, 120),
      row('g', 6, 180),
    ];
    expect(titles(sameEdges(screen(grid)))).toEqual([
      'g starts far further right than the others in its stack',
    ]);
    // a flow of chips of other widths has no edge
    const flow = [
      row('a', 0, 0, { box: { x: 0, y: 0, w: 100, h: 40 } }),
      row('b', 120, 0, { box: { x: 120, y: 0, w: 60, h: 40 } }),
      row('c', 0, 60),
      row('d', 6, 120),
    ];
    expect(sameEdges(screen(flow))).toEqual([]);
    // columns of fewer than three are not judged
    expect(
      sameEdges(screen([row('a', 0, 0), row('b', 120, 0), row('c', 0, 60), row('d', 126, 60)])),
    ).toEqual([]);
  });
  it('takes items within 12px of a column edge for that column, 13px off is another', () => {
    const grid = (x: number) => [
      row('a', 0, 0),
      row('b', 120, 0),
      row('c', 0, 60),
      row('d', 120, 60),
      row('e', x, 120),
      row('f', 120, 120),
    ];
    expect(titles(sameEdges(screen(grid(12))))).toEqual([
      'e starts far further right than the others in its stack',
    ]);
    expect(sameEdges(screen(grid(13)))).toEqual([]);
  });
  it('compares the gaps between neighbours, and leaves out a gap with words between', () => {
    const f = sameEdges(
      screen([row('a', 0, 0), row('b', 0, 50), row('c', 0, 100), row('d', 0, 170)]),
    );
    expect(titles(f)).toEqual([
      'The space above d is about 3 times bigger than between the others',
    ]);
    expect(f[0].measured).toBe('gap 30px, the rest 10px (limit 1px)');
    expect(f[0].rule).toBe('same-gaps');
    expect(
      sameEdges(screen([row('a', 0, 0), row('b', 0, 50), row('c', 0, 100), row('d', 0, 151)])),
    ).toEqual([]);
    expect(
      sameEdges(screen([row('a', 0, 0), row('b', 0, 50), row('c', 0, 100), row('d', 0, 150.9)])),
    ).toEqual([]);
    const word = item('w', { kind: 'text', box: { x: 0, y: 142, w: 50, h: 20 } });
    expect(
      sameEdges(
        screen([row('a', 0, 0), row('b', 0, 50), row('c', 0, 100), row('d', 0, 170), word]),
      ),
    ).toEqual([]);
    const bar = item('bar', { kind: 'box', box: { x: 0, y: 142, w: 50, h: 20 } });
    expect(
      sameEdges(screen([row('a', 0, 0), row('b', 0, 50), row('c', 0, 100), row('d', 0, 170), bar])),
    ).toHaveLength(1);
    const speck = item('s', { kind: 'text', box: { x: 0, y: 142, w: 1, h: 20 } });
    expect(
      sameEdges(
        screen([row('a', 0, 0), row('b', 0, 50), row('c', 0, 100), row('d', 0, 170), speck]),
      ),
    ).toHaveLength(1);
    const away = item('w', { kind: 'text', box: { x: 100, y: 142, w: 50, h: 20 } });
    expect(
      sameEdges(
        screen([row('a', 0, 0), row('b', 0, 50), row('c', 0, 100), row('d', 0, 170), away]),
      ),
    ).toHaveLength(1);
  });
});
