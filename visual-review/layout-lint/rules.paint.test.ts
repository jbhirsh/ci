import { describe, expect, it } from 'vitest';
import { centred, lint, matchesMock, sameEdges } from './rules.ts';
import type { Item, Screen } from './types.ts';

const font = (over: Partial<NonNullable<Item['font']>> = {}) => ({
  size: 14,
  weight: 400,
  family: 'SF',
  ...over,
});
const style = (over: Partial<NonNullable<Item['style']>> = {}) => ({
  color: 'rgb(255, 255, 255)',
  bg: 'rgba(0, 0, 0, 0)',
  border: '',
  radius: 8,
  ...over,
});
const item = (over: Partial<Item> = {}): Item => ({
  id: 'a',
  label: 'the title',
  key: 'title',
  kind: 'text',
  box: { x: 10, y: 10, w: 100, h: 20 },
  font: font(),
  style: style(),
  ...over,
});
const scr = (i: Item): Screen => ({ width: 402, height: 300, items: [i] });
/** The findings for one item changed from the mock by `over`. */
const drift = (over: Partial<Item>, base: Partial<Item> = {}) =>
  matchesMock(scr(item(base)), scr(item({ ...base, ...over })));
const only = (over: Partial<Item>, base: Partial<Item> = {}) => {
  const f = drift(over, base);
  expect(f).toHaveLength(1);
  return { ...f[0], ...f[0].parts![0] };
};

