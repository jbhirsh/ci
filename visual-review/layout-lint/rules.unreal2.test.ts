// The layout rules' edges and orders that a plain unit test pins (mutation testing, ci#250): the
// exact boundary of each comparison, the nearest of several candidates, and the guards that keep a
// stray piece out of a rule. Part of the plain-test set: no browser.

import { describe, expect, it } from 'vitest';
import {
  aligned,
  betweenNeighbours,
  centred,
  iconSize,
  labelField,
  matchesMock,
  onScreen,
  overlapping,
  padded,
  placedAlike,
  sameEdges,
  sameSize,
  textSizes,
} from './rules.ts';
import type { Box, Item, Screen } from './types.ts';

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'box',
  box: { x: 0, y: 0, w: 100, h: 40 },
  ...over,
});
const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
const screen = (items: Item[], over: Partial<Screen> = {}): Screen => ({
  width: 402,
  height: 800,
  items,
  ...over,
});
const titles = (fs: { title: string }[]) => fs.map((f) => f.title);

describe('make: a deliberate mark applies only to its own rule', () => {
  it('ignores a mark for another rule and reads the one for this rule', () => {
    const over = box(380, 0, 50, 20);
    const marked = item('a', {
      box: over,
      ok: [
        { rule: 'tap-area', reason: 'other' },
        { rule: 'on-screen', reason: 'mine' },
      ],
    });
    const [f] = onScreen(screen([marked]));
    expect(f).toMatchObject({ severity: 'deliberate', reason: 'mine' });
    const other = item('b', { box: over, ok: [{ rule: 'tap-area', reason: 'other' }] });
    expect(onScreen(screen([other]))[0]).toMatchObject({ severity: 'fix', reason: undefined });
  });
});

describe('padded: what a card holds', () => {
  const card = (over: Partial<Item> = {}) =>
    item('card', {
      paint: { bg: 'rgb(255, 0, 0)', border: '', radius: 8 },
      box: box(0, 0, 200, 100),
      ...over,
    });
  const nest = (id: string, b: Box) =>
    item(id, { travel: true, paint: { bg: 'rgb(0, 255, 0)', border: '', radius: 4 }, box: b });

  it('does not count a painted text that is its own container as a piece of itself', () => {
    const own = card({ kind: 'text', container: 'card' });
    const word = item('word', { kind: 'text', container: 'card', box: box(20, 20, 100, 60) });
    expect(padded(screen([own, word]))).toEqual([]);
    // it is not a piece of itself: a word hard against its edge still has no room there
    const close = item('word', { kind: 'text', container: 'card', box: box(2, 20, 100, 60) });
    expect(titles(padded(screen([own, close])))).toEqual(['card has no room on its left side']);
  });

  it('counts a picture only when it is not inside a nested painted box, which holds it', () => {
    // the nested box has 20px above and 20.5px below: even to the half pixel allowed
    const nested = nest('nested', box(20, 20, 100, 59.5));
    // the picture lies half a pixel past the nested box's top edge, within the tolerance
    const picture = item('picture', { kind: 'image', box: box(30, 19.5, 10, 10) });
    expect(padded(screen([card(), nested, picture]))).toEqual([]);
  });

  it('counts a nested box only when it is not inside another nested box', () => {
    const outer = nest('outer', box(20, 20, 100, 59.5));
    const inner = nest('inner', box(30, 19.5, 50, 10));
    expect(padded(screen([card(), outer, inner]))).toEqual([]);
  });

  it('reads the side with less room, and a tie to the first side', () => {
    const word = item('word', { kind: 'text', container: 'card', box: box(2, 20, 100, 60) });
    const [f] = padded(screen([card(), word]));
    expect(f.title).toBe('card has no room on its left side');
  });
});

