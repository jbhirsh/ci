import { describe, expect, it } from 'vitest';
import {
  buried,
  contrast,
  hiddenPart,
  inFeature,
  onlyFeature,
  overlapping,
  pairBoxes,
  pairKey,
  pairOf,
  textClipped,
  touchesFeature,
  underReview,
} from './rules.ts';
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

describe('textClipped, buried, hiddenPart', () => {
  it('names a clipped text with the width of its box', () => {
    const [f] = textClipped(screen([item('a', { clipped: true, box: { x: 0, y: 0, w: 99.6, h: 10 } }), item('b')]));
    expect(f.title).toBe('a is cut short: its text does not fit its box');
    expect(f.measured).toBe('the box is 100px wide and the text runs past it');
    expect(f.rule).toBe('text-clipped');
    expect(textClipped(screen([item('b')]))).toEqual([]);
  });
  it('says covered for 1 or 2 of 5 points and hidden for 3 or more', () => {
    const f = buried(
      screen([
        item('a', { buried: 1 }),
        item('b', { buried: 2 }),
        item('c', { buried: 3 }),
        item('d', { buried: 5 }),
        item('e', { buried: 0 }),
        item('f'),
      ]),
    );
    expect(f.map((x) => x.title)).toEqual([
      'a is partly covered by something else',
      'b is partly covered by something else',
      'c is hidden behind something else',
      'd is hidden behind something else',
    ]);
    expect(f[2].measured).toBe('something else is drawn over 3 of 5 points on it');
    expect(f[0].rule).toBe('buried');
  });
  it('names what lies outside a box that hides overflow', () => {
    const [f] = hiddenPart(screen([item('a', { cut: true }), item('b')]));
    expect(f.title).toBe('a is partly hidden by the box it sits in');
    expect(f.measured).toBe('part of it lies outside a box that hides overflow');
    expect(f.rule).toBe('hidden-part');
  });
});

describe('contrast', () => {
  const t = (contrastValue: number | undefined, over: Partial<Item> = {}) =>
    item('t', { kind: 'text', contrast: contrastValue, ...over });
  const font = (size: number, weight: number) => ({ size, weight, family: 'f' });
  it('wants 4.5 to 1, and 3 to 1 for text of 24px, or of 18.66px and bold', () => {
    expect(contrast(screen([t(undefined)]))).toEqual([]);
    expect(contrast(screen([t(4.5)]))).toEqual([]);
    const [f] = contrast(screen([t(4.49)]));
    expect(f.title).toBe('t is hard to read against what is behind it');
    expect(f.measured).toBe('contrast 4.49 to 1, at least 4.5 to 1 is needed');
    expect(f.rule).toBe('contrast');
    expect(f.contrast).toBeUndefined();
    expect(contrast(screen([t(3.5, { font: font(24, 400) })]))).toEqual([]);
    expect(contrast(screen([t(2.9, { font: font(24, 400) })]))[0].measured).toBe(
      'contrast 2.9 to 1, at least 3 to 1 is needed',
    );
    expect(contrast(screen([t(3.5, { font: font(23.9, 400) })]))).toHaveLength(1);
    expect(contrast(screen([t(3.5, { font: font(18.66, 700) })]))).toEqual([]);
    expect(contrast(screen([t(3.5, { font: font(18.65, 700) })]))).toHaveLength(1);
    expect(contrast(screen([t(3.5, { font: font(18.66, 699) })]))).toHaveLength(1);
    expect(contrast(screen([t(3.5, { font: font(40, 400) })]))).toEqual([]);
    // no font reads as 14px, regular
    expect(contrast(screen([t(3.5)]))).toHaveLength(1);
  });
  it('carries the colours for the picker, with the label cleaned of its quotes', () => {
    const data = { fg: '#777777', bg: '#ffffff', fade: 1 };
    const [f] = contrast(screen([t(2, { label: '"Hello\nthere"', contrastData: data })]));
    expect(f.contrast).toEqual({ ...data, ratio: 2, need: 4.5, sample: 'Hello\nthere' });
    expect(contrast(screen([t(2, { label: 'plain "q" text', contrastData: data })]))[0].contrast?.sample).toBe(
      'plain "q" text',
    );
    expect(contrast(screen([t(2, { label: '"a"b"', contrastData: data })]))[0].contrast?.sample).toBe('a"b');
  });
});