describe('matchesMock: how a piece is painted', () => {
  it('passes a piece painted the same', () => {
    expect(drift({})).toEqual([]);
  });

  it.each([
    [700, 400, 'bolder', 'Bolder'],
    [400, 700, 'lighter', 'Lighter'],
  ])('says weight %i against %i is %s', (w, mw, dir, label) => {
    const f = only({ font: font({ weight: w }) }, { font: font({ weight: mw }) });
    expect(f.dir).toBe(dir);
    expect(f.label).toBe(label);
    expect(f.amount).toBe(`${mw} → ${w}`);
    expect(f.title).toContain(`is ${dir} than in the mock`);
  });

  it('names a different font', () => {
    const f = only({ font: font({ family: 'Mono' }) });
    expect(f.dir).toBe('font');
    expect(f.amount).toBe('SF → Mono');
  });

  it('names a different text colour, and only past the eye limit', () => {
    const f = only({ style: style({ color: 'rgb(200, 200, 200)' }) });
    expect(f.dir).toBe('color');
    expect(f.amount).toBe('#ffffff → #c8c8c8');
    expect(drift({ style: style({ color: 'rgb(250, 255, 255)' }) })).toEqual([]);
    expect(drift({ style: style({ color: 'rgb(248, 255, 255)' }) })).toHaveLength(1);
  });

  it('compares the colour of an icon, but not of a piece with no text', () => {
    const red = style({ color: 'rgb(255, 0, 0)' });
    const [icon] = drift({ kind: 'icon', style: red }, { kind: 'icon' });
    expect(icon.parts?.[0].label).toBe('Icon colour');
    expect(drift({ kind: 'icon', style: red }, { kind: 'icon', style: red })).toEqual([]);
    expect(
      drift({ kind: 'control', font: undefined, style: red }, { kind: 'control', font: undefined }),
    ).toEqual([]);
  });

  it('names a different background, in hex and with its alpha', () => {
    const f = only({ style: style({ bg: 'rgba(255, 0, 0, 0.5)' }) });
    expect(f.dir).toBe('fill');
    expect(f.amount).toBe('none → #ff0000 50%');
    expect(f.measured).toContain('mock rgba(0, 0, 0, 0)');
  });

  it('draws the colour limit at 6 of 255 in a channel, and 0.08 of alpha', () => {
    const c = (v: number) => style({ color: `rgb(${v}, 255, 255)` });
    expect(drift({ style: c(249) })).toEqual([]);
    expect(drift({ style: c(248) })).toHaveLength(1);
    const a = (v: number) => style({ bg: `rgba(10, 10, 10, ${v})` });
    expect(drift({ style: a(0.58) }, { style: a(0.5) })).toEqual([]);
    expect(drift({ style: a(0.59) }, { style: a(0.5) })).toHaveLength(1);
  });

  it('tells a background of another alpha from the same colour', () => {
    const base = { style: style({ bg: 'rgba(10, 10, 10, 0.5)' }) };
    expect(drift({ style: style({ bg: 'rgba(10, 10, 10, 0.55)' }) }, base)).toEqual([]);
    expect(drift({ style: style({ bg: 'rgba(10, 10, 10, 0.7)' }) }, base)).toHaveLength(1);
  });

  it('names a border that is new, gone, wider or another colour', () => {
    const line = '1px rgb(255, 0, 0)';
    const f = only({ style: style({ border: line }) });
    expect(f.dir).toBe('border');
    expect(f.amount).toBe('none → 1px #ff0000');
    expect(only({ style: style() }, { style: style({ border: line }) }).amount).toBe(
      '1px #ff0000 → none',
    );
    expect(
      only({ style: style({ border: '2px rgb(255, 0, 0)' }) }, { style: style({ border: line }) })
        .amount,
    ).toBe('1px #ff0000 → 2px #ff0000');
    expect(
      only({ style: style({ border: '1px rgb(0, 0, 255)' }) }, { style: style({ border: line }) })
        .amount,
    ).toBe('1px #ff0000 → 1px #0000ff');
  });

  it('lets a border that only reads the same through the colour limit pass', () => {
    expect(
      drift(
        { style: style({ border: '1px rgb(250, 0, 0)' }) },
        { style: style({ border: '1px rgb(255, 0, 0)' }) },
      ),
    ).toEqual([]);
  });

  it('names rounder and squarer corners past the size limit only', () => {
    const tall = { box: { x: 10, y: 10, w: 100, h: 60 } };
    const r = only({ ...tall, style: style({ radius: 16 }) }, tall);
    expect(r.dir).toBe('rounder');
    expect(r.label).toBe('Rounder');
    expect(r.measured).toBe('radius 16px, mock 8px');
    expect(only({ ...tall, style: style({ radius: 0 }) }, tall).dir).toBe('squarer');
    expect(drift({ ...tall, style: style({ radius: 8.5 }) }, tall)).toEqual([]);
    expect(drift({ ...tall, style: style({ radius: 9.6 }) }, tall)).toHaveLength(1);
  });

  it('compares the radius the browser draws: a pill is as round at 20px as at 999px', () => {
    const pill = { box: { x: 10, y: 10, w: 100, h: 32 } };
    expect(
      drift({ ...pill, style: style({ radius: 999 }) }, { ...pill, style: style({ radius: 20 }) }),
    ).toEqual([]);
  });

  it('joins several differences of one piece into one finding', () => {
    const f = drift({ font: font({ weight: 700 }), style: style({ radius: 20 }) });
    expect(f).toHaveLength(1);
    expect(f[0].title).toMatch(/bolder/);
    expect(f[0].title).toMatch(/rounder/);
  });
});

describe('matchesMock: position and size', () => {
  it.each([
    [{ box: { x: 10, y: 30, w: 100, h: 20 } }, 'lower'],
    [{ box: { x: 10, y: 0, w: 100, h: 20 } }, 'higher'],
    [{ box: { x: 30, y: 10, w: 100, h: 20 } }, 'right'],
    [{ box: { x: 0, y: 10, w: 100, h: 20 } }, 'left'],
    [{ box: { x: 10, y: 10, w: 140, h: 20 } }, 'wider'],
    [{ box: { x: 10, y: 10, w: 60, h: 20 } }, 'narrower'],
    [{ box: { x: 10, y: 10, w: 100, h: 40 } }, 'taller'],
    [{ box: { x: 10, y: 10, w: 100, h: 10 } }, 'shorter'],
  ] as [Partial<Item>, string][])('names %j as %s', (over, dir) => {
    expect(drift(over).flatMap((f) => f.parts!.map((p) => p.dir))).toContain(dir);
  });

  it('ignores a shift within the size limit', () => {
    expect(drift({ box: { x: 10.5, y: 10.5, w: 100.5, h: 20.5 } })).toEqual([]);
  });

  it('names a text size and its direction', () => {
    const f = only({ font: font({ size: 18 }) });
    expect(f.dir).toBe('bigger');
    expect(f.amount).toBe('14 → 18px');
    expect(only({ font: font({ size: 12 }) }).dir).toBe('smaller');
  });
});

