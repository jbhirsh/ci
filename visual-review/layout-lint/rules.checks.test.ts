// What `checksOf` counts as checks, for the whole screen, for a part of it (`within`), and for one piece (`only`).
import { describe, expect, it } from 'vitest';
import { checkCount, checksOf } from './rules.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, x: number, y: number, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  key: id,
  kind: 'text',
  box: { x, y, w: 20, h: 20 },
  ...over,
});
const n = (s: Screen, label: string, within?: Parameters<typeof checksOf>[1], only?: string) =>
  checksOf(s, within, only).find((c) => c.label === label)?.n;
const onScreen = (s: Screen, within?: Parameters<typeof checksOf>[1], only?: string) =>
  n(s, 'On screen', within, only);

describe('checksOf', () => {
  const a = item('a', 10, 10, {
    ink: { x: 10, y: 10, w: 5, h: 5 },
    centres: { x: true, y: true },
    container: 'c',
  });
  const b = item('b', 200, 200, { font: { size: 14, weight: 400, family: 'SF' } });
  const c = item('c', 0, 0, {
    kind: 'box',
    paint: { bg: 'rgb(1, 1, 1)', border: '', radius: 8 },
    box: { x: 0, y: 0, w: 100, h: 100 },
  });
  const screen: Screen = { width: 402, height: 300, items: [a, b, c] };

  it('counts every kind of check over the whole screen', () => {
    expect(onScreen(screen)).toBe(3);
    expect(n(screen, 'Centring')).toBe(1);
    expect(n(screen, 'Text sizes')).toBe(1);
    expect(n(screen, 'Padding')).toBe(1);
    expect(n(screen, 'Tap areas')).toBe(0);
    expect(checkCount(screen)).toBe(1 + 0 + 0 + 1 + 0 + 1 + 3);
  });

  it('does not count a piece with ink but nothing to centre it on, or the reverse', () => {
    const half: Screen = {
      ...screen,
      items: [
        { ...a, centres: undefined },
        { ...a, id: 'a2', ink: undefined },
        { ...a, id: 'a3', container: undefined },
      ],
    };
    expect(n(half, 'Centring')).toBe(0);
  });

  it('counts a box only when it has paint, and only a box', () => {
    const s: Screen = {
      ...screen,
      items: [
        { ...c, paint: undefined },
        { ...c, id: 'c2', kind: 'text' },
      ],
    };
    expect(n(s, 'Padding')).toBe(0);
  });

  it('counts only what lies inside a part of the screen, to half a pixel', () => {
    // a is at 10,10 to 30,30
    expect(onScreen(screen, { x: 10, y: 10, w: 20, h: 20 })).toBe(1);
    expect(onScreen(screen, { x: 10.5, y: 10, w: 19.5, h: 20 })).toBe(1);
    expect(onScreen(screen, { x: 10.6, y: 10, w: 19.4, h: 20 })).toBe(0);
    expect(onScreen(screen, { x: 10, y: 10.6, w: 20, h: 19.4 })).toBe(0);
    expect(onScreen(screen, { x: 10, y: 10, w: 19.5, h: 20 })).toBe(1);
    expect(onScreen(screen, { x: 10, y: 10, w: 19.4, h: 20 })).toBe(0);
    expect(onScreen(screen, { x: 10, y: 10, w: 20, h: 19.5 })).toBe(1);
    expect(onScreen(screen, { x: 10, y: 10, w: 20, h: 19.4 })).toBe(0);
    expect(onScreen(screen, { x: 0, y: 0, w: 402, h: 300 })).toBe(3);
  });

  it('counts a piece and what sits in it when asked for one piece', () => {
    const kid = item('kid', 12, 12, { container: 'a' });
    const s: Screen = { ...screen, items: [a, b, c, kid] };
    expect(onScreen(s, undefined, 'a')).toBe(2);
    expect(onScreen(s, undefined, 'b')).toBe(1);
    expect(onScreen(s, undefined, 'nothing')).toBe(0);
    // by id and by container are each enough
    expect(onScreen(s, undefined, 'c')).toBe(2);
  });

  it('prefers one piece to a part of the screen when given both', () => {
    expect(onScreen(screen, { x: 0, y: 0, w: 1, h: 1 }, 'b')).toBe(1);
  });
});
