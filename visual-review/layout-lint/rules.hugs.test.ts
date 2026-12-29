// `hugsSide`, edge by edge. The pages it is for are in rules.hugs.integration.test.ts.

import { describe, expect, it } from 'vitest';
import { hugsSide } from './rules.ts';
import type { Box, Item, Screen } from './types.ts';

const style = { color: 'rgb(0, 0, 255)', bg: 'rgb(24, 24, 24)', border: '', radius: 12 };
const clear = 'rgba(0, 0, 0, 0)';
/** A 200px button at x 12 whose 80px of words start 12px in. */
const button = (over: Partial<Item> = {}): Item => ({
  id: 'b',
  label: 'Azul',
  kind: 'control',
  box: { x: 12, y: 100, w: 200, h: 44 },
  ink: { x: 24, y: 115, w: 80, h: 14 },
  container: 'b',
  style,
  ...over,
});
const piece = (id: string, kind: Item['kind'], box: Box, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind,
  box,
  ...over,
});
const titles = (items: Item[], drawn?: Item[]) => {
  const screen: Screen = { width: 402, height: 800, items };
  return hugsSide(screen, drawn).map((f) => f.title);
};
const LEFT = ['Azul hugs the left of its button'];
/** Words 80px wide this far into the button. */
const at = (x: number, h = 14) => ({ x: 12 + x, y: 115, w: 80, h });

describe('which side and by how much', () => {
  it('names the side and both rooms', () => {
    const [f] = hugsSide({ width: 402, height: 800, items: [button()] });
    expect([f.rule, f.title, f.measured]).toEqual([
      'centred',
      'Azul hugs the left of its button',
      'ink starts 12px from the left and ends 108px from the right (limit 16px apart)',
    ]);
    expect(titles([button({ ink: at(108) })])).toEqual(['Azul hugs the right of its button']);
  });

  it('allows 16px between the two rooms and no more', () => {
    expect(titles([button({ ink: at(52) })])).toEqual([]);
    expect(titles([button({ ink: at(51.75) })])).toEqual(LEFT);
  });

  it('judges ink up to 24px tall, one row', () => {
    expect(titles([button({ ink: at(12, 24) })])).toEqual(LEFT);
    expect(titles([button({ ink: at(12, 25) })])).toEqual([]);
  });
});

describe('which buttons', () => {
  it.each<[string, Partial<Item>]>([
    ['is not a control', { kind: 'box' }],
    ['has no style', { style: undefined }],
    ['is a field', { field: true }],
    ['shows only an icon', { iconOnly: true }],
    ['draws words with ::before', { pseudoWords: true }],
    ['centres its own words', { centres: { x: true, y: true } }],
    ['has square corners', { style: { ...style, radius: 0 } }],
    ['has no fill and no border', { style: { ...style, bg: clear } }],
    ['is cut by its list', { cutByScroll: true }],
    ['is cut at the side of a scroller', { inView: { from: 0, w: 100 } }],
    ['is cut by its parent', { cut: true }],
  ])('leaves one that %s', (_, over) => {
    expect(titles([button(over)])).toEqual([]);
  });

  it('judges one with an edge and no fill', () => {
    expect(titles([button({ style: { ...style, bg: clear, border: '1px' } })])).toEqual(LEFT);
  });

  it('judges one whose wrapper, not itself, is centred', () => {
    expect(titles([button({ container: 'wrapper', centres: { x: true, y: true } })])).toEqual(LEFT);
  });

  it.each([
    [-0.5, 200, LEFT],
    [-1, 200, []],
    [0, 200, LEFT],
    [202, 200, LEFT],
    [202.5, 200, LEFT],
    [203, 200, []],
  ])('at x %s and %spx wide, judges it only while on the screen', (x, w, found) => {
    const box = { x, y: 100, w, h: 44 };
    expect(titles([button({ box, ink: { x: x + 12, y: 115, w: 80, h: 14 } })])).toEqual(found);
  });
});

describe('what is over it', () => {
  const over = (box: Box, extra: Partial<Item> = {}) => piece('o', 'box', box, extra);

  it('leaves one that another piece covers', () => {
    expect(titles([button(), over({ x: 150, y: 100, w: 200, h: 44 })])).toEqual([]);
  });

  it('counts a sliver under a bar only for a button in a list that scrolls', () => {
    const sliver = over({ x: 0, y: 143, w: 402, h: 40 });
    expect(titles([button(), sliver])).toEqual(LEFT);
    expect(titles([button({ scrollsUnder: true }), sliver])).toEqual([]);
  });

  it('leaves one a floating layer is drawn over', () => {
    const layer = over({ x: 200, y: 100, w: 20, h: 44 }, { floating: true, layers: ['pop'] });
    expect(titles([button()], [layer])).toEqual([]);
  });
});

describe('what counts as its ink', () => {
  /** A button with no words of its own. */
  const bare = button({ ink: undefined, container: undefined });
  const inside = (kind: Item['kind'], x: number, over: Partial<Item> = {}) =>
    piece(kind + x, kind, { x, y: 115, w: 40, h: 14 }, over);
  const inked = (kind: Item['kind'], x: number) => inside(kind, x, { ink: { x, y: 115, w: 40, h: 14 } });

  it.each(['text', 'icon'] as const)('reads the ink of %s inside it', (kind) => {
    expect(titles([bare, inked(kind, 24)])).toEqual(LEFT);
  });

  it('takes the box of a picture that has no ink', () => {
    expect(titles([bare, inside('image', 24)])).toEqual(LEFT);
  });

  it('leaves one with only a painted shape, such as a switch knob', () => {
    expect(titles([bare, inside('box', 24)])).toEqual([]);
  });

  it('counts a painted shape beside the words', () => {
    expect(titles([bare, inked('text', 24), inside('box', 160)])).toEqual([]);
  });

  it('judges words beside a shape', () => {
    expect(titles([bare, inked('text', 24), inside('box', 70)])).toEqual(LEFT);
  });

  it('leaves one whose words have no ink to read', () => {
    expect(titles([bare, inside('text', 24)])).toEqual([]);
  });
});