describe('centred: a piece another piece is drawn over', () => {
  const holder = item('c', { box: box(0, 100, 100, 100) });
  const mark = item('mark', {
    kind: 'icon',
    container: 'c',
    centres: { x: true, y: true },
    box: box(10, 110, 10, 10),
    ink: box(10, 110, 10, 10),
  });
  const count = (...over: Item[]) => centred(screen([holder, mark, ...over])).length;
  const other = (b: Box) => item('other', { box: b });

  it('is judged when nothing lies over it', () => {
    expect(count()).toBe(1);
  });

  it('is judged when the other piece lies wholly inside it, or wholly round it', () => {
    expect(count(other(box(10, 150, 20, 20)))).toBe(1);
    expect(count(other(box(-10, 90, 120, 120)))).toBe(1);
  });

  it('is not judged when a piece covers a tenth of it or more, and is when it covers less', () => {
    expect(count(other(box(50, 150, 100, 100)))).toBe(0);
    expect(count(other(box(50, 190, 100, 100)))).toBe(1);
    expect(count(other(box(0, 190, 100, 50)))).toBe(0);
    expect(count(other(box(0, 191, 100, 50)))).toBe(1);
  });

  it('is judged when a piece beyond it on both axes only has a product of two gaps', () => {
    expect(count(other(box(300, 300, 50, 50)))).toBe(1);
  });

  it('counts a piece half a pixel past its edge as inside it, and a piece further out as over it', () => {
    expect(count(other(box(-0.5, 120, 50, 50)))).toBe(1);
    expect(count(other(box(20, 99.5, 50, 50)))).toBe(1);
    expect(count(other(box(50.5, 120, 50, 50)))).toBe(1);
    expect(count(other(box(20, 150.5, 50, 50)))).toBe(1);
    expect(count(other(box(-20, 120, 50, 50)))).toBe(0);
    expect(count(other(box(20, 90, 50, 50)))).toBe(0);
    expect(count(other(box(60, 120, 50, 50)))).toBe(0);
    expect(count(other(box(20, 170, 50, 50)))).toBe(0);
  });
});

describe('centred: a piece the screen edge cuts', () => {
  const holder = item('c', { box: box(-50, -50, 600, 1000) });
  const at = (b: Box) =>
    centred(
      screen([
        holder,
        item('mark', {
          kind: 'icon',
          container: 'c',
          centres: { x: true, y: true },
          box: b,
          ink: b,
        }),
      ]),
    ).length;

  it('measures a piece up to half a pixel past each edge and not beyond', () => {
    expect(at(box(100, -0.5, 10, 10))).toBe(1);
    expect(at(box(100, -0.51, 10, 10))).toBe(0);
    expect(at(box(100, 790.5, 10, 10))).toBe(1);
    expect(at(box(100, 790.51, 10, 10))).toBe(0);
    expect(at(box(-0.5, 100, 10, 10))).toBe(1);
    expect(at(box(-0.51, 100, 10, 10))).toBe(0);
    expect(at(box(-5, 100, 10, 10))).toBe(0);
    expect(at(box(392.5, 100, 10, 10))).toBe(1);
    expect(at(box(392.51, 100, 10, 10))).toBe(0);
    expect(at(box(392, 100, 10, 10))).toBe(1);
    expect(at(box(390, 100, 20, 10))).toBe(0);
  });
});

