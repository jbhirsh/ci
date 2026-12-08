import { describe, expect, it } from 'vitest';
import { betweenNeighbours, bigControl, iconSize, tapArea, textSizes } from './rules.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'box',
  box: { x: 0, y: 0, w: 100, h: 40 },
  ...over,
});
const screen = (items: Item[], width = 402, over: Partial<Screen> = {}): Screen => ({
  width,
  height: 800,
  items,
  ...over,
});
const titles = (f: { title: string }[]) => f.map((x) => x.title);
const txt = (id: string, size: number, over: Partial<Item> = {}) =>
  item(id, { kind: 'text', font: { size, weight: 400, family: 'f' }, ...over });

describe('textSizes', () => {
  it('passes up to four sizes, warns at five and names the rarest from six', () => {
    const four = [10, 12, 14, 16].map((s) => txt(`t${s}`, s));
    expect(textSizes(screen(four))).toEqual([]);
    const five = [...four, txt('t18', 18)];
    const [w] = textSizes(screen(five));
    expect(w).toEqual({
      rule: 'text-sizes',
      severity: 'warning',
      item: 't10',
      title: 'The screen uses 5 text sizes, the most allowed',
      measured: 'sizes 18, 16, 14, 12, 10px: on a phone, 4 reads more cleanly',
    });
    const six = [
      ...five,
      txt('t20', 20),
      txt('t20b', 20),
      txt('t18b', 18),
      txt('t16b', 16),
      txt('t14b', 14),
      txt('t12b', 12),
    ];
    const f = textSizes(screen(six));
    expect(f).toHaveLength(1);
    expect(f[0].title).toBe('The screen uses 6 text sizes, and t10 is the odd one out');
    expect(f[0].measured).toBe('sizes 20, 18, 16, 14, 12, 10px (at most 5)');
    expect(f[0].severity).toBe('fix');
    expect(f[0].item).toBe('t10');
  });
  it('ignores items with no font', () => {
    expect(textSizes(screen([item('a'), item('b')]))).toEqual([]);
  });
  it('holds each text to the scale, to a twentieth of a pixel', () => {
    const f = textSizes(screen([txt('a', 13), txt('b', 14.04), txt('c', 14.05)]), [12, 14]);
    expect(titles(f)).toEqual([
      "a is in a text size the scale doesn't have",
      "c is in a text size the scale doesn't have",
    ]);
    expect(f[0].measured).toBe('13px, the scale is 12, 14px');
    expect(textSizes(screen([txt('a', 13)]))).toEqual([]);
    expect(textSizes(screen([txt('b', 13.96)]), [14])).toEqual([]);
  });
});

describe('tapArea', () => {
  const control = (w: number, h: number, over: Partial<Item> = {}) =>
    item('c', { kind: 'control', box: { x: 0, y: 0, w, h }, ...over });
  it('wants 44px each way, to half a pixel, of the tap area or the box', () => {
    expect(tapArea(screen([control(43.5, 43.5)]))).toEqual([]);
    const [f] = tapArea(screen([control(43.4, 50)]));
    expect(f.title).toBe('c is too small to tap easily');
    expect(f.measured).toBe('tap area 43.4 by 50px (at least 44)');
    expect(tapArea(screen([control(50, 43.4)]))).toHaveLength(1);
    expect(tapArea(screen([control(20, 20, { tap: { x: 0, y: 0, w: 44, h: 44 } })]))).toEqual([]);
    expect(tapArea(screen([control(60, 60, { tap: { x: 0, y: 0, w: 20, h: 20 } })]))).toHaveLength(
      1,
    );
    expect(tapArea(screen([item('t', { kind: 'text', box: { x: 0, y: 0, w: 5, h: 5 } })]))).toEqual(
      [],
    );
  });
  it('is the phone only: judged by the width, or by the viewport a component was cut from', () => {
    expect(tapArea(screen([control(20, 20)], 520))).toHaveLength(1);
    expect(tapArea(screen([control(20, 20)], 521))).toEqual([]);
    expect(tapArea(screen([control(20, 20)], 300, { viewport: 521 }))).toEqual([]);
    expect(tapArea(screen([control(20, 20)], 900, { viewport: 400 }))).toHaveLength(1);
  });
});

