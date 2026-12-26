import { describe, expect, it } from 'vitest';
import { alike, centred, contrast, labelField, matchesMock, overlapping, padded, touchesFeature } from './rules.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'box',
  box: { x: 0, y: 0, w: 100, h: 40 },
  ...over,
});
const screen = (items: Item[], over: Partial<Screen> = {}): Screen => ({
  width: 402,
  height: 800,
  items,
  ...over,
});
const paint = { bg: 'rgb(10, 10, 10)', border: '', radius: 8 };

describe('padded: more of what is inside a card', () => {
  const card = (over: Partial<Item> = {}) =>
    item('card', { box: { x: 10, y: 10, w: 200, h: 100 }, paint, fits: true, ...over });
  const word = (x: number, y: number, w: number, h: number, over: Partial<Item> = {}) =>
    item('t', {
      kind: 'text',
      container: 'card',
      box: { x, y, w, h },
      ink: { x, y, w, h },
      ...over,
    });

  it('takes a painted box in the card as one piece, to half a pixel past each side', () => {
    const inner = (x: number, y: number, w: number, h: number) =>
      item('in', { box: { x, y, w, h }, paint, fits: true });
    // hard against the left edge, 0.5px out is still inside the card, 0.6px is not
    expect(padded(screen([card(), inner(9.5, 30, 100, 60)])).map((f) => f.item)).toEqual(['card']);
    expect(padded(screen([card(), inner(9.4, 30, 100, 60)]))).toEqual([]);
    expect(padded(screen([card(), inner(110.5, 30, 100, 60)])).map((f) => f.item)).toEqual(['card']);
    expect(padded(screen([card(), inner(110.6, 30, 100, 60)]))).toEqual([]);
    // top and bottom
    expect(padded(screen([card(), inner(60, 9.5, 100, 50)])).map((f) => f.item)).toEqual(['card']);
    expect(padded(screen([card(), inner(60, 9.4, 100, 50)]))).toEqual([]);
    expect(padded(screen([card(), inner(60, 60.5, 100, 50)])).map((f) => f.item)).toEqual(['card']);
    expect(padded(screen([card(), inner(60, 60.6, 100, 50)]))).toEqual([]);
  });
  it('does not take a painted control for a nested box', () => {
    const ctl = item('ctl', {
      kind: 'control',
      box: { x: 10, y: 30, w: 100, h: 60 },
      paint,
      fits: true,
    });
    expect(padded(screen([card(), ctl]))).toEqual([]);
  });
  it('says more room below when the top is exactly 6px', () => {
    const [f] = padded(screen([card(), word(60, 16, 100, 60)]));
    expect(f.title).toBe('card has more room on its bottom side than on its top');
  });
});

describe('centred: when the box is covered, cut, or off by the limit', () => {
  const box = item('row', { box: { x: 0, y: 100, w: 100, h: 100 } });
  const icon = (over: Partial<Item> = {}) =>
    item('icon', {
      kind: 'icon',
      container: 'row',
      centres: { x: true, y: true },
      box: { x: 40, y: 140, w: 20, h: 20 },
      ink: { x: 42, y: 146, w: 16, h: 20 },
      ...over,
    });
  const on = (...items: Item[]) => centred(screen(items, { height: 300 }));
  it('has a finding on an off-centre icon to start with', () => {
    expect(on(box, icon())).toHaveLength(1);
  });
  it('names only the way that is past the limit, a limit of exactly half a pixel passes', () => {
    const row = item('row', { box: { x: 0, y: 0, w: 300, h: 80 } });
    const ic = (dx: number, dy: number) =>
      item('icon', {
        kind: 'icon',
        container: 'row',
        centres: { x: true, y: true },
        box: { x: 100, y: 30, w: 20, h: 20 },
        ink: { x: 142 + dx, y: 30 + dy, w: 16, h: 20 },
      });
    expect(centred(screen([row, ic(0.5, 1)]))[0].title).toBe('icon sits a little too low in row');
    expect(centred(screen([row, ic(1, 0.5)]))[0].title).toBe('icon sits a little too far right in row');
    expect(centred(screen([row, ic(0.5, 0.5)]))).toEqual([]);
  });
});