describe('placedAlike', () => {
  let n = 0;
  const control = (key: string, stack: string, b: Box): Item =>
    item(`c${n++}`, { kind: 'control', explicit: true, key, stack, box: b });
  const frame = (b: Box): Item => item(`f${n++}`, { box: b });
  const labels = (fs: { title: string }[]) => titles(fs);

  it('compares a row of one control with the other such rows', () => {
    const items = [
      frame(box(0, 0, 400, 60)),
      control('save#1', 's1', box(10, 10, 100, 40)),
      frame(box(0, 100, 400, 60)),
      control('save#1', 's2', box(150, 110, 100, 40)),
    ];
    expect(placedAlike(screen(items))).toEqual([]);
  });

  it('names a row by its keys without their number, and only at the end of the key', () => {
    const items = [
      frame(box(0, 0, 400, 60)),
      control('a#1b#2', 's1', box(10, 10, 80, 40)),
      control('c#1', 's1', box(100, 10, 80, 40)),
      frame(box(0, 100, 400, 60)),
      control('a#1b#3', 's2', box(110, 110, 80, 40)),
      control('c#2', 's2', box(210, 110, 80, 40)),
    ];
    expect(labels(placedAlike(screen(items)))).toEqual([
      'a#1b and c sit at the middle here, but at the left of their box in the other 1 place',
    ]);
  });

  it('puts a row in the smallest box round it that reaches its top and its bottom', () => {
    const rowA = [
      control('x#1', 's1', box(10, 100, 100, 40)),
      control('y#1', 's1', box(120, 104, 100, 40)),
    ];
    const rowB = [
      frame(box(0, 300, 400, 80)),
      control('x#2', 's2', box(95, 310, 100, 40)),
      control('y#2', 's2', box(205, 310, 100, 40)),
    ];
    const big = frame(box(0, 90, 400, 80));
    // a box that starts below the row's top, or ends above the row's foot, is not round it
    const starts = frame(box(0, 102, 230, 45));
    const ends = frame(box(0, 90, 230, 52));
    for (const odd of [starts, ends]) {
      const found = placedAlike(screen([big, odd, ...rowA, ...rowB]));
      expect(labels(found)).toEqual([
        'x and y sit at the middle here, but at the left of their box in the other 1 place',
      ]);
    }
  });

  it('does not take a piece that is not a box for the box round a row', () => {
    const wide = item('wide', { kind: 'text', box: box(0, 0, 400, 60) });
    const items = [
      wide,
      control('x#1', 's1', box(10, 10, 100, 40)),
      control('y#1', 's1', box(120, 10, 100, 40)),
      frame(box(0, 100, 400, 60)),
      control('x#2', 's2', box(95, 110, 100, 40)),
      control('y#2', 's2', box(205, 110, 100, 40)),
    ];
    expect(placedAlike(screen(items))).toEqual([]);
  });

  it('takes the smaller of two boxes round a row, the first of two of one size', () => {
    const row = (stack: string, y: number, x: number) => [
      control('x#1', stack, box(x, y, 60, 40)),
      control('y#1', stack, box(x + 70, y, 60, 40)),
    ];
    const other = [frame(box(0, 300, 400, 60)), ...row('s2', 310, 135)];
    const small = frame(box(100, 100, 300, 60));
    const large = frame(box(0, 90, 350, 80));
    // the small box puts the row on the left, the large one in the middle
    const sizes = (items: Item[]) => labels(placedAlike(screen([...items, ...other])));
    const a = row('s1', 110, 110);
    expect(sizes([large, small, ...a])).toEqual(sizes([small, large, ...a]));
    expect(sizes([large, small, ...a])).toEqual([
      'x and y sit at the middle here, but at the left of their box in the other 1 place',
    ]);
    // two of one area: the first one wins
    const twin = frame(box(100, 100, 300, 60));
    const twin2 = frame(box(0, 100, 300, 60));
    const placed = (first: Item, second: Item) => sizes([first, second, ...row('s1', 110, 110)]);
    expect(placed(twin, twin2)).toEqual([
      'x and y sit at the middle here, but at the left of their box in the other 1 place',
    ]);
    expect(placed(twin2, twin)).toEqual([
      'x and y sit at the middle here, but at the right of their box in the other 1 place',
    ]);
    // a tall narrow box and a short wide one of different area: the smaller area wins
    const tall = frame(box(0, 50, 300, 300));
    const flat = frame(box(0, 90, 350, 80));
    expect(sizes([tall, flat, ...a])).toEqual(sizes([flat, tall, ...a]));
  });

  it('says nothing when no row has a box round it', () => {
    const items = [
      control('x#1', 's1', box(10, 10, 100, 40)),
      control('y#1', 's1', box(120, 10, 100, 40)),
      control('x#2', 's2', box(10, 110, 100, 40)),
      control('y#2', 's2', box(120, 110, 100, 40)),
    ];
    expect(placedAlike(screen(items))).toEqual([]);
  });
});