describe('overlapping', () => {
  const c = (
    id: string,
    x: number,
    { y = 0, w = 50, h = 20, over = {} }: { y?: number; w?: number; h?: number; over?: Partial<Item> } = {},
  ) => item(id, { kind: 'control', box: { x, y, w, h }, ...over });
  it('names two like pieces sharing more than 2px each way, the later one', () => {
    const [f] = overlapping(screen([c('a', 0), c('b', 30)]));
    expect(f.title).toBe('b overlaps a');
    expect(f.measured).toBe('they share 20 by 20px');
    expect(f.item).toBe('b');
    expect(f.rule).toBe('overlapping');
    expect(overlapping(screen([c('a', 0), c('b', 47.9, { y: 0 })]))[0].measured).toBe('they share 2 by 20px');
    expect(overlapping(screen([c('a', 0), c('b', 48)]))).toEqual([]);
    expect(
      overlapping(screen([c('a', 0, { y: 0, w: 50, h: 20 }), c('b', 30, { y: 17.9, w: 50, h: 20 })])),
    ).toHaveLength(1);
    expect(overlapping(screen([c('a', 0, { y: 0, w: 50, h: 20 }), c('b', 30, { y: 18, w: 50, h: 20 })]))).toEqual([]);
    expect(overlapping(screen([c('a', 0), c('b', 50)]))).toEqual([]);
    expect(overlapping(screen([c('a', 0), c('b', 80)]))).toEqual([]);
  });
  it('lets one inside the other pass, to half a pixel', () => {
    expect(overlapping(screen([c('a', 0, { y: 0, w: 100, h: 40 }), c('b', 10, { y: 10, w: 20, h: 20 })]))).toEqual([]);
    expect(overlapping(screen([c('b', 10, { y: 10, w: 20, h: 20 }), c('a', 0, { y: 0, w: 100, h: 40 })]))).toEqual([]);
    expect(overlapping(screen([c('a', 0, { y: 0, w: 100, h: 40 }), c('b', -0.5, { y: 10, w: 20, h: 20 })]))).toEqual(
      [],
    );
    expect(
      overlapping(screen([c('a', 0, { y: 0, w: 100, h: 40 }), c('b', -0.6, { y: 10, w: 20, h: 20 })])),
    ).toHaveLength(1);
    expect(
      overlapping(screen([c('a', 0, { y: 0, w: 100, h: 40 }), c('b', 10, { y: -0.6, w: 20, h: 20 })])),
    ).toHaveLength(1);
    expect(overlapping(screen([c('a', 0, { y: 0, w: 100, h: 40 }), c('b', 81, { y: 10, w: 20, h: 20 })]))).toHaveLength(
      1,
    );
    expect(overlapping(screen([c('a', 0, { y: 0, w: 100, h: 40 }), c('b', 80.5, { y: 10, w: 20, h: 20 })]))).toEqual(
      [],
    );
    expect(overlapping(screen([c('a', 0, { y: 0, w: 100, h: 40 }), c('b', 10, { y: 30.5, w: 20, h: 10 })]))).toEqual(
      [],
    );
    expect(overlapping(screen([c('a', 0, { y: 0, w: 100, h: 40 }), c('b', 10, { y: 31, w: 20, h: 10 })]))).toHaveLength(
      1,
    );
  });
  it('compares controls with controls, text with text and words with a control, never a box, never nested', () => {
    const tx = (id: string, x: number) => item(id, { kind: 'text', box: { x, y: 0, w: 50, h: 20 } });
    // words running into a control are found (rules.runsinto.test.ts); words that are the control's own are not
    expect(overlapping(screen([c('a', 0), tx('b', 30)]))).toHaveLength(1);
    expect(overlapping(screen([c('a', 0), { ...tx('b', 30), container: 'a' }]))).toEqual([]);
    expect(overlapping(screen([tx('a', 0), tx('b', 30)]))).toHaveLength(1);
    expect(
      overlapping(
        screen([item('a', { box: { x: 0, y: 0, w: 50, h: 20 } }), item('b', { box: { x: 30, y: 0, w: 50, h: 20 } })]),
      ),
    ).toEqual([]);
    expect(overlapping(screen([c('a', 0), c('b', 30, { y: 0, w: 50, h: 20, over: { nested: 'a' } })]))).toEqual([]);
    expect(overlapping(screen([c('a', 0, { y: 0, w: 50, h: 20, over: { nested: 'b' } }), c('b', 30)]))).toEqual([]);
    expect(overlapping(screen([c('a', 0, { y: 0, w: 50, h: 20, over: { floating: true } }), c('b', 30)]))).toEqual([]);
    expect(overlapping(screen([c('a', 0), c('b', 30, { y: 0, w: 50, h: 20, over: { floating: true } })]))).toEqual([]);
    expect(
      overlapping(
        screen([
          c('a', 0, { y: 0, w: 50, h: 20, over: { floating: true } }),
          c('b', 30, { y: 0, w: 50, h: 20, over: { floating: true } }),
        ]),
      ),
    ).toHaveLength(1);
  });
  it('compares every pair, not only neighbours', () => {
    expect(overlapping(screen([c('a', 0), c('b', 200), c('c', 30)])).map((f) => f.title)).toEqual(['c overlaps a']);
  });
});

