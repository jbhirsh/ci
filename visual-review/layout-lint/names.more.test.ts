import { describe, expect, it } from 'vitest';
import { namerOf, shorten } from './names.ts';
import type { Box, Item, Screen } from './types.ts';

const at = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  kind: 'text',
  label: `"${id}"`,
  box: at(0, 0, 40, 16),
  ...over,
});
const screen = (items: Item[]): Screen => ({ width: 400, height: 600, items });

describe('shorten: where a clause ends', () => {
  it('ends at a spaced hyphen, and not at a hyphen that starts a word', () => {
    expect(shorten('A clause of some length - and then a long rest of the line follows')).toBe(
      'A clause of some length',
    );
    expect(shorten('Run the command with -verbose flag and then more words after it')).toBe(
      'Run the command with -verbose flag and',
    );
    expect(shorten('A clause of some length-and then a long rest of the line follows')).toBe(
      'A clause of some length-and then a long',
    );
  });

  it('ends at a mark that closes the text', () => {
    // 40 characters, then the full stop that ends the text: a clause of 40
    const clause = 'aaaa bbbb cccc dddd eeee ffff gggg hhhhh';
    expect(clause).toHaveLength(40);
    expect(shorten(`${clause}.`)).toBe(clause);
  });
});

describe('shorten: the words it cuts at', () => {
  it('counts any run of white space as one gap', () => {
    const spaced = 'aa  bb  cc  dd  ee  ff  gg  hh  ii  jj  kk  ll';
    expect(shorten(spaced)).toBe('aa bb cc dd ee ff gg hh ii jj kk ll'.slice(0, 35));
    expect(shorten('aa\t\tbb\n\ncc dddddddddd eeeeeeeeeeee ffffffffffff gggggggggg')).toBe(
      'aa bb cc dddddddddd eeeeeeeeeeee',
    );
  });
});

describe('a piece of text with more text drawn inside its box', () => {
  it('is named by its own words, never split by the words over it', () => {
    const namer = namerOf(
      screen([item('GameRoom', { box: at(0, 0, 200, 40) }), item('3', { box: at(10, 5, 20, 16) })]),
    );
    expect(namer.piece('GameRoom', 'build')).toBe('GameRoom');
  });
});