describe('matchesMock: missing and extra', () => {
  it('does not call a piece missing or extra when it has its pair and differs', () => {
    const mock = scr(item({ key: 'chip', label: 'Word', box: { x: 10, y: 10, w: 100, h: 20 } }));
    const build = scr(item({ key: 'chip', label: 'Word', box: { x: 10, y: 10, w: 100, h: 40 } }));
    const titles = matchesMock(mock, build, true).map((f) => f.title);
    expect(titles.some((t) => /not in the mock|missing from the build/.test(t))).toBe(false);
    expect(titles).toHaveLength(1);
  });
});

describe('sameEdges: a grid is judged by column', () => {
  const chip = (id: string, x: number, y: number): Item => ({
    id,
    label: id,
    kind: 'control',
    stack: 'grid|control',
    box: { x, y, w: 100, h: 40 },
  });
  const grid = (shift: number) =>
    scr2([
      chip('a', 10, 0),
      chip('b', 130, 0),
      chip('c', 10 + shift, 50),
      chip('d', 130, 50),
      chip('e', 10, 100),
      chip('f', 130, 100),
    ]);
  const scr2 = (items: Item[]): Screen => ({ width: 402, height: 300, items });

  it('flags a chip that left its column, though the grid has two columns side by side', () => {
    const f = sameEdges(grid(-6));
    expect(f).toHaveLength(1);
    expect(f[0].title).toContain('c starts far further left');
  });

  it('passes an even grid, and a chip within the limit', () => {
    expect(sameEdges(grid(0))).toEqual([]);
    expect(sameEdges(grid(1))).toEqual([]);
  });

  it('keeps a chip within 12px of its column in it, and one 13px off is no part of it', () => {
    expect(sameEdges(grid(-12))).toHaveLength(1);
    expect(sameEdges(grid(-13))).toEqual([]);
  });

  it('judges the gaps between a column too, whatever the other column does', () => {
    const f = sameEdges(
      scr2([
        chip('a', 10, 0),
        chip('b', 130, 0),
        chip('c', 10, 50),
        chip('d', 130, 50),
        chip('e', 10, 120),
        chip('f', 130, 100),
      ]),
    );
    expect(f.map((x) => x.rule)).toEqual(['same-gaps']);
    expect(f[0].title).toContain('above e');
  });

  it('does not look for columns in chips of different widths: that is a flow, not a grid', () => {
    const wide = chip('c', 4, 50);
    const flow = scr2([
      chip('a', 10, 0),
      { ...chip('b', 130, 0), box: { x: 130, y: 0, w: 60, h: 40 } },
      wide,
      chip('d', 130, 50),
      chip('e', 10, 100),
      chip('f', 130, 100),
    ]);
    expect(sameEdges(flow)).toEqual([]);
  });

  it('does not judge a column of fewer than three', () => {
    const two = scr2([chip('a', 10, 0), chip('b', 130, 0), chip('c', 4, 50), chip('d', 130, 50)]);
    expect(sameEdges(two)).toEqual([]);
  });
});