describe('pairing names', () => {
  it('drops a tag before a quoted name', () => {
    expect(pairKey('button:"Time"')).toBe('"Time"');
    expect(pairKey('a b:"Time: x"')).toBe('"Time: x"');
    expect(pairKey('"Time"')).toBe('"Time"');
    expect(pairKey('plain')).toBe('plain');
    expect(pairKey('a"b:"c"')).toBe('a"b:"c"');
    expect(pairKey('x:y:"z"')).toBe('x:y:"z"');
  });
  it('takes the box of the words when only one of a pair has them', () => {
    const tb = { x: 1, y: 2, w: 3, h: 4 };
    const a = item('a');
    const b = item('b', { box: { x: 9, y: 9, w: 9, h: 9 } });
    expect(pairBoxes({ ...a, textBox: tb }, b)).toEqual({ it: tb, m: b.box });
    expect(pairBoxes(a, { ...b, textBox: tb })).toEqual({ it: a.box, m: tb });
    expect(pairBoxes({ ...a, textBox: tb }, { ...b, textBox: tb })).toEqual({
      it: a.box,
      m: b.box,
    });
    expect(pairBoxes(a, b)).toEqual({ it: a.box, m: b.box });
  });
  it('finds the mock item of the same name, then of the same kind, then with text as well, then any', () => {
    const k = (id: string, key: string, over: Partial<Item> = {}) => item(id, { key, ...over });
    const font = { size: 12, weight: 400, family: 'f' };
    const build = k('b', 'button:"Go"', { kind: 'control', font });
    const mock = [
      k('m1', 'div:"Go"', { kind: 'box' }),
      k('m2', 'div:"Go"', { kind: 'text', font }),
      k('m3', 'div:"Go"', { kind: 'control', font }),
      k('m4', 'div:"Other"', { kind: 'control' }),
    ];
    expect(pairOf(mock, build)?.id).toBe('m3');
    expect(pairOf(mock.slice(0, 2), build)?.id).toBe('m2');
    expect(pairOf(mock.slice(0, 1), build)?.id).toBe('m1');
    expect(pairOf(mock, k('x', 'y:"Nope"'))).toBeUndefined();
    expect(pairOf(mock, item('nokey'))).toBeUndefined();
    expect(pairOf([item('nokey')], build)).toBeUndefined();
    expect(pairOf(mock, build, new Set([mock[2]]))?.id).toBe('m2');
    // a build with no text pairs with one with none
    const plain = k('p', 'x:"Go"', { kind: 'icon' });
    expect(pairOf([k('t', 'x:"Go"', { kind: 'text', font }), k('n', 'x:"Go"', { kind: 'box' })], plain)?.id).toBe('n');
  });
});