describe('betweenNeighbours: an icon between two pieces', () => {
  const at = (id: string, x: number, over: Partial<Item> = {}) =>
    item(id, { kind: 'text', container: 'row', box: { x, y: 0, w: 40, h: 20 }, ...over });
  const icon = (x: number, over: Partial<Item> = {}) =>
    item('ic', { kind: 'icon', container: 'row', box: { x, y: 0, w: 20, h: 20 }, ...over });
  it('names an icon nearer one side, in words', () => {
    const f = betweenNeighbours(screen([at('L', 0), icon(50), at('R', 90)]));
    expect(f).toHaveLength(1);
    expect(f[0].title).toBe('ic is not centred between L and R: far nearer the left one');
    expect(f[0].measured).toBe('10px from L, 20px from R (limit 1px)');
    expect(f[0].other).toBe('R');
    expect(f[0].rule).toBe('between-neighbours');
    expect(betweenNeighbours(screen([at('L', 0), icon(60), at('R', 90)]))[0].title).toContain(
      'far nearer the right one',
    );
    expect(betweenNeighbours(screen([at('L', 0), icon(55), at('R', 90)]))).toEqual([]);
    expect(betweenNeighbours(screen([at('L', 0), icon(54.25), at('R', 90)]))[0].title).toContain(
      ': a little nearer the left one',
    );
    expect(betweenNeighbours(screen([at('L', 0), icon(55.5), at('R', 90)]))).toEqual([]);
    expect(betweenNeighbours(screen([at('L', 0), icon(55.6), at('R', 90)]))).toHaveLength(1);
  });
  it('needs a piece on each side within 48px, that is not a control, in the same container', () => {
    const base = [at('L', 0), icon(50), at('R', 90)];
    expect(betweenNeighbours(screen(base))).toHaveLength(1);
    expect(
      betweenNeighbours(screen([at('L', 0, { kind: 'control' }), icon(50), at('R', 90)])),
    ).toEqual([]);
    expect(
      betweenNeighbours(screen([at('L', 0), icon(50), at('R', 90, { kind: 'control' })])),
    ).toEqual([]);
    expect(
      betweenNeighbours(screen([at('L', 0, { container: 'x' }), icon(50), at('R', 90)])),
    ).toEqual([]);
    expect(
      betweenNeighbours(screen([at('L', 0), icon(50), at('R', 90, { container: 'x' })])),
    ).toEqual([]);
    expect(betweenNeighbours(screen([icon(50), at('R', 90)]))).toEqual([]);
    expect(betweenNeighbours(screen([at('L', 0), icon(50)]))).toEqual([]);
    // 48px reach: left at 50 - 48 = 2 → its right edge 40 → 10px; try gap 48 and 49
    expect(betweenNeighbours(screen([at('L', -38), icon(50), at('R', 90)]))).toHaveLength(1);
    expect(betweenNeighbours(screen([at('L', -39), icon(50), at('R', 90)]))).toEqual([]);
    expect(betweenNeighbours(screen([at('L', 0), icon(50), at('R', 118)]))).toHaveLength(1);
    expect(betweenNeighbours(screen([at('L', 0), icon(50), at('R', 119)]))).toEqual([]);
    // only what is in its row, and not a box
    expect(
      betweenNeighbours(
        screen([at('L', 0, { box: { x: 0, y: 30, w: 40, h: 20 } }), icon(50), at('R', 90)]),
      ),
    ).toEqual([]);
    expect(betweenNeighbours(screen([at('L', 0, { kind: 'box' }), icon(50), at('R', 90)]))).toEqual(
      [],
    );
    expect(
      betweenNeighbours(
        screen([at('L', 0, { box: { x: 0, y: 0, w: 0, h: 20 } }), icon(50), at('R', 90)]),
      ),
    ).toEqual([]);
  });
  it('leaves an icon of a family of three alone', () => {
    const fam = (id: string, x: number) => icon(x, { group: 'g' });
    expect(
      betweenNeighbours(
        screen([
          at('L', 0),
          { ...fam('a', 50), id: 'a' },
          at('R', 90),
          { ...fam('b', 300), id: 'b' },
          { ...fam('c', 340), id: 'c' },
        ]),
      ).filter((f) => f.item === 'a'),
    ).toEqual([]);
    expect(
      betweenNeighbours(
        screen([
          at('L', 0),
          { ...icon(50, { group: 'g' }), id: 'a' },
          at('R', 90),
          { ...icon(300, { group: 'g' }), id: 'b' },
        ]),
      ).filter((f) => f.item === 'a'),
    ).toHaveLength(1);
  });
  it('touches the edge of a piece at half a pixel as beside it', () => {
    // the left piece's right edge is 0.5px past the icon's left: still beside
    const f = betweenNeighbours(screen([at('L', 10.5), icon(50), at('R', 90)]));
    expect(f).toHaveLength(1);
    expect(f[0].measured).toBe('-0.5px from L, 20px from R (limit 1px)');
  });
});

