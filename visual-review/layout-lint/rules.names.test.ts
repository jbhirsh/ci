import { describe, expect, it } from 'vitest';
import { inFeature, lint, NAME_MAX, touchesFeature, underReview } from './rules.ts';
import type { Item, Screen } from './types.ts';

const screen = (names?: string[]): Screen => ({
  width: 402,
  height: 100,
  items: [{ id: 'a', label: '"a"', kind: 'text', box: { x: 10, y: 10, w: 40, h: 20 } }],
  names,
});
const longNames = (s: Screen) => lint(s).filter((f) => f.rule === 'long-name');

describe('long-name', () => {
  it('warns about a data-lint-name or data-lint-key over 30 characters, never failing', () => {
    const long = 'x'.repeat(NAME_MAX + 1);
    const found = longNames(screen(['short', long]));
    expect(found).toHaveLength(1);
    expect(found[0].severity).toBe('warning');
    expect(found[0].title).toContain(long);
    expect(found[0].measured).toContain('shorten it, names read better short');
  });

  it('is quiet at exactly 30 characters, with no names, and says a repeated name once', () => {
    expect(longNames(screen(['x'.repeat(NAME_MAX)]))).toEqual([]);
    expect(longNames(screen())).toEqual([]);
    const long = 'y'.repeat(40);
    expect(longNames(screen([long, long]))).toHaveLength(1);
  });
});

describe('underReview', () => {
  const box = { x: 0, y: 0, w: 100, h: 20 };
  const mk = (id: string, size: number, component?: string[]): Item => ({
    id,
    label: id,
    kind: 'text',
    box,
    font: { size, weight: 400, family: 'x', spacing: 0 },
    ...(component ? { component } : {}),
  });
  it('keeps only what lies inside a component when the page marks them', () => {
    const s: Screen = {
      width: 402,
      height: 100,
      tops: 1,
      items: [mk('in', 14, ['Bar']), mk('hero', 40)],
    };
    expect(underReview(s).items.map((i) => i.id)).toEqual(['in']);
  });
  it('keeps only what is inside a marked top, not a named group outside one', () => {
    const s: Screen = {
      width: 402,
      height: 100,
      tops: 2,
      marked: true,
      items: [
        { ...mk('in', 14, ['Bar']), inTop: true },
        mk('theme', 14, ['Colour theme']),
        mk('hero', 40),
      ],
    };
    expect(underReview(s).items.map((i) => i.id)).toEqual(['in']);
  });
  it('keeps everything on a page that marks none', () => {
    const s: Screen = { width: 402, height: 100, items: [mk('a', 14), mk('b', 40)] };
    expect(underReview(s).items).toHaveLength(2);
  });
  it('does not count the hero text sizes against the components', () => {
    const sizes = [10, 12, 14, 16, 18, 20, 40];
    const s: Screen = {
      width: 402,
      height: 100,
      tops: 1,
      items: [mk('in', 14, ['Bar']), ...sizes.map((z) => mk('h' + z, z))],
    };
    expect(lint(s).filter((f) => f.rule === 'text-sizes')).toEqual([]);
  });
});

describe('inFeature', () => {
  const it1 = (id: string, y: number): Item => ({
    id,
    label: id,
    kind: 'text',
    box: { x: 0, y, w: 50, h: 20 },
  });
  const sc = (features?: Screen['features']): Screen => ({
    width: 402,
    height: 300,
    items: [it1('in', 110), it1('out', 10)],
    features,
  });
  const region = [{ name: 'F', box: { x: 0, y: 100, w: 100, h: 50 } }];
  it('keeps only what touches a feature region when both screens mark one', () => {
    const [m, b] = inFeature(sc(region), sc(region));
    expect(m.items.map((i) => i.id)).toEqual(['in']);
    expect(b.items.map((i) => i.id)).toEqual(['in']);
  });
  it('compares everything when either screen marks no region', () => {
    expect(inFeature(sc(), sc(region))[0].items).toHaveLength(2);
    expect(inFeature(sc(region), sc())[1].items).toHaveLength(2);
  });
});

describe('a screen that marks its feature is linted only there', () => {
  // a 10px-high word in a 30px box: the ink sits far from the middle, so centring fails wherever it is judged
  const off = (id: string, y: number): Item => ({
    id,
    label: `"${id}"`,
    kind: 'control',
    box: { x: 0, y, w: 100, h: 40 },
  });
  const base = (features?: Screen['features']): Screen => ({
    width: 402,
    height: 300,
    items: [off('in', 100), off('out', 10)],
    features,
  });
  it('judges nothing outside the regions, and everything when none is marked', () => {
    const region = [{ name: 'F', box: { x: 0, y: 95, w: 100, h: 50 } }];
    const titles = (s: Screen) => lint(s).map((f) => f.title);
    expect(titles(base(region)).some((t) => t.includes('"out"'))).toBe(false);
    expect(touches(base(region), 'out')).toBe(false);
    expect(touches(base(region), 'in')).toBe(true);
    expect(touches(base(), 'out')).toBe(true);
  });
});

const touches = (s: Screen, id: string): boolean => {
  const i = s.items.find((x) => x.id === id) as Item;
  return touchesFeature(s, i);
};

describe('touchesFeature', () => {
  const sc = (): Screen => ({
    width: 400,
    height: 300,
    items: [],
    features: [{ name: 'Menu', box: { x: 0, y: 100, w: 100, h: 100 } }],
  });
  const at = (y: number, h = 40): Item => ({
    id: 'i',
    label: '"x"',
    kind: 'text',
    box: { x: 0, y, w: 100, h },
  });
  it('takes what lies mostly inside a region, and leaves what only runs under its edge', () => {
    expect(touchesFeature(sc(), at(120))).toBe(true);
    // 40px high with 10px inside: a table header half under an open menu
    expect(touchesFeature(sc(), at(190))).toBe(false);
    // half inside is enough
    expect(touchesFeature(sc(), at(180))).toBe(true);
    expect(touchesFeature(sc(), at(300))).toBe(false);
  });
});