describe('what is under review', () => {
  const s = (items: Item[], over: Partial<Screen> = {}) => screen(items, over);
  it('keeps what is in a marked top, or has a component name when the page has tops', () => {
    const items = [item('a', { inTop: true, component: ['x'] }), item('b', { component: ['x'] }), item('c')];
    expect(underReview(s(items, { marked: true })).items.map((i) => i.id)).toEqual(['a']);
    expect(underReview(s(items, { tops: 1 })).items.map((i) => i.id)).toEqual(['a', 'b']);
    expect(underReview(s(items, { tops: 0 })).items.map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(underReview(s(items)).items).toHaveLength(3);
    expect(underReview(s(items, { marked: true, tops: 1 })).items.map((i) => i.id)).toEqual(['a']);
  });
  const feature = (x: number, y: number, w: number, h: number) => ({
    name: 'f',
    box: { x, y, w, h },
  });
  it('keeps what touches a region of the feature, by half its area', () => {
    const region = { features: [feature(0, 0, 100, 100)] };
    const at = (x: number, y: number, w = 20, h = 20) => item('i', { box: { x, y, w, h } });
    expect(touchesFeature(s([], {}), at(500, 500))).toBe(true);
    expect(touchesFeature(s([], { features: [] }), at(500, 500))).toBe(true);
    expect(touchesFeature(s([], region), at(10, 10))).toBe(true);
    expect(touchesFeature(s([], region), at(200, 10))).toBe(false);
    expect(touchesFeature(s([], region), at(90, 0))).toBe(true);
    expect(touchesFeature(s([], region), at(91, 0))).toBe(false);
    expect(touchesFeature(s([], region), at(0, 91))).toBe(false);
    expect(touchesFeature(s([], region), at(0, 90))).toBe(true);
    expect(touchesFeature(s([], region), at(100, 0))).toBe(false);
    expect(touchesFeature(s([], region), at(0, 100))).toBe(false);
    // an item with no area counts when it lies in the region
    expect(touchesFeature(s([], region), at(10, 10, 20, 0))).toBe(false);
    // only the part on the screen counts: a tile cut by the bottom edge
    const edge = { height: 100, features: [feature(0, 80, 100, 20)] };
    expect(touchesFeature(s([], edge), at(0, 90, 20, 40))).toBe(true);
    expect(touchesFeature(s([], { height: 100, features: [feature(0, 0, 100, 20)] }), at(0, 90, 20, 40))).toBe(false);
    expect(touchesFeature(s([], { height: 100, features: [feature(0, 0, 100, 20)] }), at(0, 110, 20, 40))).toBe(false);
  });
  it('cuts both screens to their features only when both name some', () => {
    const items = [
      item('in', { box: { x: 0, y: 0, w: 10, h: 10 } }),
      item('out', { box: { x: 300, y: 300, w: 10, h: 10 } }),
    ];
    const f = [{ name: 'f', box: { x: 0, y: 0, w: 50, h: 50 } }];
    const [m, b] = inFeature(s(items, { features: f }), s(items, { features: f }));
    expect(m.items.map((i) => i.id)).toEqual(['in']);
    expect(b.items.map((i) => i.id)).toEqual(['in']);
    const [m2, b2] = inFeature(s(items, { features: f }), s(items));
    expect(m2.items).toHaveLength(2);
    expect(b2.items).toHaveLength(2);
    const [m3, b3] = inFeature(s(items), s(items, { features: f }));
    expect(m3.items).toHaveLength(2);
    expect(b3.items).toHaveLength(2);
    expect(inFeature(s(items, { features: [] }), s(items, { features: f }))[1].items).toHaveLength(2);
    expect(onlyFeature(s(items, { features: [] })).items).toHaveLength(2);
    expect(onlyFeature(s(items, { features: f })).items).toHaveLength(1);
  });
});
