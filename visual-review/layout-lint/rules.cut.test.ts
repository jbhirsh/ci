// A partly pictured piece (scrolled out or edge-cut) isn't judged on visible ink. An icon sharing a wrapper
// with words on one side only is part of that label.

import { describe, expect, it } from 'vitest';
import { cropScreen, fromViewportTop } from './capture.ts';
import { aligned, besideWords, betweenNeighbours, centred } from './rules.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'box',
  box: { x: 0, y: 0, w: 100, h: 40 },
  ...over,
});
const screen = (items: Item[], width = 402): Screen => ({ width, height: 800, items });
const titles = (fs: { title: string }[]) => fs.map((f) => f.title);

describe('centred: a piece scrolled partly out of its list', () => {
  it('is not judged when part of it is out of view in its list, and still is when it is all in view', () => {
    const list = item('list', { box: { x: 0, y: 100, w: 402, h: 400 } });
    const row = item('row', {
      kind: 'text',
      container: 'list',
      scrollsUnder: true,
      centres: { x: true, y: true },
      box: { x: 0, y: 80, w: 402, h: 70 },
      ink: { x: 100, y: 120, w: 40, h: 20 },
    });
    expect(titles(centred(screen([list, { ...row, cutByScroll: true }])))).toEqual([]);
    const inView = { ...row, box: { x: 0, y: 120, w: 402, h: 70 }, ink: { x: 100, y: 125, w: 40, h: 20 } };
    expect(titles(centred(screen([list, inView])))).toHaveLength(1);
    expect(titles(centred(screen([list, { ...inView, cutByScroll: true }])))).toEqual([]);
  });
});

describe('aligned: a piece cut off by the screen or its list', () => {
  const at = (id: string, cy: number, over: Partial<Item> = {}) =>
    item(id, {
      container: 'row',
      centres: { x: false, y: true },
      ink: { x: 0, y: cy - 10, w: 20, h: 20 },
      ...over,
    });

  it('leaves it alone, and still judges the same row when nothing is cut', () => {
    expect(aligned(screen([at('a', 20), at('b', 22)]))).toHaveLength(1);
    expect(aligned(screen([at('a', 20), at('b', 22, { cutByScroll: true })]))).toEqual([]);
    expect(aligned(screen([at('a', 20, { cutByScroll: true }), at('b', 22)]))).toEqual([]);
  });
});

describe('besideWords: an icon scrolled partly out of its list', () => {
  const words = { x: 40, y: 100, w: 80, h: 10 };
  const pill = (): Item =>
    item('p', {
      label: '"Regenerate"',
      key: 'p',
      kind: 'control',
      box: { x: 10, y: 90, w: 120, h: 32 },
      mixed: true,
      words,
    });
  const icon = (dy: number, over: Partial<Item> = {}): Item =>
    item('i', {
      label: 'the icon',
      key: 'i',
      kind: 'icon',
      container: 'p',
      box: { x: 20, y: 97, w: 16, h: 16 },
      ink: { x: 22, y: 100 + dy, w: 10, h: 10 },
      ...over,
    });

  it('is not judged on the ink the picture holds only in part', () => {
    expect(besideWords(screen([pill(), icon(3, { cutByScroll: true })]))).toEqual([]);
    // or half under a pinned heading, where only the half that shows is in the picture
    expect(besideWords(screen([pill(), icon(3, { underBar: true })]))).toEqual([]);
    expect(besideWords(screen([pill(), icon(3)]))).toHaveLength(1);
  });
});

describe('betweenNeighbours: an icon and the words it shares a wrapper with', () => {
  const it1 = (id: string, x: number, w: number, over: Partial<Item> = {}): Item => ({
    id,
    label: id,
    kind: 'icon',
    box: { x, y: 10, w, h: 20 },
    ...over,
  });

  it('leaves an icon alone whose wrapper holds the neighbour on one side only', () => {
    const l = it1('Left', 0, 40, { kind: 'text' });
    const r = it1('Right', 80, 40, { kind: 'text' });
    const dot = it1('Dot', 60, 20);
    expect(betweenNeighbours(screen([l, dot, r]))).toHaveLength(1);
    const wrapper = { x: 58, y: 10, w: 70, h: 20 };
    expect(betweenNeighbours(screen([l, { ...dot, labelBox: wrapper }, r]))).toEqual([]);
    // a wrapper that holds both neighbours says nothing about which the icon belongs to
    expect(betweenNeighbours(screen([l, { ...dot, labelBox: { x: 0, y: 10, w: 140, h: 20 } }, r]))).toHaveLength(1);
  });
});

describe('besideWords: an icon beside words in a row of no control', () => {
  const crown = (beside: number): Item =>
    item('c', {
      label: 'the crown',
      kind: 'icon',
      box: { x: 200, y: 201, w: 18, h: 18 },
      ink: { x: 200, y: 202, w: 18, h: 15 },
      beside: { x: 30, y: beside, w: 34, h: 12 },
    });

  it('flags one off the middle of the capitals, and passes one on it', () => {
    expect(titles(besideWords(screen([crown(205)])))).toHaveLength(1);
    expect(besideWords(screen([crown(204)]))).toEqual([]);
  });
});

describe('the capitals beside an icon move with the picture', () => {
  const icon = (): Item =>
    item('c', { kind: 'icon', box: { x: 20, y: 500, w: 16, h: 16 }, beside: { x: 30, y: 500, w: 40, h: 12 } });

  it('when a scrolled page is measured from the viewport’s top, and when it is cut to a component', () => {
    const s = screen([icon()]);
    fromViewportTop(s, 100);
    expect(s.items[0].beside).toEqual({ x: 30, y: 400, w: 40, h: 12 });
    const cut = cropScreen(screen([icon()]), { x: 10, y: 200, w: 402, h: 600, sx: 0, sy: 0 }, 1000);
    expect(cut.items[0]?.beside).toEqual({ x: 20, y: 300, w: 40, h: 12 });
  });
});