describe('betweenNeighbours: a row of alike items', () => {
  const chip = (id: string, x: number, y = 0, over: Partial<Item> = {}) =>
    item(id, { kind: 'control', group: 'g', stack: 's', box: { x, y, w: 40, h: 20 }, ...over });
  it('names a gap that differs from the usual one in its row', () => {
    const f = betweenNeighbours(
      screen([chip('a', 0), chip('b', 50), chip('c', 100), chip('d', 170)]),
    );
    expect(f).toHaveLength(1);
    expect(f[0].title).toBe(
      'The space before d is about 3 times bigger than between the others in its section',
    );
    expect(f[0].measured).toBe('gap 30px, the rest 10px (limit 1px)');
    expect(f[0].other).toBe('c');
    expect(
      betweenNeighbours(screen([chip('a', 0), chip('b', 50), chip('c', 100), chip('d', 151)])),
    ).toEqual([]);
    expect(
      betweenNeighbours(screen([chip('a', 0), chip('b', 50), chip('c', 100), chip('d', 152)])),
    ).toHaveLength(1);
  });
  it('needs three alike and two gaps, and sorts a row by x', () => {
    expect(betweenNeighbours(screen([chip('a', 0), chip('b', 100)]))).toEqual([]);
    expect(betweenNeighbours(screen([chip('a', 0), chip('b', 100), chip('c', 0, 50)]))).toEqual([]);
    expect(
      betweenNeighbours(screen([chip('d', 170), chip('c', 100), chip('a', 0), chip('b', 50)])).map(
        (x) => x.item,
      ),
    ).toEqual(['d']);
  });
  it('keeps rows apart by y, a box out of it, and sections by stack or container', () => {
    const rows = [
      chip('a', 0),
      chip('b', 50),
      chip('c', 100),
      chip('a2', 0, 40),
      chip('b2', 90, 40),
      chip('c2', 180, 40),
    ];
    expect(betweenNeighbours(screen(rows)).map((x) => x.item)).toEqual(['b2', 'c2']);
    const sameRowButNotSection = [
      chip('a', 0),
      chip('b', 50),
      chip('c', 100),
      chip('x', 300, 0, { stack: 'other' }),
    ];
    expect(betweenNeighbours(screen(sameRowButNotSection))).toEqual([]);
    const noStack = (id: string, x: number) => chip(id, x, 0, { stack: undefined, container: 'k' });
    expect(
      betweenNeighbours(
        screen([noStack('a', 0), noStack('b', 50), noStack('c', 100), noStack('d', 170)]),
      ),
    ).toHaveLength(1);
    expect(
      betweenNeighbours(
        screen([
          noStack('a', 0),
          noStack('b', 50),
          noStack('c', 100),
          { ...noStack('d', 170), container: 'z' },
        ]),
      ),
    ).toEqual([]);
    const boxes = [chip('a', 0), chip('b', 50), chip('c', 100), chip('d', 170, 0, { kind: 'box' })];
    expect(betweenNeighbours(screen(boxes))).toEqual([]);
  });
  it('groups controls with no group by their size, and leaves other pieces with no group out', () => {
    const plain = (id: string, x: number, over: Partial<Item> = {}) =>
      chip(id, x, 0, { group: undefined, ...over });
    expect(
      betweenNeighbours(screen([plain('a', 0), plain('b', 50), plain('c', 100), plain('d', 170)])),
    ).toHaveLength(1);
    expect(
      betweenNeighbours(
        screen([
          plain('a', 0),
          plain('b', 50),
          plain('c', 100),
          plain('d', 170, { box: { x: 170, y: 0, w: 41, h: 20 } }),
        ]),
      ),
    ).toEqual([]);
    expect(
      betweenNeighbours(
        screen([
          plain('a', 0, { kind: 'text' }),
          plain('b', 50, { kind: 'text' }),
          plain('c', 100, { kind: 'text' }),
          plain('d', 170, { kind: 'text' }),
        ]),
      ),
    ).toEqual([]);
  });
});

