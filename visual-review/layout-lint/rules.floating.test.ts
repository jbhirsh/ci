// The edges of the empty-space rules: which control is the main button, and where a gap starts to count.

import { describe, expect, it } from 'vitest';
import { deadBand, thumbZone } from './rules.ts';
import type { Box, Item, Screen } from './types.ts';

const button = (id: string, over: Partial<Item> = {}, y = 400, w = 88, h = 28): Item => ({
  id,
  label: id,
  kind: 'control',
  box: { x: 20, y, w, h },
  style: { color: 'rgb(255, 255, 255)', bg: 'rgb(200, 90, 120)', border: '', radius: 8 },
  ...over,
});
const fill = (bg: string): Partial<Item> => ({ style: { color: 'rgb(255, 255, 255)', bg, border: '', radius: 8 } });

// a view 600px high, so a button ending at y 428 has 172px under it
const phone = (items: Item[], content: Box[] = [], more: Partial<Screen> = {}): Screen => ({
  width: 402,
  height: 600,
  items,
  view: { top: 0, height: 600, scrolls: false, popup: false, loading: false, content },
  ...more,
});
const floating = (...items: Item[]) => thumbZone(phone(items)).map((f) => f.item);

describe('the main button', () => {
  it('is a strongly filled control at least 88 by 28', () => {
    expect(floating(button('a'))).toEqual(['a']);
    expect(floating(button('a', {}, 400, 87))).toEqual([]);
    expect(floating(button('a', {}, 400, 88, 27))).toEqual([]);
    expect(floating(button('a', { kind: 'box' }))).toEqual([]);
    expect(floating(button('a', { field: true }))).toEqual([]);
    expect(floating(button('a', { style: undefined }))).toEqual([]);
  });

  it.each([
    ['rgba(200, 90, 120, 0.61)', ['a']],
    ['rgba(200, 90, 120, 0.6)', []],
    ['rgba(200, 90, 120, 0.3)', []],
    ['rgb(180, 100, 120)', []],
    ['rgb(181, 100, 120)', ['a']],
  ])('counts a fill of %s as strong or not', (bg, found) => {
    expect(floating(button('a', fill(bg)))).toEqual(found);
  });

  it('is the lowest of them, whatever the order', () => {
    expect(floating(button('low', {}, 400), button('high', {}, 100))).toEqual(['low']);
    expect(floating(button('high', {}, 100), button('low', {}, 400))).toEqual(['low']);
    expect(floating(button('a', {}, 100), button('c', {}, 500), button('b', {}, 300))).toEqual(['c']);
  });

  it('floats only with more than 58px under it', () => {
    expect(floating(button('a', {}, 514))).toEqual([]);
    expect(floating(button('a', {}, 513))).toEqual(['a']);
  });

  it('is left alone with anything under it, from half a pixel above its foot', () => {
    const under = (y: number) => thumbZone(phone([button('a')], [{ x: 0, y, w: 100, h: 10 }]));
    expect(under(427.5)).toEqual([]);
    expect(under(427)).toHaveLength(1);
  });
});

describe('a gap between two things', () => {
  const thing = (id: string, y: number, h = 20): Item => ({ id, label: id, kind: 'text', box: { x: 0, y, w: 100, h } });
  const gaps = (...items: Item[]) =>
    deadBand(
      phone(
        items,
        items.map((i) => i.box),
      ),
    ).map((f) => `${f.item} ${f.measured}`);

  it('counts from 49px, whatever order the things come in', () => {
    expect(gaps(thing('a', 0), thing('b', 68))).toEqual([]);
    expect(gaps(thing('a', 0), thing('b', 69))).toEqual(['b 49px of nothing']);
    expect(gaps(thing('c', 200), thing('a', 0), thing('b', 40))).toEqual(['c 140px of nothing']);
  });

  it('is not judged without a view, or when the thing under it is not under review', () => {
    const items = [thing('a', 0), thing('b', 100)];
    expect(deadBand({ width: 402, height: 600, items })).toEqual([]);
    expect(
      deadBand(
        phone(
          items,
          items.map((i) => i.box),
        ),
        [],
      ),
    ).toEqual([]);
    expect(
      deadBand(
        phone(
          items,
          items.map((i) => i.box),
        ),
        [thing('z', 100)],
      ),
    ).toEqual([]);
  });
});
