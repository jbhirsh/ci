// R2: a painted button or pill whose only content is its own label needs room between the label and its
// painted edge, left and right. `padded` skipped it, since the label is the button and no "words" were left
// to measure, so "not enough padding" on a footer button passed the lint twice.

import { describe, expect, it } from 'vitest';
import { labelRoom, lint } from './rules.ts';
import type { Item, Screen } from './types.ts';

const painted = { color: 'rgb(255, 255, 255)', bg: 'rgb(40, 40, 46)', border: '', radius: 10 };
// a 32px high button 100px wide at x 20, its words `l` from its left edge and `r` from its right
const button = (l: number, r: number, over: Partial<Item> = {}, x = 20): Item => ({
  id: `b${x}`,
  label: '"Approve"',
  kind: 'control',
  box: { x, y: 100, w: 100, h: 32 },
  wordsBox: { x: x + l, y: 106, w: 100 - l - r, h: 18 },
  container: `b${x}`,
  centres: { x: true, y: true },
  font: { size: 14, weight: 600, family: 'f' },
  style: painted,
  ...over,
});
const screen = (...items: Item[]): Screen => ({ width: 402, height: 600, items });
const rooms = (...items: Item[]) => labelRoom(screen(...items)).map((f) => f.item);

describe('label room in a painted control', () => {
  it('flags a label that sits hard against the edge, on either side', () => {
    expect(rooms(button(3, 30))).toEqual(['b20']);
    expect(rooms(button(30, 3))).toEqual(['b20']);
  });

  it('flags a label that sticks out of its pill (a chip squeezed narrower than its words)', () => {
    const [f] = labelRoom(screen(button(-4, 30)));
    expect(f.rule).toBe('padded');
    expect(f.measured).toMatch(/sticks out/);
  });

  it('flags a label off the middle of its button by more than a pixel', () => {
    expect(rooms(button(12, 20))).toEqual(['b20']);
    expect(rooms(button(16, 16))).toEqual([]);
    expect(rooms(button(16, 16.9))).toEqual([]);
  });

  it('leaves alone a left-aligned label in a wide row, which is off the middle by design', () => {
    // 100px wide: 16 left and 70 right, as an option card or a list row button reads
    expect(rooms(button(16, 70))).toEqual([]);
    // a button that hugs its words, 12 against 20, is still a slip
    expect(rooms(button(12, 20))).toEqual(['b20']);
  });

  it('passes room of 6px or more, evenly', () => {
    expect(rooms(button(6, 6))).toEqual([]);
    expect(rooms(button(5, 5))).toEqual(['b20']);
  });

  it('leaves alone what is padded by design', () => {
    // a count badge or dot, short and tight
    expect(rooms(button(2, 2, { box: { x: 20, y: 100, w: 100, h: 18 } }))).toEqual([]);
    // an icon button, a unpainted text button, words that wrap, an icon beside words, a clipped label
    expect(rooms(button(2, 2, { iconOnly: true }))).toEqual([]);
    expect(rooms(button(2, 2, { style: { ...painted, bg: 'rgba(0, 0, 0, 0)' } }))).toEqual([]);
    expect(rooms(button(2, 2, { lines: 2 }))).toEqual([]);
    expect(rooms(button(2, 2, { mixed: true }))).toEqual([]);
    expect(rooms(button(2, 2, { clipped: true }))).toEqual([]);
    // a label that is not its own container is padded by its card, not here
    expect(rooms(button(2, 2, { container: 'card' }))).toEqual([]);
  });

  it('leaves alone the segments of a track, which touch their neighbours', () => {
    expect(rooms(button(2, 2, {}, 20), button(2, 2, {}, 120))).toEqual([]);
    // two buttons with a gap between them are not a track
    expect(rooms(button(2, 2, {}, 20), button(2, 2, {}, 130))).toEqual(['b20', 'b130']);
  });

  it('is part of lint and honours a marked exception', () => {
    expect(lint(screen(button(3, 30))).map((f) => f.rule)).toContain('padded');
    const ok = button(3, 30, { ok: [{ rule: 'padded', reason: 'Jess approved it' }] });
    expect(lint(screen(ok)).find((f) => f.rule === 'padded')?.severity).toBe('deliberate');
  });
});
