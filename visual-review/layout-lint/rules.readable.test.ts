import { describe, expect, it } from 'vitest';
import { contrast, hiddenPart, overlapping, textClipped } from './rules.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'control',
  box: { x: 0, y: 0, w: 100, h: 40 },
  ...over,
});
const scr = (items: Item[]): Screen => ({ width: 402, height: 300, items });

describe('textClipped and hiddenPart', () => {
  it('flag only an item the measuring marked', () => {
    expect(textClipped(scr([item('a'), item('b', { clipped: true })])).map((f) => f.item)).toEqual([
      'b',
    ]);
    expect(hiddenPart(scr([item('a'), item('b', { cut: true })])).map((f) => f.item)).toEqual([
      'b',
    ]);
  });
  it('say what is wrong', () => {
    const f = textClipped(scr([item('Name', { clipped: true })]))[0];
    expect(f.rule).toBe('text-clipped');
    expect(f.title).toBe('Name is cut short: its text does not fit its box');
    expect(f.measured).toBe('the box is 100px wide and the text runs past it');
    expect(hiddenPart(scr([item('Half', { cut: true })]))[0].title).toBe(
      'Half is partly hidden by the box it sits in',
    );
  });
});

describe('contrast', () => {
  const text = (c: number, size = 14, weight = 400) =>
    item('t', { kind: 'text', contrast: c, font: { size, weight, family: 'x' } });
  it('needs 4.5 to 1 for small text, and passes it at exactly 4.5', () => {
    expect(contrast(scr([text(4.49)]))).toHaveLength(1);
    expect(contrast(scr([text(4.5)]))).toEqual([]);
  });
  it('needs 3 to 1 for large text: 24px, or 18.66px bold', () => {
    expect(contrast(scr([text(3.2, 24)]))).toEqual([]);
    expect(contrast(scr([text(2.9, 24)]))).toHaveLength(1);
    expect(contrast(scr([text(3.2, 18.66, 700)]))).toEqual([]);
    expect(contrast(scr([text(3.2, 18.66, 600)]))).toHaveLength(1);
    expect(contrast(scr([text(3.2, 18, 700)]))).toHaveLength(1);
    expect(contrast(scr([text(3.2, 23.9)]))).toHaveLength(1);
  });
  it('says nothing about text on a picture, where no contrast was measured', () => {
    expect(contrast(scr([item('t', { kind: 'text' })]))).toEqual([]);
  });
  it('names the ratio and what is needed', () => {
    const f = contrast(scr([text(2.5)]))[0];
    expect(f.title).toBe('t is hard to read against what is behind it');
    expect(f.measured).toBe('contrast 2.5 to 1, at least 4.5 to 1 is needed');
  });
});

describe('overlapping', () => {
  const at = (id: string, x: number, y: number, w = 100, h = 40) =>
    item(id, { box: { x, y, w, h } });
  it('flags two controls that cross', () => {
    const f = overlapping(scr([at('A', 0, 0), at('B', 60, 10)]));
    expect(f).toHaveLength(1);
    expect(f[0].title).toBe('B overlaps A');
    expect(f[0].measured).toBe('they share 40 by 30px');
  });
  it('passes controls side by side, touching, or overlapping by a hair', () => {
    expect(overlapping(scr([at('A', 0, 0), at('B', 108, 0)]))).toEqual([]);
    expect(overlapping(scr([at('A', 0, 0), at('B', 100, 0)]))).toEqual([]);
    expect(overlapping(scr([at('A', 0, 0), at('B', 98, 0)]))).toEqual([]);
    expect(overlapping(scr([at('A', 0, 0), at('B', 0, 39)]))).toEqual([]);
    expect(overlapping(scr([at('A', 0, 0), at('B', 97, 0)]))).toHaveLength(1);
    expect(overlapping(scr([at('A', 0, 0), at('B', 0, 37)]))).toHaveLength(1);
  });
  it('flags two pieces of text over each other, but not a control and its own words', () => {
    const text = (id: string, x: number): Item =>
      item(id, { kind: 'text', box: { x, y: 0, w: 100, h: 20 } });
    expect(overlapping(scr([text('A', 0), text('B', 60)]))).toHaveLength(1);
    expect(overlapping(scr([text('A', 0), text('B', 120)]))).toEqual([]);
    expect(overlapping(scr([at('Btn', 0, 0), { ...text('Words', 10), container: 'Btn' }]))).toEqual(
      [],
    );
  });
  it('counts a control that pokes out by half a pixel as inside, and by more as overlapping', () => {
    expect(overlapping(scr([at('A', 0, 0), at('B', -0.4, 5, 50, 20)]))).toEqual([]);
    expect(overlapping(scr([at('A', 0, 0), at('B', 5, -0.4, 50, 20)]))).toEqual([]);
    expect(overlapping(scr([at('A', 0, 0), at('B', 60, 5, 40.4, 20)]))).toEqual([]);
    expect(overlapping(scr([at('A', 0, 0), at('B', 5, 25, 50, 15.4)]))).toEqual([]);
    expect(overlapping(scr([at('A', 0, 0), at('B', -1, 5, 50, 20)]))).toHaveLength(1);
    expect(overlapping(scr([at('A', 0, 0), at('B', 5, -1, 50, 20)]))).toHaveLength(1);
    expect(overlapping(scr([at('A', 0, 0), at('B', 60, 5, 41, 20)]))).toHaveLength(1);
    expect(overlapping(scr([at('A', 0, 0), at('B', 5, 25, 50, 16)]))).toHaveLength(1);
  });
  it('passes a control inside another, and ignores a box', () => {
    expect(overlapping(scr([at('A', 0, 0), at('B', 10, 5, 50, 20)]))).toEqual([]);
    expect(overlapping(scr([at('B', 10, 5, 50, 20), at('A', 0, 0)]))).toEqual([]);
    const box = item('T', { kind: 'box', box: { x: 50, y: 10, w: 100, h: 40 } });
    expect(overlapping(scr([at('A', 0, 0), box]))).toEqual([]);
    // words that cross a control's edge are found, as another kind of overlap
    const text = item('T', { kind: 'text', box: { x: 50, y: 10, w: 100, h: 40 } });
    expect(overlapping(scr([at('A', 0, 0), text]))).toHaveLength(1);
  });
});
