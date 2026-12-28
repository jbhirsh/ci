// tapArea's one exception (WCAG 2.5.8): inline sentence links or buttons take line size. Other small
// ones still need 44px. tap.inline.integration.test.ts covers MEASURE's side.
import { describe, expect, it } from 'vitest';
import { tapArea } from './rules.ts';
import type { Item, Screen } from './types.ts';

const words: Item = {
  id: 'p',
  label: '"Definitions from Wiktionary"',
  kind: 'text',
  box: { x: 16, y: 100, w: 300, h: 18 },
};
const link = (over: Partial<Item> = {}): Item => ({
  id: 'a',
  label: '"Wiktionary"',
  kind: 'control',
  box: { x: 120, y: 101, w: 60, h: 15 },
  inline: true,
  parent: 'p',
  ...over,
});
const screen = (items: Item[]): Screen => ({ width: 402, height: 800, items });

describe('tapArea and a link in a sentence', () => {
  it('leaves a link drawn inline in a paragraph alone', () => {
    expect(tapArea(screen([words, link()]))).toEqual([]);
  });

  it('still holds a small control that is not inline, or not in words, or has no parent', () => {
    expect(tapArea(screen([words, link({ inline: undefined })]))).toHaveLength(1);
    expect(tapArea(screen([{ ...words, kind: 'box', label: 'a box' }, link()]))).toHaveLength(1);
    expect(tapArea(screen([words, link({ parent: undefined })]))).toHaveLength(1);
    expect(tapArea(screen([link({ parent: 'gone' })]))).toHaveLength(1);
  });
});