describe('centred: a faint disc behind an icon', () => {
  const button = item('row', { box: { x: 44, y: 44, w: 320, h: 44 } });
  // the words' ink starts at the check, 4px inside its disc: the fill is too faint to count as ink
  const words = item('words', {
    kind: 'text',
    container: 'row',
    centres: { x: true, y: true },
    box: { x: 174, y: 58, w: 60, h: 16 },
    ink: { x: 179, y: 61, w: 55, h: 10 },
  });
  const disc = item('disc', { kind: 'box', container: 'row', box: { x: 174, y: 58, w: 16, h: 16 } });
  const check = item('check', { kind: 'icon', container: 'disc', box: { x: 177, y: 61, w: 10, h: 10 } });
  it('counts the whole disc with the words beside it', () => {
    expect(centred(screen([button, words, disc, check]))).toEqual([]);
  });
  it('does not count a disc apart from the words, such as one pinned to the far end', () => {
    const far = { ...disc, box: { x: 340, y: 58, w: 16, h: 16 } };
    const centredWords = { ...words, ink: { x: 176.5, y: 61, w: 55, h: 10 } };
    expect(centred(screen([button, centredWords, far, check]))).toEqual([]);
  });
  it('does not let a tall disc hide words that sit low', () => {
    const tall = { ...disc, box: { x: 174, y: 46, w: 16, h: 40 } };
    const low = { ...words, box: { x: 174, y: 46, w: 60, h: 40 }, ink: { x: 179, y: 66, w: 55, h: 10 } };
    expect(centred(screen([button, low, tall, check]))[0].title).toContain('too low');
  });
  it('does not count a painted chip as its own disc', () => {
    const chip = item('chip', { container: 'chip', centres: { x: true, y: true }, box: button.box });
    const own = { ...chip, ink: { x: 250, y: 61, w: 55, h: 10 } };
    const icon = { ...check, container: 'chip' };
    expect(centred(screen([own, icon]))[0].title).toContain('too far right');
  });
  it('does not count a painted box that holds no icon', () => {
    expect(centred(screen([button, words, disc]))[0].title).toContain('too far right');
  });
});

describe('touchesFeature below the frame', () => {
  const f = (y: number, h: number) => ({ name: 'f', box: { x: 0, y, w: 300, h } });
  const tile = (y: number) => item('t', { box: { x: 0, y, w: 100, h: 20 } });
  it('counts a piece that starts at or past the foot of the screen by its own box', () => {
    expect(touchesFeature(screen([], { height: 300, features: [f(400, 200)] }), tile(500))).toBe(true);
    expect(touchesFeature(screen([], { height: 300, features: [f(250, 200)] }), tile(300))).toBe(true);
  });
});

describe('contrast sample, overlap edge', () => {
  const t = (label: string) =>
    item('t', {
      kind: 'text',
      label,
      contrast: 2,
      contrastData: { fg: '#000000', bg: '#111111', fade: 1 },
    });
  it('strips only a quote at each end of the label', () => {
    expect(contrast(screen([t('say "hi"')]))[0].contrast?.sample).toBe('say "hi"');
    expect(contrast(screen([t('"hi" there')]))[0].contrast?.sample).toBe('"hi" there');
    expect(contrast(screen([t('"hi"')]))[0].contrast?.sample).toBe('hi');
  });
  it('lets a control half a pixel above its neighbour pass as inside', () => {
    const c = (id: string, y: number) => item(id, { kind: 'control', box: { x: 0, y, w: 50, h: 20 } });
    const big = item('a', { kind: 'control', box: { x: 0, y: 0, w: 100, h: 40 } });
    expect(overlapping(screen([big, c('b', -0.5)]))).toEqual([]);
  });
});

describe('alike: which sizes each kind of width reads', () => {
  const piece = (id: string, over: Partial<Item>) =>
    item(id, { kind: 'control', key: 'chip', box: { x: 0, y: 0, w: 100, h: 40 }, ...over });
  const three = (a: Partial<Item>, b: Partial<Item>, c: Partial<Item>) =>
    new Map([
      ['one', screen([piece('a', a)])],
      ['two', screen([piece('b', b)])],
      ['three', screen([piece('c', c)])],
    ]);
  it('reads the width of the words for width only', () => {
    const out = alike(three({ wordsW: 100 }, { wordsW: 100 }, { wordsW: 150 }));
    expect(out.get('three')!.map((f) => f.title)).toEqual([
      'c is about 1.5 times wider than the same thing on the other screens',
    ]);
  });
  it('leaves out a filling piece for width only', () => {
    const out = alike(
      three(
        { fills: true, box: { x: 0, y: 0, w: 100, h: 40 } },
        { fills: true },
        { fills: true, box: { x: 0, y: 0, w: 100, h: 60 } },
      ),
    );
    expect(out.get('three')!.map((f) => f.title)).toEqual([
      'c is about 1.5 times taller than the same thing on the other screens',
    ]);
    const sizes = (s: number) => ({ fills: true, font: { size: s, weight: 400, family: 'f' } });
    expect(
      alike(three(sizes(14), sizes(14), sizes(20)))
        .get('three')!
        .map((f) => f.title),
    ).toEqual(['c is about 1.4 times bigger than the same thing on the other screens']);
  });
});

