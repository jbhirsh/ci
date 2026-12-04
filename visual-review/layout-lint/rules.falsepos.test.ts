// Rules that fired on things that are right, and must not: each case is a layout a person would
// call fine (ci#250, found when the tool was run on the apps' own screens).

import { describe, expect, it } from 'vitest';
import { bigControl, labelField, sameEdges, tapArea } from './rules.ts';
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

describe('same-edges on a stack', () => {
  const btn = (id: string, x: number, y: number, w: number) =>
    item(id, { kind: 'control', stack: 's', box: { x, y, w, h: 44 } });

  it('leaves a centred column of buttons of different widths alone', () => {
    // widths 200, 120, 160, centred on 201
    const col = [btn('a', 101, 0, 200), btn('b', 141, 60, 120), btn('c', 121, 120, 160)];
    expect(sameEdges(screen(col))).toEqual([]);
  });

  it('leaves a right-aligned column alone', () => {
    const col = [btn('a', 200, 0, 100), btn('b', 150, 60, 150), btn('c', 100, 120, 200)];
    expect(sameEdges(screen(col))).toEqual([]);
  });

  it('still flags the odd one out of a left-aligned column', () => {
    const col = [btn('a', 20, 0, 100), btn('b', 20, 60, 100), btn('c', 31, 120, 100)];
    expect(sameEdges(screen(col)).map((f) => f.item)).toEqual(['c']);
  });
});

describe('same-gaps on a stack', () => {
  const btn = (id: string, y: number) =>
    item(id, { kind: 'control', stack: 's', box: { x: 20, y, w: 100, h: 40 } });

  it('does not count a gap with a paragraph in it as a gap between neighbours', () => {
    const para = item('p', { kind: 'text', box: { x: 20, y: 90, w: 300, h: 40 } });
    // gaps: 8 (a to b), 100 (b to c, with the paragraph between)
    const fs = sameEdges(screen([btn('a', 0), btn('b', 48), btn('c', 188), para]));
    expect(fs).toEqual([]);
  });

  it('still flags an uneven gap with nothing in it', () => {
    const fs = sameEdges(screen([btn('a', 0), btn('b', 48), btn('c', 96), btn('d', 160)]));
    expect(fs.map((f) => f.item)).toEqual(['d']);
  });

  it('counts only what lies between: a text item beside the stack does not hide a gap', () => {
    const side = item('p', { kind: 'text', box: { x: 300, y: 90, w: 60, h: 40 } });
    const fs = sameEdges(screen([btn('a', 0), btn('b', 48), btn('c', 96), btn('d', 160), side]));
    expect(fs.map((f) => f.item)).toEqual(['d']);
  });
});

describe('label-field', () => {
  const label = item('Messages', {
    kind: 'text',
    font: { size: 14, weight: 400, family: 'x' },
    box: { x: 0, y: 10, w: 80, h: 20 },
  });
  const value = (x: number, w: number, size = 14) =>
    item('3', {
      kind: 'text',
      font: { size, weight: 400, family: 'x' },
      box: { x: x + 4, y: 14, w, h: 14 },
    });
  const holder = (x: number, w: number, over: Partial<Item> = {}) =>
    item('holder', { box: { x, y: 8, w, h: 24 }, ...over });

  it('does not take a filled badge for a field', () => {
    // a 40px badge round an 8px number: 5 times wider than its value, but no field draws no edge
    const s = screen([
      label,
      holder(88, 40, { paint: { bg: 'rgb(0, 100, 255)', border: '', radius: 12 } }),
      value(88, 8),
    ]);
    expect(labelField(s)).toEqual([]);
  });

  it('does not take a button that holds an icon beside its words for a field', () => {
    const icon = item('icon', { kind: 'icon', box: { x: 92, y: 12, w: 16, h: 16 } });
    const s = screen([
      label,
      holder(88, 60, { kind: 'control', paint: { bg: '', border: '1px rgb(1, 1, 1)', radius: 8 } }),
      icon,
      value(112, 24),
    ]);
    expect(labelField(s)).toEqual([]);
  });

  it('does not take a control that is a button for a field', () => {
    const s = screen([label, holder(88, 100, { kind: 'control' }), value(88, 8)]);
    expect(labelField(s)).toEqual([]);
  });

  it('still flags a bordered box far wider than its value', () => {
    const s = screen([
      label,
      holder(88, 100, { paint: { bg: '', border: '1px rgb(1, 1, 1)', radius: 8 } }),
      value(88, 20),
    ]);
    expect(labelField(s).map((f) => f.rule)).toEqual(['label-field']);
  });

  it('still flags an input far wider than its value', () => {
    const s = screen([label, holder(88, 100, { kind: 'control', field: true }), value(88, 20)]);
    expect(labelField(s).map((f) => f.rule)).toEqual(['label-field']);
  });

  it('still flags a value bigger than its label in a bordered box', () => {
    const s = screen([
      label,
      holder(88, 40, { paint: { bg: '', border: '1px rgb(1, 1, 1)', radius: 8 } }),
      value(88, 30, 18),
    ]);
    expect(labelField(s).map((f) => f.rule)).toEqual(['label-field']);
  });
});

describe('big-control', () => {
  const ctl = (w: number, h: number, over: Partial<Item> = {}) =>
    item('c', { kind: 'control', box: { x: 0, y: 0, w, h }, ...over });

  it('flags an icon button drawn 44px', () => {
    expect(bigControl(screen([ctl(44, 44, { iconOnly: true })])).map((f) => f.rule)).toEqual([
      'big-control',
    ]);
  });

  it('does not take a button with words for an icon button, whatever its size', () => {
    expect(bigControl(screen([ctl(80, 44)]))).toEqual([]);
  });

  it('does not take a picture button (a cover) for an icon button', () => {
    expect(bigControl(screen([ctl(86, 86)]))).toEqual([]);
  });
});

describe('tap-area on a part of the screen', () => {
  const small = item('s', {
    kind: 'control',
    box: { x: 0, y: 0, w: 30, h: 30 },
    tap: { x: 0, y: 0, w: 30, h: 30 },
  });

  it('judges a phone by its width', () => {
    expect(tapArea(screen([small], 402)).map((f) => f.rule)).toEqual(['tap-area']);
  });

  it('judges a piece cut out of a desktop screen by the desktop width it came from', () => {
    expect(tapArea(screen([small], 300, { viewport: 1470 }))).toEqual([]);
  });

  it('judges a piece cut out of a phone screen by the phone', () => {
    expect(tapArea(screen([small], 300, { viewport: 402 })).map((f) => f.rule)).toEqual([
      'tap-area',
    ]);
  });
});
