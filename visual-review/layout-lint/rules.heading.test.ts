// R4: a heading must not be smaller than the body text under it. No rule compared them: `text-sizes` only counts
// sizes, so a plan page with headings smaller than their lines passed.

import { describe, expect, it } from 'vitest';
import { headingSize, lint } from './rules.ts';
import type { Item, Screen } from './types.ts';

const text = (id: string, y: number, size: number, over: Partial<Item> = {}): Item => ({
  id,
  label: `"${id}"`,
  kind: 'text',
  box: { x: 20, y, w: 300, h: size + 4 },
  font: { size, weight: 400, family: 'f' },
  component: ['How to play'],
  ...over,
});
const heading = (size: number, over: Partial<Item> = {}) =>
  text('Goal', 100, size, { heading: true, ...over });
const body = (y: number, size = 16, over: Partial<Item> = {}) => text(`line${y}`, y, size, over);
const screen = (...items: Item[]): Screen => ({ width: 402, height: 900, items });
const found = (...items: Item[]) => headingSize(screen(...items)).map((f) => f.item);

describe('heading size against the text under it', () => {
  it('flags a heading smaller than its lines', () => {
    const [f] = headingSize(screen(heading(14), body(130), body(160)));
    expect(f.item).toBe('Goal');
    expect(f.rule).toBe('text-sizes');
    expect(f.measured).toMatch(/14px/);
    expect(f.measured).toMatch(/16px/);
  });

  it('passes a heading larger than, or as large as and heavier than, its lines', () => {
    expect(found(heading(20), body(130))).toEqual([]);
    expect(found(heading(16, { font: { size: 16, weight: 700, family: 'f' } }), body(130))).toEqual(
      [],
    );
    expect(found(heading(16), body(130))).toEqual(['Goal']);
  });

  it('passes a small heading that is heavier than its lines', () => {
    expect(found(heading(14, { font: { size: 14, weight: 700, family: 'f' } }), body(130))).toEqual(
      [],
    );
  });

  it('leaves alone a small uppercase section label and a heading with nothing under it', () => {
    expect(found(heading(12, { upper: true }), body(130))).toEqual([]);
    expect(found(heading(14))).toEqual([]);
    // text above it, or in another component, or far below, is not its body
    expect(found(heading(14), body(40))).toEqual([]);
    expect(found(heading(14), body(130, 16, { component: ['Other'] }))).toEqual([]);
    expect(found(heading(14), body(700))).toEqual([]);
  });

  it('does not take another heading, or text of a smaller size, for body text', () => {
    expect(found(heading(14), text('Next', 130, 16, { heading: true }))).toEqual([]);
    expect(found(heading(14), body(130, 13))).toEqual([]);
  });

  it('is part of lint and honours a marked exception', () => {
    expect(lint(screen(heading(14), body(130))).map((f) => f.item)).toContain('Goal');
    const ok = heading(14, { ok: [{ rule: 'text-sizes', reason: 'Jess approved it' }] });
    expect(
      lint(screen(ok, body(130))).find((f) => f.item === 'Goal' && f.rule === 'text-sizes')
        ?.severity,
    ).toBe('deliberate');
  });

  it('judges a heading against the text that follows it, not a larger number further down', () => {
    // a small heading, a 14px caption right under it, then a 24px figure: the caption is its body
    const figure = text('figure', 160, 24, { font: { size: 24, weight: 700, family: 'f' } });
    expect(found(heading(16), body(130, 14), figure)).toEqual([]);
    expect(found(heading(14), body(130, 16), figure)).toEqual(['Goal']);
  });
});