describe('iconSize', () => {
  const ic = (h: number, over: Partial<Item> = {}) =>
    item('ic', { kind: 'icon', container: 'row', box: { x: 200, y: 0, w: h, h }, ...over });
  // the word ends at 190, 10px left of the icon
  const word = (size: number, over: Partial<Item> = {}) =>
    txt('w', size, { container: 'row', box: { x: 170, y: 0, w: 20, h: 20 }, ...over });
  const wordAt = (x: number) => word(20, { box: { x, y: 0, w: 20, h: 20 } });
  it('wants an icon 0.8 to 1.8 times the text beside it', () => {
    expect(iconSize(screen([ic(16), word(20)]))).toEqual([]);
    const [f] = iconSize(screen([ic(15.9), word(20)]));
    expect(f.title).toBe('ic is a quarter smaller than the text beside it');
    expect(f.measured).toBe('15.9px tall beside 20px text (between 0.8 and 1.8 times)');
    expect(f.other).toBe('w');
    expect(iconSize(screen([ic(36), word(20)]))).toEqual([]);
    expect(iconSize(screen([ic(36.1), word(20)]))).toHaveLength(1);
    expect(iconSize(screen([ic(60), word(20)]))[0].title).toBe(
      'ic is about 3 times bigger than the text beside it',
    );
  });
  it('reads the text on either side within 16px, in its own container, with a font', () => {
    // left of the icon: its right edge 16px short of the icon's left (200) is in reach, 17px is not
    expect(iconSize(screen([ic(60), wordAt(164)]))).toHaveLength(1);
    expect(iconSize(screen([ic(60), wordAt(163)]))).toEqual([]);
    // right of the icon (ends at 260)
    expect(iconSize(screen([ic(60), wordAt(276)]))).toHaveLength(1);
    expect(iconSize(screen([ic(60), wordAt(277)]))).toEqual([]);
    expect(iconSize(screen([ic(60), word(20, { container: 'x' })]))).toEqual([]);
    expect(iconSize(screen([ic(60), word(20, { font: undefined })]))).toEqual([]);
    expect(iconSize(screen([ic(60), word(20, { kind: 'icon' })]))).toEqual([]);
    expect(iconSize(screen([ic(60)]))).toEqual([]);
    expect(iconSize(screen([word(20)]))).toEqual([]);
  });
});

describe('bigControl', () => {
  const c = (w: number, h: number, over: Partial<Item> = {}) =>
    item('c', { kind: 'control', iconOnly: true, box: { x: 0, y: 0, w, h }, ...over });
  it('names an icon button drawn over 40px each way, and not over 96px wide', () => {
    const [f] = bigControl(screen([c(41, 41)]));
    expect(f.title).toBe('c is drawn much bigger than a small control needs to be');
    expect(f.measured).toBe(
      '41 by 41px drawn (over 40px each way: draw about 24 to 32px and give it a 44px tap area)',
    );
    expect(bigControl(screen([c(40, 41)]))).toEqual([]);
    expect(bigControl(screen([c(41, 40)]))).toEqual([]);
    expect(bigControl(screen([c(96, 50)]))).toHaveLength(1);
    expect(bigControl(screen([c(97, 50)]))).toEqual([]);
    expect(bigControl(screen([c(50, 50, { iconOnly: false })]))).toEqual([]);
    expect(bigControl(screen([c(50, 50, { kind: 'box' })]))).toEqual([]);
  });
});