describe('aligned: rows and their middle line', () => {
  const ink = (id: string, b: Box): Item =>
    item(id, { kind: 'text', container: 'c', centres: { x: true, y: true }, box: b, ink: b });

  it('puts two inks in one row when they overlap by half the smaller one', () => {
    const found = aligned(screen([ink('a', box(0, 0, 10, 20)), ink('b', box(20, 12, 10, 12))]));
    expect(titles(found)).toEqual(['a is far higher than the others beside it']);
  });

  it('measures from the middle of the middle one, found by number', () => {
    const items = [
      ink('A', box(0, 0, 10, 210)),
      ink('B', box(20, 1, 10, 110)),
      ink('C', box(40, 2, 10, 156)),
    ];
    const found = aligned(screen(items));
    expect(titles(found)).toEqual([
      'A is far lower than the others beside it',
      'B is far higher than the others beside it',
    ]);
    expect(found.map((f) => f.measured)).toEqual([
      "ink centre is 25px from the row's middle line (limit 0.5px)",
      "ink centre is -24px from the row's middle line (limit 0.5px)",
    ]);
  });

  it('leaves a lone piece and a lone main piece alone', () => {
    expect(aligned(screen([ink('a', box(0, 0, 10, 20))]))).toEqual([]);
    expect(aligned(screen([ink('a', box(0, 0, 10, 20)), ink('dot', box(20, 8, 4, 4))]))).toEqual(
      [],
    );
  });
});

describe('sameSize: groups and their neighbours', () => {
  const grouped = (id: string, b: Box, over: Partial<Item> = {}): Item =>
    item(id, { group: 'g', box: b, ...over });

  it('compares boxes in a group that lie far apart', () => {
    const found = sameSize(
      screen([grouped('a', box(0, 0, 100, 40)), grouped('b', box(200, 0, 120, 40))]),
    );
    expect(titles(found)).toEqual(['b is a quarter wider than a beside it']);
  });

  it('holds a thin non-box piece to its neighbours', () => {
    const thin = (id: string, h: number) => grouped(id, box(0, 0, 100, h), { kind: 'control' });
    const found = sameSize(screen([thin('a', 4), thin('b', 6)]));
    expect(titles(found)).toEqual(['b is about 1.5 times taller than a beside it']);
  });

  it('sorts icons by place, left to right and then top down', () => {
    const icon = (id: string, x: number, y: number, w = 10) =>
      grouped(id, box(x, y, w, 10), { kind: 'icon' });
    const found = sameSize(
      screen([icon('i0', 0, 0), icon('i2', 0, 100, 14), icon('i1', 0, 14), icon('i3', 0, 30, 14)]),
    );
    expect(titles(found)).toEqual(['i3 is about 1.4 times wider than the others like it']);
  });

  it('puts icons that only touch top to bottom in one run, by their vertical gap', () => {
    const icon = (id: string, x: number, y: number, w: number) =>
      grouped(id, box(x, y, w, 10), { kind: 'icon' });
    const found = sameSize(screen([icon('a', 0, 0, 10), icon('b', 100, 10, 14)]));
    expect(titles(found)).toEqual(['b is about 1.4 times wider than a beside it']);
  });

  it('keeps the lines a control runs over apart, and reads no lines as one', () => {
    const control = (id: string, h: number, lines?: number) =>
      grouped(id, box(0, 0, 100, h), { kind: 'control', lines });
    const found = sameSize(
      screen([control('a', 40), control('b', 80, 2), control('c', 41, 1), control('d', 90, 2)]),
    );
    expect(titles(found)).toEqual(['d is a bit taller than b beside it']);
    const plain = sameSize(screen([control('a', 40), control('b', 80, 2)]));
    expect(plain).toEqual([]);
  });
});