describe('matchesMock: what is inside a paired piece', () => {
  it('does not count a chips own words as missing when the chip has its pair', () => {
    const chip = (tag: string, kind: Item['kind']): Item =>
      item({
        key: `${tag}:"Social"#1`,
        kind,
        label: 'Social',
        box: { x: 10, y: 10, w: 100, h: 40 },
      });
    const words = (key: string): Item =>
      item({
        key,
        kind: 'text',
        label: 'Social words',
        explicit: true,
        box: { x: 30, y: 20, w: 40, h: 16 },
      });
    const mock = { width: 402, height: 300, items: [chip('span', 'box'), words('mock-only')] };
    const build = { width: 402, height: 300, items: [chip('button', 'control')] };
    const titles = matchesMock(mock, build, true).map((f) => f.title);
    expect(titles.some((t) => /missing from the build/.test(t))).toBe(false);
  });
});

describe('centred: a control that stacks an icon over its words', () => {
  const chip = (dy: number, mixed?: boolean): Item => ({
    id: 'c',
    label: 'Word',
    kind: 'control',
    container: 'c',
    mixed,
    centres: { x: false, y: true },
    box: { x: 0, y: 0, w: 100, h: 50 },
    ink: { x: 30, y: 10 + dy, w: 40, h: 30 },
  });
  const found = (i: Item) => centred({ width: 402, height: 300, items: [i] });
  it('allows 1px, where other items get half a pixel', () => {
    expect(found(chip(0.8, true))).toEqual([]);
    expect(found(chip(1, true))).toEqual([]);
    expect(found(chip(1.1, true))).toHaveLength(1);
    expect(found(chip(0.8))).toHaveLength(1);
    expect(found(chip(0.5))).toEqual([]);
  });
  it('says which limit it used', () => {
    expect(found(chip(1.5, true))[0].measured).toContain('(limit 1px)');
    expect(found(chip(1.5))[0].measured).toContain('(limit 0.5px)');
  });
});

describe('centred: an item the screen edge cuts', () => {
  const at = (y: number): Item => ({
    id: 'c',
    label: '1',
    kind: 'box',
    container: 'c',
    centres: { x: false, y: true },
    box: { x: 0, y, w: 22, h: 22 },
    ink: { x: 8, y: y + 2, w: 5, h: 5 },
  });
  const found = (i: Item) => centred({ width: 402, height: 300, items: [i] });
  it('is not judged: only part of its ink is in the picture', () => {
    expect(found(at(290))).toEqual([]);
    expect(found(at(-10))).toEqual([]);
  });
  it('is judged when it is whole in the picture, flush with either edge', () => {
    expect(found(at(278))).toHaveLength(1);
    expect(found(at(0))).toHaveLength(1);
  });
});

describe('centred: an item part covered by something else', () => {
  const tile: Item = {
    id: 't',
    label: 'Deduction',
    kind: 'control',
    container: 't',
    centres: { x: true, y: false },
    box: { x: 0, y: 0, w: 100, h: 50 },
    ink: { x: 30, y: 10, w: 70, h: 30 },
  };
  const menu = (x: number): Item => ({
    id: 'm',
    label: 'a menu',
    kind: 'box',
    box: { x, y: 0, w: 60, h: 100 },
  });
  const run = (...items: Item[]) => centred({ width: 402, height: 300, items });
  it('is not judged when a menu lies over a part of it', () => {
    expect(run(tile, menu(60))).toEqual([]);
  });
  it('is judged when nothing lies over it, and when a neighbour only touches it', () => {
    expect(run(tile)).toHaveLength(1);
    expect(run(tile, menu(100))).toHaveLength(1);
  });
});

describe('matchesMock: spacing and drawing', () => {
  it('names letters spaced differently, with the numbers', () => {
    const f = only({ font: { ...font(), spacing: 1.5 } });
    expect(f.dir).toBe('spacing');
    expect(f.amount).toBe('0 → 1.5px');
    expect(f.title).toContain('further apart');
    expect(
      only({ font: { ...font(), spacing: 0 } }, { font: { ...font(), spacing: 2 } }).title,
    ).toContain('closer together');
  });
  it('lets spacing differ by a tenth of a pixel, not more', () => {
    expect(drift({ font: { ...font(), spacing: 0.1 } })).toEqual([]);
    expect(drift({ font: { ...font(), spacing: 0.11 } })).toHaveLength(1);
  });
  it('names an icon drawn with other shapes, and not one drawn the same', () => {
    const icon = (shape: string): Partial<Item> => ({ kind: 'icon', font: undefined, shape });
    expect(drift(icon('a'), icon('a'))).toEqual([]);
    const f = only(icon('M1'), icon('M2'));
    expect(f.dir).toBe('shape');
    expect(f.title).toContain('drawn differently');
  });
});

