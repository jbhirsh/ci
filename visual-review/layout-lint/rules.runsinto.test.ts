// R3: text that runs into a neighbouring control. `overlapping` only compared text with text and
// control with control, so "Needs a custom calculator" over the button beside it passed the lint.

import { describe, expect, it } from 'vitest';
import { lint, overlapping } from './rules.ts';
import type { Item, Screen } from './types.ts';

const text = (over: Partial<Item> = {}): Item => ({
  id: 't',
  label: '"Needs a custom calculator"',
  kind: 'text',
  box: { x: 20, y: 100, w: 220, h: 20 },
  ink: { x: 20, y: 103, w: 218, h: 14 },
  container: 'row',
  ...over,
});
const button = (over: Partial<Item> = {}): Item => ({
  id: 'b',
  label: '"Review"',
  kind: 'control',
  box: { x: 200, y: 94, w: 100, h: 32 },
  container: 'b',
  ...over,
});
const screen = (...items: Item[]): Screen => ({ width: 402, height: 600, items });
const found = (...items: Item[]) => overlapping(screen(...items)).map((f) => f.item);

describe('text that runs into a control', () => {
  it('flags words that cross the edge of the control beside them', () => {
    const [f] = overlapping(screen(text(), button()));
    expect(f.rule).toBe('overlapping');
    expect(f.item).toBe('t');
    expect(f.title).toMatch(/runs into/);
  });

  it('judges the words by their ink, not their layout box', () => {
    // the line box reaches the button, the words do not
    expect(found(text({ ink: { x: 20, y: 103, w: 150, h: 14 } }), button())).toEqual([]);
  });

  it('passes a field’s words mirrored under it and cut by a scroll, their ink read from what covers them', () => {
    const box = { x: 74, y: -60, w: 254, h: 92 };
    const header = { x: 72, y: 21, w: 93, h: 12 };
    expect(found(text({ box, ink: header, cutByScroll: true }), button({ box }))).toEqual([]);
    // words cut by a scroll over another control are still judged
    expect(found(text({ cutByScroll: true }), button())).toEqual(['t']);
  });

  it('passes words clear of the control, or only touching it', () => {
    expect(found(text({ box: { x: 20, y: 100, w: 150, h: 20 }, ink: undefined }), button())).toEqual([]);
    expect(found(text({ ink: { x: 20, y: 103, w: 180, h: 14 } }), button())).toEqual([]);
  });

  it('leaves alone words inside a control, a badge that is the control’s own, and layers laid over by design', () => {
    expect(found(text({ container: 'b', box: { x: 210, y: 100, w: 60, h: 20 } }), button())).toEqual([]);
    expect(found(text({ floating: true }), button())).toEqual([]);
    expect(found(text(), button({ floating: true }))).toEqual([]);
    expect(found(text({ nested: 'b' }), button())).toEqual([]);
  });

  it('is part of lint and honours a marked exception', () => {
    expect(lint(screen(text(), button())).map((f) => f.rule)).toContain('overlapping');
    const ok = text({ ok: [{ rule: 'overlapping', reason: 'Jess approved it' }] });
    expect(lint(screen(ok, button())).find((f) => f.rule === 'overlapping')?.severity).toBe('deliberate');
  });
});

describe('words nested two deep', () => {
  // a heading, its last word kept on one line with the tag in it (card titles at 200% text)
  const heading = text({ id: 'h', label: '"Dunwich"', box: { x: 127, y: 61, w: 240, h: 83 }, ink: undefined });
  const word = text({ id: 'w', nested: 'h', box: { x: 127, y: 105, w: 251, h: 39 }, ink: undefined });
  const tag = text({ id: 'x', nested: 'w', box: { x: 236, y: 107, w: 141, h: 29 }, ink: undefined });

  it('leaves a tag that is part of the heading alone, in either order', () => {
    expect(found(heading, word, tag)).toEqual([]);
    expect(found(tag, word, heading)).toEqual([]);
  });

  it('still flags words that only lie over the heading', () => {
    expect(found(heading, { ...tag, nested: undefined })).toEqual(['x']);
  });
});