describe('sameEdges: columns, lines and the gaps between', () => {
  const chip = (id: string, x: number, y: number, w = 100, h = 20): Item =>
    item(id, { kind: 'text', stack: 's', box: box(x, y, w, h) });

  it('reads a grid as columns when its widths differ by no more than the limit', () => {
    const items = [
      chip('a1', 0, 0),
      chip('a2', 0, 30),
      chip('a3', 0, 60),
      chip('b1', 150, 0),
      chip('b2', 155, 30, 101),
      chip('b3', 150, 60),
    ];
    expect(titles(sameEdges(screen(items)))).toEqual([
      'b2 starts some way further right than the others in its stack',
    ]);
  });

  it('counts a stack as lined up by its middle when the middles differ by the limit', () => {
    const items = [chip('a', 0, 0, 100), chip('b', 10, 30, 80), chip('c', 11, 60, 80)];
    expect(sameEdges(screen(items)).filter((f) => f.rule === 'same-edges')).toEqual([]);
  });

  describe('a gap with a piece between the two', () => {
    // a 30px gap above the second chip: the others are 10px
    const stack = (aw = 100, bw = 100, ax = 0, bx = 0) => [
      chip('a', ax, 0, aw, 20),
      chip('b', bx, 50, bw, 20),
      chip('c', bx, 80, bw, 20),
      chip('d', bx, 110, bw, 20),
    ];
    const odd = (between: Box | undefined, aw = 100, bw = 100, ax = 0, bx = 0) => {
      const extra = between
        ? [item('between', { kind: 'text', box: between }), ...stack(aw, bw, ax, bx)]
        : stack(aw, bw, ax, bx);
      return titles(sameEdges(screen(extra)).filter((f) => f.rule === 'same-gaps'));
    };
    const flagged = ['The space above b is about 3 times bigger than between the others'];

    it('is not a gap between neighbours', () => {
      expect(odd(undefined)).toEqual(flagged);
      expect(odd(box(10, 25, 20, 10))).toEqual([]);
    });

    it('needs the piece to have a width and height over a pixel', () => {
      expect(odd(box(10, 25, 1, 10))).toEqual(flagged);
      expect(odd(box(10, 25, 20, 1))).toEqual(flagged);
    });

    it('needs it to start no higher than a pixel above the first one and end no lower than a pixel below the second', () => {
      expect(odd(box(10, 19, 20, 10))).toEqual([]);
      expect(odd(box(10, 18, 20, 10))).toEqual(flagged);
      expect(odd(box(10, 41, 20, 10))).toEqual([]);
      expect(odd(box(10, 42, 20, 10))).toEqual(flagged);
    });

    it('needs it to start before the right edge of the wider one and end after the left edge of the left one', () => {
      expect(odd(box(90, 25, 20, 10), 80, 100)).toEqual([]);
      expect(odd(box(90, 25, 20, 10), 100, 80)).toEqual([]);
      expect(odd(box(100, 25, 20, 10))).toEqual(flagged);
      expect(odd(box(-10, 25, 20, 10), 100, 100, 0, 20)).toEqual([]);
      expect(odd(box(-30, 25, 20, 10), 100, 100, 0, 20)).toEqual(flagged);
      expect(odd(box(-20, 25, 20, 10), 100, 100, 0, 20)).toEqual(flagged);
    });
  });

  it('takes the usual gap from the plain gaps alone', () => {
    // two gaps of 30 with a piece in each, then one of 10: the 10 is the usual one
    const items = [
      chip('a', 0, 0),
      chip('b', 0, 50),
      chip('c', 0, 100),
      chip('d', 0, 130),
      item('p1', { kind: 'text', box: box(10, 25, 20, 10) }),
      item('p2', { kind: 'text', box: box(10, 75, 20, 10) }),
    ];
    expect(sameEdges(screen(items)).filter((f) => f.rule === 'same-gaps')).toEqual([]);
  });
});

describe('textSizes: the scale', () => {
  it('holds a size to the scale to within less than a twentieth of a pixel', () => {
    const text = item('t', { kind: 'text', font: { size: 0.05, weight: 400, family: 'x' } });
    expect(titles(textSizes(screen([text]), [0]))).toEqual([
      "t is in a text size the scale doesn't have",
    ]);
  });
});