describe('labelField: boundaries', () => {
  const field = (over: Partial<Item> = {}) =>
    item('field', { kind: 'control', field: true, box: { x: 100, y: 0, w: 80, h: 40 }, ...over });
  const font = { size: 14, weight: 400, family: 'f' };
  const label = item('label', { kind: 'text', font, box: { x: 20, y: 10, w: 60, h: 20 } });
  const value = (box: Item['box']) => item('value', { kind: 'text', font, box });
  it('holds the value to half a pixel inside the field', () => {
    expect(labelField(screen([label, field(), value({ x: 99.5, y: 10, w: 30, h: 20 })]))).toHaveLength(1);
    expect(labelField(screen([label, field(), value({ x: 99.4, y: 10, w: 30, h: 20 })]))).toEqual([]);
    expect(labelField(screen([label, field(), value({ x: 110, y: -0.5, w: 30, h: 20 })]))).toHaveLength(1);
    expect(labelField(screen([label, field(), value({ x: 110, y: -0.6, w: 30, h: 20 })]))).toEqual([]);
    expect(labelField(screen([label, field(), value({ x: 150.5, y: 10, w: 30, h: 20 })]))).toHaveLength(1);
    expect(labelField(screen([label, field(), value({ x: 150.6, y: 10, w: 30, h: 20 })]))).toEqual([]);
    expect(labelField(screen([label, field(), value({ x: 110, y: 20.5, w: 30, h: 20 })]))).toHaveLength(1);
    expect(labelField(screen([label, field(), value({ x: 110, y: 20.6, w: 30, h: 20 })]))).toEqual([]);
  });
  it('lets a field be as wide as a tap area, however short its value', () => {
    const digit = value({ x: 120, y: 10, w: 9, h: 20 });
    const wide = (w: number) => field({ box: { x: 100, y: 0, w, h: 44 } });
    expect(labelField(screen([label, wide(44), digit]))).toEqual([]);
    expect(labelField(screen([label, wide(44.6), digit]))).toHaveLength(1);
  });
  it('is not a field when it is a control without the field mark, even with a border', () => {
    const bordered = field({ field: false, paint: { bg: '', border: 'rgb(1,1,1)', radius: 4 } });
    expect(labelField(screen([label, bordered, value({ x: 110, y: 10, w: 30, h: 20 })]))).toEqual([]);
  });
});

describe('matchesMock: pairs, hidden, order', () => {
  const t = (id: string, key: string, over: Partial<Item> = {}) =>
    item(id, {
      kind: 'text',
      key: `k:"${key}"`,
      label: key,
      box: { x: 10, y: 10, w: 100, h: 20 },
      ...over,
    });
  const at = (y: number) => ({ box: { x: 10, y, w: 100, h: 20 } });
  it('compares what is not hidden when something else is hidden', () => {
    const mock = screen([t('ma', 'A', { ...at(0) }), t('mb', 'B', { ...at(40) })]);
    const build = screen([t('ba', 'A', { buried: 3, ...at(0) }), t('bb', 'B', { ...at(60) })]);
    expect(matchesMock(mock, build, true).map((f) => [f.item, f.drift])).toEqual([['bb', 'differs']]);
  });
  it('lists findings from the top of the screen down', () => {
    const mock = screen([t('m1', 'A', at(0)), t('m2', 'B', at(100))]);
    const build = screen([t('b2', 'B', at(130)), t('b1', 'A', at(20))]);
    expect(matchesMock(mock, build).map((f) => f.item)).toEqual(['b1', 'b2']);
  });
});

describe('matchesMock: the twin of a button held by a mock control', () => {
  const holder = item('mc', {
    kind: 'control',
    key: 'span:"PlayersAny"',
    label: '"PlayersAny"',
    box: { x: 0, y: 0, w: 200, h: 40 },
  });
  const word = item('mt', {
    kind: 'text',
    key: 'span:"Players"',
    label: '"Players"',
    box: { x: 10, y: 10, w: 60, h: 20 },
  });
  const button = item('bb', {
    kind: 'control',
    key: 'button:"Players"',
    label: '"Players"',
    box: { x: 0, y: 0, w: 200, h: 40 },
  });
  it('lets a build item with no name sit beside it', () => {
    const nameless = item('bn', {
      kind: 'text',
      label: 'plain',
      box: { x: 30, y: 10, w: 60, h: 20 },
    });
    const twin = item('bt', {
      kind: 'text',
      key: 'x:"Players"',
      label: '"Players"',
      box: { x: 10, y: 10, w: 60, h: 20 },
    });
    expect(() => matchesMock(screen([holder, word]), screen([button, nameless, twin]), true)).not.toThrow();
  });
});