describe('buried pieces', () => {
  const covered = (n: number): Item => ({ ...item({}), buried: n });
  it('are reported: mostly hidden at three points of five, partly covered at one or two', () => {
    expect(lint(scr(covered(5))).map((f) => f.title)).toContain(
      'the title is hidden behind something else',
    );
    expect(lint(scr(covered(3))).map((f) => f.title)).toContain(
      'the title is hidden behind something else',
    );
    expect(lint(scr(covered(2))).map((f) => f.title)).toContain(
      'the title is partly covered by something else',
    );
    expect(lint(scr(covered(1))).map((f) => f.rule)).toContain('buried');
    expect(lint(scr(covered(0))).map((f) => f.rule)).not.toContain('buried');
  });
  it('are not judged by the other rules when mostly hidden, nor compared with the mock', () => {
    const wide = { ...covered(4), box: { x: 390, y: 10, w: 100, h: 20 } };
    expect(lint(scr(wide)).map((f) => f.rule)).toEqual(['buried']);
    expect(
      matchesMock(
        scr(item({ label: 'Save', key: 'button:"Save"#1', kind: 'control' })),
        scr({ ...covered(4), label: 'Save', key: 'button:"Save"#1', kind: 'control' }),
        true,
      ),
    ).toEqual([]);
  });
});

describe('matchesMock: a bar pinned to the screen edge', () => {
  const at = (key: string, y: number, h: number, extra: Partial<Item> = {}): Item =>
    item({ key, label: key, box: { x: 0, y, w: 300, h }, ...extra });
  const screenOf = (list: Item[]): Screen => ({ width: 402, height: 874, items: list });
  it('stays put when the content above it grows: it is judged by its edge, not its gap to the content', () => {
    const footer = (y: number) => at('footer', y, 60, { pinned: 'bottom' });
    const mock = screenOf([at('list', 100, 200), footer(814)]);
    const build = screenOf([at('list', 100, 280), footer(814)]);
    expect(matchesMock(mock, build).filter((f) => /footer/.test(f.title))).toEqual([]);
  });
  it('is still flagged when it moves off its edge', () => {
    const footer = (y: number) => at('footer', y, 60, { pinned: 'bottom' });
    const mock = screenOf([at('list', 100, 200), footer(814)]);
    const build = screenOf([at('list', 100, 200), footer(780)]);
    expect(matchesMock(mock, build).map((f) => f.title)).toEqual([
      'footer sits far higher than in the mock',
    ]);
  });
  it('is not the "above" of the content under it, so that content is judged as before', () => {
    const bar = (y: number) => at('bar', y, 50, { pinned: 'top' });
    const mock = screenOf([bar(0), at('row', 60, 40)]);
    const build = screenOf([bar(0), at('row', 100, 40)]);
    expect(matchesMock(mock, build).map((f) => f.title)).toEqual([
      'row sits far lower than in the mock',
    ]);
  });
});

describe('matchesMock: bars pinned to different edges', () => {
  const at = (key: string, y: number, h: number, pinned?: 'top' | 'bottom'): Item =>
    item({ key, label: key, box: { x: 0, y, w: 300, h }, pinned });
  it('are not each other\'s "above": a taller top bar does not move the bottom bar', () => {
    const mock = {
      width: 402,
      height: 874,
      items: [at('header', 0, 50, 'top'), at('footer', 814, 60, 'bottom')],
    };
    const build = {
      width: 402,
      height: 874,
      items: [at('header', 0, 90, 'top'), at('footer', 814, 60, 'bottom')],
    };
    expect(matchesMock(mock, build).filter((f) => /footer/.test(f.title))).toEqual([]);
  });
});
