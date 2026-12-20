// besideWords: an icon beside its control's own words sits halfway up their capitals.
import { describe, expect, it } from 'vitest';
import { besideWords, lint } from './rules.ts';
import type { Item, Screen } from './types.ts';

const words = { x: 40, y: 100, w: 80, h: 10 };
const pill = (over: Partial<Item> = {}): Item => ({
  id: 'p',
  label: '"Regenerate"',
  key: 'p',
  kind: 'control',
  box: { x: 10, y: 90, w: 120, h: 32 },
  mixed: true,
  words,
  ...over,
});
// an icon 16px wide left of the words, its ink `dy` below their middle (105)
const icon = (dy: number, over: Partial<Item> = {}): Item => ({
  id: 'i',
  label: 'the icon',
  key: 'i',
  kind: 'icon',
  container: 'p',
  box: { x: 20, y: 97, w: 16, h: 16 },
  ink: { x: 22, y: 100 + dy, w: 10, h: 10 },
  ...over,
});
const scr = (...items: Item[]): Screen => ({ width: 402, height: 600, items });

describe('besideWords', () => {
  it('names an icon more than 1px off the middle of the words beside it, either way', () => {
    expect(besideWords(scr(pill(), icon(0)))).toEqual([]);
    expect(besideWords(scr(pill(), icon(1)))).toEqual([]);
    expect(besideWords(scr(pill(), icon(-1)))).toEqual([]);
    const high = besideWords(scr(pill(), icon(-1.38)));
    expect(high).toHaveLength(1);
    expect(high[0]).toMatchObject({
      rule: 'aligned',
      item: 'i',
      title: 'the icon is a little higher than the words beside it',
      measured: "ink centre is -1.38px from the middle of the words' capitals (limit 1px)",
    });
    expect(besideWords(scr(pill(), icon(3)))[0].title).toBe(
      'the icon is some way lower than the words beside it',
    );
  });

  it('runs with the other checks', () => {
    expect(
      lint(scr(pill(), icon(-2)))
        .filter((f) => f.item === 'i')
        .map((f) => f.rule),
    ).toContain('aligned');
  });

  it('leaves out an icon over its words, one with no ink, a control with no words and a text item', () => {
    // over the words: its box shares their width, from either side
    expect(besideWords(scr(pill(), icon(-3, { box: { x: 39, y: 97, w: 16, h: 16 } })))).toEqual([]);
    expect(besideWords(scr(pill(), icon(-3, { box: { x: 119, y: 97, w: 16, h: 16 } })))).toEqual(
      [],
    );
    // just clear of them on each side, it is beside them
    expect(
      besideWords(scr(pill(), icon(-3, { box: { x: 24, y: 97, w: 16, h: 16 } }))),
    ).toHaveLength(1);
    expect(
      besideWords(scr(pill(), icon(-3, { box: { x: 120, y: 97, w: 16, h: 16 } }))),
    ).toHaveLength(1);
    expect(besideWords(scr(pill(), icon(-3, { ink: null })))).toEqual([]);
    expect(besideWords(scr(pill({ words: undefined }), icon(-3)))).toEqual([]);
    expect(besideWords(scr(pill(), icon(-3, { kind: 'text' })))).toEqual([]);
    expect(besideWords(scr(pill(), icon(-3, { container: undefined })))).toEqual([]);
    expect(besideWords(scr(pill(), icon(-3, { container: 'elsewhere' })))).toEqual([]);
  });
});