describe('beside: the nearest piece on each side', () => {
  const icon = (b: Box, over: Partial<Item> = {}): Item =>
    item('icon', { kind: 'icon', container: 'row', box: b, ...over });
  const word = (id: string, b: Box, over: Partial<Item> = {}): Item =>
    item(id, {
      kind: 'text',
      container: 'row',
      box: b,
      font: { size: 14, weight: 400, family: 'x' },
      ...over,
    });
  const between = (items: Item[]) => titles(betweenNeighbours(screen(items)));

  it('takes the nearest on the left whatever the order they come in', () => {
    const l1 = word('L1', box(40, 0, 10, 20));
    const l2 = word('L2', box(0, 0, 48, 20));
    const r = word('R', box(110, 0, 20, 20));
    const want = ['icon is not centred between L1 and R: far nearer the left one'];
    expect(between([icon(box(60, 0, 20, 20)), l1, l2, r])).toEqual(want);
    expect(between([icon(box(60, 0, 20, 20)), l2, l1, r])).toEqual(want);
  });

  it('takes the nearest on the right whatever the order they come in', () => {
    const l = word('L', box(30, 0, 20, 20));
    const r1 = word('R1', box(125, 0, 10, 20));
    const r2 = word('R2', box(100, 0, 10, 20));
    const want = ['icon is not centred between L and R2: far nearer the left one'];
    expect(between([icon(box(60, 0, 20, 20)), l, r1, r2])).toEqual(want);
    expect(between([icon(box(60, 0, 20, 20)), l, r2, r1])).toEqual(want);
  });

  it('takes a neighbour half a pixel over the icon as beside it', () => {
    const l = word('L', box(45, 0, 20, 20));
    const r = word('R', box(119.5, 0, 20, 20));
    expect(between([icon(box(100, 0, 20, 20)), l, r])).toHaveLength(1);
  });

  it('does not take a piece with no width, nor the icon itself, for a neighbour', () => {
    const zero = word('zero', box(145, 0, 0, 20));
    expect(titles(iconSize(screen([icon(box(100, 0, 40, 40)), zero])))).toEqual([]);
    const tiny = icon(box(100, 0, 0.4, 10));
    const l = word('L', box(60, 0, 30, 10));
    const r = word('R', box(130, 0, 30, 10));
    expect(between([tiny, l, r])).toHaveLength(1);
  });
});

describe('labelField: the label is the nearest piece on the left', () => {
  const field = item('field', {
    box: box(200, 0, 60, 30),
    paint: { bg: '', border: '1px', radius: 4 },
  });
  const value = item('value', {
    kind: 'text',
    box: box(210, 5, 40, 20),
    font: { size: 20, weight: 400, family: 'x' },
  });
  const label = (id: string, b: Box, size: number) =>
    item(id, { kind: 'text', box: b, font: { size, weight: 400, family: 'x' } });

  it('reads the label from the right of those on the left', () => {
    const far = label('far', box(140, 0, 20, 30), 30);
    const near = label('near', box(165, 0, 30, 30), 12);
    for (const labels of [
      [far, near],
      [near, far],
    ]) {
      const found = labelField(screen([field, value, ...labels]));
      expect(titles(found)).toEqual(['value is about 1.7 times bigger than its label near']);
    }
  });
});

describe('overlapping: each pair of pieces', () => {
  it('names the later piece against the earlier one it overlaps', () => {
    const a = item('a', { kind: 'control', box: box(0, 0, 50, 20) });
    const b = item('b', { kind: 'control', box: box(30, 10, 50, 20) });
    const c = item('c', { kind: 'control', box: box(200, 0, 50, 20) });
    expect(titles(overlapping(screen([a, b, c])))).toEqual(['b overlaps a']);
  });
});

describe('matchesMock: colours as the page reads them', () => {
  const piece = (bg: string, color = 'rgb(255, 255, 255)'): Item =>
    item('Title', {
      kind: 'text',
      key: 'Title#1',
      style: { color, bg, border: '', radius: 0 },
    });
  const diff = (a: string, b: string) => matchesMock(screen([piece(b)]), screen([piece(a)])).length;

  it('takes only a whole rgb or rgba text as a colour', () => {
    expect(diff('x rgb(255, 0, 0)', '')).toBe(0);
    expect(diff('rgb(255, 0, 0) x', '')).toBe(0);
    expect(diff('rgb(255, 0, 0)', '')).toBe(1);
  });

  it('trims the text and drops its empty words', () => {
    expect(diff(' rgb(255, 0, 0) ', 'rgb(255, 0, 0)')).toBe(0);
    expect(diff('rgb( 255, 0, 0)', 'rgb(255, 0, 0)')).toBe(0);
    expect(diff('rgba(255 0 0 / 0.5)', 'rgba(255, 0, 0, 0.5)')).toBe(0);
  });

  it('tells colours a step apart in a channel, or in alpha, from the same one', () => {
    expect(diff('rgb(255, 0, 0)', 'rgb(249, 0, 0)')).toBe(0);
    expect(diff('rgb(255, 0, 0)', 'rgb(248, 0, 0)')).toBe(1);
    expect(diff('rgba(0, 0, 0, 0.16)', 'rgba(0, 0, 0, 0.08)')).toBe(0);
    expect(diff('rgba(0, 0, 0, 0.17)', 'rgba(0, 0, 0, 0.08)')).toBe(1);
  });
});
