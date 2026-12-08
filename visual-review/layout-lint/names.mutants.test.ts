import { describe, expect, it } from 'vitest';
import { namerOf, shorten } from './names.ts';
import type { Box, Item, Screen } from './types.ts';

const item = (id: string, over: Partial<Item> = {}): Item =>
  ({ id, kind: 'text', label: `"${id}"`, box: { x: 0, y: 0, w: 40, h: 16 }, ...over }) as Item;
const screen = (items: Item[], extra: Partial<Screen> = {}): Screen => ({
  width: 400,
  height: 600,
  items,
  ...extra,
});
const at = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
const font = (size: number, weight: number, family = 'x') => ({ size, weight, family });

describe('shorten', () => {
  it('leaves 40 characters or fewer alone, clause or not', () => {
    expect(shorten('Hello wonderful world. More')).toBe('Hello wonderful world. More');
    expect(shorten('aaaaaaaaaaaa bbbbbbbbbbbb. ccccccccccccc')).toBe(
      'aaaaaaaaaaaa bbbbbbbbbbbb. ccccccccccccc',
    );
    expect('aaaaaaaaaaaa bbbbbbbbbbbb. ccccccccccccc'.length).toBe(40);
  });
  it('leaves a single long word whole, with its trailing punctuation', () => {
    expect(shorten(`${'a'.repeat(45)},`)).toBe(`${'a'.repeat(45)},`);
  });
  it('takes a first clause of up to 40 characters, and drops its trailing marks', () => {
    expect(shorten('Hello there world,;. Then more text that goes on and on and on')).toBe(
      'Hello there world',
    );
    const forty = 'aaaaaaaaaaaa bbbbbbbbbbbb cccccccccc ddd';
    expect(forty.length).toBe(40);
    expect(shorten(`${forty}. Next sentence that is long enough`)).toBe(forty);
  });
  it('splits a clause at an em dash and an en dash', () => {
    expect(shorten('A clause of some length — and then a long rest of the line follows')).toBe(
      'A clause of some length',
    );
    expect(shorten('A clause of some length – and then a long rest of the line follows')).toBe(
      'A clause of some length',
    );
    expect(shorten('Is this a clause of some length? And then a long rest of the line')).toBe(
      'Is this a clause of some length',
    );
    expect(shorten('This is a clause of some length! And then a long rest of the line')).toBe(
      'This is a clause of some length',
    );
  });
  it('finds a clause only from the start of the text', () => {
    expect(
      shorten('short\nA clause that ends here. And more words continue for a long time after.'),
    ).toBe('short A clause that ends here. And more');
  });
  it('falls back to words when the clause is over 40 characters', () => {
    expect(
      shorten('This first sentence has far more than forty characters in it. Second one here ok.'),
    ).toBe('This first sentence has far more than');
  });
  it('cuts at a word, keeping a prefix of exactly 40 characters', () => {
    const w = `${'a'.repeat(20)} ${'b'.repeat(19)}`;
    expect(w.length).toBe(40);
    expect(shorten(`${w} dddd`)).toBe(w);
  });
  it('takes the first word when it alone is over 40, and splits on runs of spaces', () => {
    expect(shorten(`${'x'.repeat(45)} tail`)).toBe('x'.repeat(45));
    expect(shorten(`${'a'.repeat(20)}  ${'b'.repeat(20)}  ${'c'.repeat(12)}`)).toBe('a'.repeat(20));
    expect(shorten(`${'x'.repeat(45)},;  tail`)).toBe('x'.repeat(45));
  });
  it('strips every trailing mark of a word cut', () => {
    expect(shorten(`${'a'.repeat(30)},; ${'b'.repeat(30)}`)).toBe('a'.repeat(30));
  });
});

describe('words of text pieces', () => {
  it('collapses runs of spaces and drops drawn marks', () => {
    const n = namerOf(screen([item('a', { label: '"Hello    big   world"' })]));
    expect(n.piece('a', 'build')).toBe('Hello big world');
    const m = namerOf(screen([item('b', { label: '"One ✕ Two"' })]));
    expect(m.piece('b', 'build')).toBe('One Two');
  });
  it('puts a colon before a trailing Any of up to two words', () => {
    const p = (label: string) =>
      namerOf(screen([item('a', { label: `"${label}"` })])).piece('a', 'build');
    expect(p('Time Any')).toBe('Time: Any');
    expect(p('Good for Any')).toBe('Good for: Any');
    expect(p('one two three Any')).toBe('one two three Any');
    expect(p('Time Any more')).toBe('Time Any more');
    expect(p('Time: Any')).toBe('Time: Any');
    expect(p('A Any')).toBe('A: Any');
  });
  it('keeps a two-letter word and a letter with a digit, and drops a lone glyph', () => {
    const p = (label: string) =>
      namerOf(screen([item('a', { label: `"${label}"` })])).piece('a', 'build');
    expect(p('AB')).toBe('AB');
    expect(p('1a')).toBe('1a');
    expect(p('a1')).toBe('a1');
    expect(p('A')).toBe('mark');
  });
});

describe('numbers and marks', () => {
  const p = (label: string, extra: Item[] = []) =>
    namerOf(screen([item('a', { label: `"${label}"`, box: at(10, 100, 12, 12) }), ...extra])).piece(
      'a',
      'build',
    );
  it('calls a bare number a number, however many digits', () => {
    expect(p('3')).toBe('number');
    expect(p('12')).toBe('number');
    expect(p('▲3')).toBe('number');
  });
  it('keeps a hash number and a number with letters as its own words', () => {
    expect(p('#12')).toBe('#12');
    expect(p('12a')).toBe('12a');
  });
  it('calls a lone digit with a sign a mark, and names each drawn mark', () => {
    expect(p('-3')).toBe('mark');
    expect(p('•')).toBe('mark');
    expect(p('▲')).toBe('sort arrow');
    expect(p('▼')).toBe('sort arrow');
    expect(p('▴')).toBe('sort arrow');
    expect(p('▾')).toBe('sort arrow');
    for (const c of ['›', '‹', '▸', '◂', '⌄', '⌃']) expect(p(c)).toBe('chevron');
    for (const c of ['✕', '✖', '×']) expect(p(c)).toBe('close mark');
  });
  it('says what a mark or number sits beside or under', () => {
    const near = item('near', { label: '"Players"', box: at(30, 100, 40, 12) });
    expect(p('▲', [near])).toBe('sort arrow in Players');
    expect(p('3', [near])).toBe('number in Players');
  });
  it('is not its own neighbour', () => {
    expect(p('12')).toBe('number');
  });
});

describe('explicit names', () => {
  const p = (over: Partial<Item>) =>
    namerOf(screen([item('a', { label: 'a box', kind: 'box', explicit: true, ...over })])).piece(
      'a',
      'build',
    );
  it('reads the key, else the label, without its prefix, number and dashes', () => {
    expect(p({ key: 'filter-bar_sort#2' })).toBe('filter bar sort');
    expect(p({ key: 'ctl:filter--bar#12' })).toBe('filter bar');
    expect(p({ key: undefined, label: 'plain-label' })).toBe('plain label');
  });
  it('strips a hash number only at the end, and a prefix only at the start', () => {
    expect(p({ key: 'a#12-b' })).toBe('a#12 b');
    expect(p({ key: 'x-ab:cd' })).toBe('x ab:cd');
    expect(p({ key: 'abc:d' })).toBe('d');
    expect(p({ key: 'a#12' })).toBe('a');
  });
  it('prefers the key over the label', () => {
    expect(p({ key: 'from-key', label: 'from-label' })).toBe('from key');
  });
  it('words an explicit quoted label as its text', () => {
    expect(p({ label: '"Hello"', key: 'k' })).toBe('Hello');
  });
});

describe('value-like words', () => {
  const owned = (value: string) => {
    const s = screen([
      item('c', { kind: 'control', label: `"Players${value}"`, box: at(10, 10, 200, 40) }),
      item('l', { label: '"Players"', box: at(20, 20, 50, 16), container: 'c' }),
      item('v', { label: `"${value}"`, box: at(120, 20, 40, 16), container: 'c' }),
    ]);
    return namerOf(s).piece('v', 'build');
  };
  it('give a value its label: a number, a range, a decimal, Any', () => {
    expect(owned('4')).toBe('Players: 4');
    expect(owned('2–7')).toBe('Players: 2–7');
    expect(owned('1.5')).toBe('Players: 1.5');
    expect(owned('Any')).toBe('Players: Any');
    expect(owned('any')).toBe('Players: any');
  });
  it('do not label words that merely start or end like a value', () => {
    expect(owned('Anything')).toBe('Anything');
    expect(owned('x4')).toBe('x4');
  });
  it('are named by the label two levels up, past a container that is neither box nor control', () => {
    const s = screen([
      item('c', { kind: 'control', label: '"Players4"', box: at(10, 10, 200, 40) }),
      item('l', { label: '"Players"', box: at(20, 20, 50, 16), container: 'c' }),
      item('w', { kind: 'image', label: 'a picture', box: at(110, 15, 80, 30), container: 'c' }),
      item('v', { label: '"4"', box: at(120, 20, 40, 16), container: 'w' }),
    ]);
    expect(namerOf(s).piece('v', 'build')).toBe('Players: 4');
  });
  it('keep to themselves when the holder has other than a label and the value', () => {
    const three = screen([
      item('c', { kind: 'control', label: '"APlayers4"', box: at(10, 10, 300, 40) }),
      item('a', { label: '"A"', box: at(15, 20, 10, 16), container: 'c' }),
      item('l', { label: '"Players"', box: at(40, 20, 50, 16), container: 'c' }),
      item('v', { label: '"4"', box: at(120, 20, 40, 16), container: 'c' }),
    ]);
    expect(namerOf(three).piece('v', 'build')).toBe('number in A Players 4');
    const wrong = screen([
      item('c', { kind: 'control', label: '"4Players"', box: at(10, 10, 300, 40) }),
      item('v', { label: '"4"', box: at(20, 20, 20, 16), container: 'c' }),
      item('l', { label: '"Players"', box: at(60, 20, 50, 16), container: 'c' }),
    ]);
    expect(namerOf(wrong).piece('v', 'build')).toBe('number in 4 Players');
  });
  it('end at a loop of containers', () => {
    const s = screen([
      item('x', { kind: 'image', label: 'x', box: at(0, 0, 100, 100), container: 'y' }),
      item('y', { kind: 'image', label: 'y', box: at(0, 0, 100, 100), container: 'x' }),
      item('v', { label: '"4"', box: at(10, 10, 20, 16), container: 'x' }),
    ]);
    expect(namerOf(s).piece('v', 'build')).toBe('number');
  });
});

describe('words of a control', () => {
  const control = (label: string, texts: string[], over: Partial<Item> = {}) => {
    const items = [
      item('c', { kind: 'control', label: `"${label}"`, box: at(10, 10, 400, 40), ...over }),
      ...texts.map((t, i) =>
        item(`t${i}`, { label: `"${t}"`, box: at(20 + i * 60, 20, 50, 16), container: 'c' }),
      ),
    ];
    return namerOf(screen(items)).piece('c', 'build');
  };
  it('splits a label run together when no piece holds its words', () => {
    expect(control('PlayersAny', [])).toBe('Players: Any');
    expect(control('Players4', [])).toBe('Players: 4');
    expect(control('Time2–7', [])).toBe('Time: 2–7');
    expect(control('Sort2Go', [])).toBe('Sort 2 Go');
    expect(control('fooBar', [])).toBe('foo Bar');
    expect(control('Play now', [])).toBe('Play now');
  });
  it('takes the label when the pieces say something else', () => {
    expect(control('Foo', ['Bar'])).toBe('Foo');
  });
  it('takes the pieces, joined, when they spell the label', () => {
    expect(control('foobar', ['foo', 'bar'])).toBe('foo bar');
    expect(control('TimeAny', ['Time', 'Any'])).toBe('Time: Any');
  });
  it('shortens many pieces to the first two and a count', () => {
    expect(control('abcd', ['a', 'b', 'c', 'd'])).toBe('a b c d');
    expect(control('abcde', ['a', 'b', 'c', 'd', 'e'])).toBe('a, b and 3 others');
  });
  it('holds a piece only inside the control, to half a pixel', () => {
    const edge = (first: Box, second: Box) =>
      namerOf(
        screen([
          item('c', { kind: 'control', label: '"foobar"', box: at(10, 10, 100, 40) }),
          item('t0', { label: '"foo"', box: first, container: 'c' }),
          item('t1', { label: '"bar"', box: second, container: 'c' }),
        ]),
      ).piece('c', 'build');
    const f = at(20, 20, 20, 16);
    const b = at(60, 20, 20, 16);
    expect(edge(f, b)).toBe('foo bar');
    expect(edge(at(9.5, 20, 20, 16), b)).toBe('foo bar');
    expect(edge(at(9.4, 20, 20, 16), b)).toBe('foobar');
    expect(edge(at(20, 9.5, 20, 16), b)).toBe('foo bar');
    expect(edge(at(20, 9.4, 20, 16), b)).toBe('foobar');
    expect(edge(f, at(90.5, 20, 20, 16))).toBe('foo bar');
    expect(edge(f, at(90.5, 20, 20.2, 16))).toBe('foobar');
    expect(edge(f, at(60, 20, 20, 30.5))).toBe('foo bar');
    expect(edge(f, at(60, 20, 20, 30.6))).toBe('foobar');
  });
  it('reads words in order: on a line left to right, otherwise top to bottom', () => {
    const s = screen([
      item('c', { kind: 'control', label: '"onetwothree"', box: at(10, 10, 200, 100) }),
      item('b', { label: '"two"', box: at(80, 20, 30, 16), container: 'c' }),
      item('a', { label: '"one"', box: at(20, 20, 30, 16), container: 'c' }),
      item('d', { label: '"three"', box: at(20, 60, 30, 16), container: 'c' }),
    ]);
    expect(namerOf(s).piece('c', 'build')).toBe('one two three');
    const s2 = screen([
      item('c', { kind: 'control', label: '"onetwo"', box: at(10, 10, 200, 100) }),
      item('b', { label: '"two"', box: at(20, 60, 30, 16), container: 'c' }),
      item('a', { label: '"one"', box: at(80, 20, 30, 16), container: 'c' }),
    ]);
    expect(namerOf(s2).piece('c', 'build')).toBe('one two');
  });
  it('lines up words that overlap by half their height', () => {
    const s = screen([
      item('c', { kind: 'control', label: '"twoone"', box: at(10, 10, 200, 100) }),
      item('b', { label: '"two"', box: at(20, 28, 30, 16), container: 'c' }),
      item('a', { label: '"one"', box: at(80, 20, 30, 16), container: 'c' }),
    ]);
    // 8px of 16 overlap: the same line, so left to right
    expect(namerOf(s).piece('c', 'build')).toBe('two one');
    const s3 = screen([
      item('c', { kind: 'control', label: '"onetwo"', box: at(10, 10, 200, 100) }),
      item('b', { label: '"two"', box: at(20, 29, 30, 16), container: 'c' }),
      item('a', { label: '"one"', box: at(80, 20, 30, 16), container: 'c' }),
    ]);
    expect(namerOf(s3).piece('c', 'build')).toBe('one two');
  });
  it('drops a repeated word', () => {
    expect(control('GoGo', ['Go', 'Go'])).toBe('Go Go');
  });
});

describe('a bar of controls', () => {
  const bar = (names: string[], extra: Item[] = [], barOver: Partial<Item> = {}) => {
    const items: Item[] = [
      item('bar', { kind: 'box', label: '"bar"', box: at(0, 0, 500, 60), ...barOver }),
      ...names.map((t, i) =>
        item(`c${i}`, {
          kind: 'control',
          label: `"${t}"`,
          box: at(5 + i * 70, 10, 60, 34),
          container: 'bar',
        }),
      ),
      ...extra,
    ];
    return namerOf(screen(items)).piece('bar', 'build');
  };
  it('is named by its controls: two, four, and five or more', () => {
    expect(bar(['Sort', 'Time'])).toBe('Sort, Time');
    expect(bar(['A1', 'B1', 'C1', 'D1'])).toBe('A1, B1, C1, D1');
    expect(bar(['A1', 'B1', 'C1', 'D1', 'E1'])).toBe('A1, B1 and 3 others');
    expect(bar(['A1', 'B1', 'C1', 'D1', 'E1', 'F1'])).toBe('A1, B1 and 4 others');
  });
  it('counts a repeated control once, and none that has no words', () => {
    expect(bar(['Sort', 'Sort', 'Time'])).toBe('Sort, Time');
    expect(bar(['Sort', '✕', 'Time'])).toBe('Sort, Time');
    expect(bar(['Sort', 'Sort'])).toBe('bar');
  });
  it('is not named by its own words as one of its controls', () => {
    const s = screen([
      item('bar', { kind: 'control', label: '"TitleAB"', box: at(0, 0, 400, 60) }),
      item('title', { label: '"Title"', box: at(5, 5, 40, 14), container: 'bar' }),
      item('a', { kind: 'control', label: '"A"', box: at(100, 10, 60, 34), container: 'bar' }),
      item('b', { kind: 'control', label: '"B"', box: at(200, 10, 60, 34), container: 'bar' }),
    ]);
    expect(namerOf(s).piece('bar', 'build')).toBe('A, B');
  });
  it('leaves out a control that sits inside another control of its own', () => {
    const s = screen([
      item('bar', { kind: 'box', label: '"bar"', box: at(0, 0, 400, 60) }),
      item('a', { kind: 'control', label: '"A1"', box: at(5, 10, 120, 34), container: 'bar' }),
      item('inner', { kind: 'control', label: '"Inner"', box: at(70, 12, 50, 30), container: 'a' }),
      item('b', { kind: 'control', label: '"B1"', box: at(200, 10, 60, 34), container: 'bar' }),
      item('c', { kind: 'control', label: '"C1"', box: at(300, 10, 60, 34), container: 'bar' }),
    ]);
    expect(namerOf(s).piece('bar', 'build')).toBe('A1, B1, C1');
  });
  it('counts a control behind a plain box, but stops at a loop of containers', () => {
    const s = screen([
      item('bar', { kind: 'box', label: '"bar"', box: at(0, 0, 400, 60) }),
      item('wrap', { kind: 'box', label: '"wrap"', box: at(0, 0, 400, 60), container: 'bar' }),
      item('a', { kind: 'control', label: '"A1"', box: at(5, 10, 60, 34), container: 'wrap' }),
      item('b', { kind: 'control', label: '"B1"', box: at(100, 10, 60, 34), container: 'bar' }),
    ]);
    expect(namerOf(s).piece('bar', 'build')).toBe('A1, B1');
    const loop = screen([
      item('bar', { kind: 'box', label: '"bar"', box: at(0, 0, 400, 60) }),
      item('x', { kind: 'box', label: '"x"', box: at(0, 0, 400, 60), container: 'y' }),
      item('y', { kind: 'box', label: '"y"', box: at(0, 0, 400, 60), container: 'x' }),
      item('a', { kind: 'control', label: '"A1"', box: at(5, 10, 60, 34), container: 'x' }),
      item('b', { kind: 'control', label: '"B1"', box: at(100, 10, 60, 34), container: 'bar' }),
    ]);
    expect(namerOf(loop).piece('bar', 'build')).toBe('A1, B1');
  });
  it('is not cut off by a control that holds the whole bar', () => {
    const s = screen([
      item('outer', { kind: 'control', label: '"outer"', box: at(0, 0, 400, 80) }),
      item('bar', { kind: 'box', label: '"bar"', box: at(0, 0, 400, 60), container: 'outer' }),
      item('a', { kind: 'control', label: '"A1"', box: at(5, 10, 60, 34), container: 'bar' }),
      item('b', { kind: 'control', label: '"B1"', box: at(100, 10, 60, 34), container: 'bar' }),
    ]);
    expect(namerOf(s).piece('bar', 'build')).toBe('A1, B1');
  });
  it('ignores a control with no quoted label, and a plain box with a control kind mismatch', () => {
    const s = screen([
      item('bar', { kind: 'box', label: '"bar"', box: at(0, 0, 400, 60) }),
      item('a', { kind: 'control', label: 'a button', box: at(5, 10, 60, 34), container: 'bar' }),
      item('b', { kind: 'control', label: '"B1"', box: at(100, 10, 60, 34), container: 'bar' }),
      item('c', { kind: 'box', label: '"C1"', box: at(200, 10, 60, 34), container: 'bar' }),
    ]);
    expect(namerOf(s).piece('bar', 'build')).toBe('bar');
  });
  it('names a control from its first piece, else its own words', () => {
    const s = screen([
      item('bar', { kind: 'box', label: '"bar"', box: at(0, 0, 400, 60) }),
      item('a', { kind: 'control', label: '"Aone"', box: at(5, 10, 100, 34), container: 'bar' }),
      item('at', { label: '"Atext"', box: at(10, 15, 40, 14), container: 'a' }),
      item('b', { kind: 'control', label: '"Bonly"', box: at(150, 10, 60, 34), container: 'bar' }),
    ]);
    expect(namerOf(s).piece('bar', 'build')).toBe('Atext, Bonly');
  });
});

describe('the anchor of a piece', () => {
  const small = screen([
    item('ctl', { kind: 'control', label: '"Save"', box: at(10, 10, 100, 40) }),
    item('ico', {
      kind: 'icon',
      label: 'an icon',
      box: at(20, 20, 12, 12),
      container: 'ctl',
    }),
  ]);
  it('names an icon by the control that holds it', () => {
    expect(namerOf(small).place('ico', 'build')).toBe('Save');
    expect(namerOf(small).piece('ico', 'build')).toBe('icon in Save');
  });
  it('skips a holder a quarter of the screen or more, and takes one just under', () => {
    const holder = (w: number, h: number) =>
      namerOf(
        screen([
          item('ctl', { kind: 'control', label: '"Save"', box: at(0, 0, w, h) }),
          item('ico', { kind: 'icon', label: 'an icon', box: at(5, 5, 12, 12), container: 'ctl' }),
        ]),
      ).place('ico', 'build');
    expect(holder(300, 200)).toBe('Top of the screen');
    expect(holder(300, 199)).toBe('Save');
    expect(holder(300, 201)).toBe('Top of the screen');
  });
  it('skips a holder that is an icon, and one with no name', () => {
    const s = screen([
      item('outer', { kind: 'control', label: '"Outer"', box: at(0, 0, 100, 100) }),
      item('mid', {
        kind: 'icon',
        label: 'an icon',
        explicit: true,
        key: 'mid-name',
        box: at(5, 5, 50, 50),
        container: 'outer',
      }),
      item('anon', { kind: 'box', label: 'a box', box: at(6, 6, 40, 40), container: 'mid' }),
      item('ico', { kind: 'icon', label: 'an icon', box: at(10, 10, 12, 12), container: 'anon' }),
    ]);
    expect(namerOf(s).place('ico', 'build')).toBe('Outer');
  });
  it('takes an explicitly named holder with no quoted words', () => {
    const s = screen([
      item('named', {
        kind: 'box',
        label: 'a box',
        explicit: true,
        key: 'toolbar',
        box: at(0, 0, 100, 100),
      }),
      item('ico', { kind: 'icon', label: 'an icon', box: at(10, 10, 12, 12), container: 'named' }),
    ]);
    expect(namerOf(s).place('ico', 'build')).toBe('toolbar');
  });
  it('goes past a holder that says the same words as the piece', () => {
    const s = screen([
      item('outer', { kind: 'control', label: '"Outer"', box: at(0, 0, 200, 100) }),
      item('same', {
        kind: 'control',
        label: '"Same"',
        box: at(5, 5, 100, 50),
        container: 'outer',
      }),
      item('t', { label: '"Same"', box: at(10, 10, 40, 14), container: 'same' }),
    ]);
    expect(namerOf(s).place('t', 'build')).toBe('Outer');
  });
  it('stops at a loop of containers', () => {
    const s = screen([
      item('x', { kind: 'image', label: 'x', box: at(0, 0, 100, 100), container: 'y' }),
      item('y', { kind: 'image', label: 'y', box: at(0, 0, 100, 100), container: 'x' }),
      item('v', { kind: 'icon', label: 'an icon', box: at(10, 10, 12, 12), container: 'x' }),
    ]);
    expect(namerOf(s).place('v', 'build')).toBe('Top of the screen');
  });
});

describe('the heading above a piece', () => {
  const target = (over: Partial<Item> = {}) =>
    item('T', {
      kind: 'icon',
      label: 'an icon',
      box: at(10, 100, 100, 20),
      font: font(13, 400),
      ...over,
    });
  const head = (o: Partial<Item> = {}, t: Partial<Item> = {}, extra: Item[] = []) =>
    namerOf(
      screen([
        item('H', {
          label: '"Heading"',
          box: at(10, 60, 60, 14),
          font: font(13, 600),
          ...o,
        }),
        target(t),
        ...extra,
      ]),
    ).place('T', 'build');
  const NONE = 'Top of the screen';
  it('is the bold words above', () => {
    expect(head()).toBe('Heading');
  });
  it('is only text with quoted words that read as words', () => {
    expect(head({ kind: 'box' })).toBe(NONE);
    expect(head({ label: 'Heading' })).toBe(NONE);
    expect(head({ label: '"▲"' })).toBe(NONE);
  });
  it('is set apart by weight 600, capitals, or a size a seventh larger', () => {
    expect(head({ font: font(13, 600) })).toBe('Heading');
    expect(head({ font: font(13, 599, 'y') })).toBe(NONE);
    expect(head({ label: '"GOOD FOR"', font: font(13, 400, 'y') })).toBe('GOOD FOR');
    expect(head({ label: '"Good for"', font: font(13, 400, 'y') })).toBe(NONE);
    expect(head({ label: '"123 456"', font: font(13, 400, 'y') })).toBe(NONE);
    expect(head({ label: '"good"', font: font(13, 400, 'y') })).toBe(NONE);
    expect(head({ font: font(15, 400) })).toBe('Heading');
    expect(head({ font: font(14, 400) })).toBe(NONE);
    expect(head({ font: font(23, 400) }, { font: font(20, 400) })).toBe('Heading');
    expect(head({ font: font(22.9, 400) }, { font: font(20, 400) })).toBe(NONE);
  });
  it('compares size with 99 when the piece has no font, and with its own when it has', () => {
    expect(head({ font: font(120, 400) }, { font: undefined })).toBe('Heading');
    expect(head({ font: font(100, 400) }, { font: undefined })).toBe(NONE);
    expect(head({ font: font(16, 400) }, { font: font(13, 400) })).toBe('Heading');
    expect(head({ font: font(12, 400) }, { font: font(13, 400) })).toBe(NONE);
    expect(head({ font: undefined })).toBe(NONE);
  });
  it('is not a piece that looks exactly like the one it would head', () => {
    expect(head({ font: font(13, 600) }, { font: font(13, 600) })).toBe(NONE);
    expect(head({ font: font(14, 600) }, { font: font(13, 600) })).toBe('Heading');
    expect(head({ font: font(13, 600, 'y') }, { font: font(13, 600) })).toBe('Heading');
    expect(head({ font: font(13, 700) }, { font: font(13, 600) })).toBe('Heading');
    expect(head({ font: font(13, 600) }, { font: undefined })).toBe('Heading');
  });
  it('is not words inside a small control, but is words in a full-width row', () => {
    const wrap = (w: number, kind: Item['kind'] = 'control') =>
      head({ container: 'W' }, {}, [item('W', { kind, label: '"wrap"', box: at(0, 55, w, 30) })]);
    expect(wrap(300)).toBe(NONE);
    expect(wrap(319)).toBe(NONE);
    expect(wrap(320)).toBe('Heading');
    expect(wrap(321)).toBe('Heading');
    expect(wrap(300, 'box')).toBe('Heading');
    expect(head({ container: 'missing' })).toBe('Heading');
  });
  it('stands above, to 300px away, and may overlap by 2px', () => {
    const gap = (g: number) => head({ box: at(10, 100 - g - 14, 60, 14) });
    expect(gap(-2)).toBe('Heading');
    expect(gap(-3)).toBe(NONE);
    expect(gap(0)).toBe('Heading');
    expect(gap(300)).toBe('Heading');
    expect(gap(301)).toBe(NONE);
  });
  it('overlaps the piece by 30% of the narrower of the two', () => {
    const over = (x: number, w: number, tw = 100) =>
      head({ box: at(x, 60, w, 14) }, { box: at(52, 100, tw, 20) });
    // heading 10..70, piece 52..152: 18 across, 30% of 60 is 18
    expect(over(10, 60)).toBe('Heading');
    expect(over(9, 60)).toBe(NONE);
    expect(over(11, 60)).toBe('Heading');
    // narrow heading: the narrower width counts, not the wider
    expect(over(40, 40)).toBe('Heading');
    expect(over(10, 100, 100)).toBe('Heading');
    expect(over(22, 60)).toBe('Heading');
    expect(over(200, 60)).toBe(NONE);
  });
  it('is the nearest, and for a tie within a pixel the wider overlap, first on a full tie', () => {
    const two = (a: Partial<Item>, b: Partial<Item>) =>
      namerOf(
        screen([
          item('A', { label: '"A head"', font: font(13, 600), box: at(10, 60, 60, 14), ...a }),
          item('B', { label: '"B head"', font: font(13, 600), box: at(10, 60, 60, 14), ...b }),
          target(),
        ]),
      ).place('T', 'build');
    const g = (gap: number, w = 60) => ({ box: at(10, 100 - gap - 14, w, 14) });
    expect(two(g(40), g(20))).toBe('B head');
    expect(two(g(20), g(40))).toBe('A head');
    expect(two(g(20, 30), g(21, 50))).toBe('B head');
    expect(two(g(21, 50), g(20, 30))).toBe('A head');
    expect(two(g(20, 30), g(22, 50))).toBe('A head');
    expect(two(g(20, 50), g(20, 30))).toBe('A head');
    expect(two(g(20, 30), g(20, 50))).toBe('B head');
    expect(two(g(20, 50), g(20, 50))).toBe('A head');
    expect(two(g(21, 30), g(20, 30))).toBe('A head');
    expect(two(g(20, 30), g(21, 30))).toBe('A head');
    expect(two(g(21, 50), g(20, 30))).toBe('A head');
  });
  it('cleans the heading as a name: a trailing Any gets a colon, a long one is cut', () => {
    expect(head({ label: '"Players Any"' })).toBe('Players: Any');
    expect(head({ label: '"Players ›"' })).toBe('Players');
  });
});

describe('where on the screen', () => {
  const at100 = (cy: number) =>
    namerOf({ width: 100, height: 100, items: [item('a', { box: at(0, cy - 5, 10, 10) })] }).place(
      'a',
      'build',
    );
  it('is the top third, the middle third, then the bottom', () => {
    expect(at100(5)).toBe('Top of the screen');
    expect(at100(33)).toBe('Top of the screen');
    expect(at100(34)).toBe('Middle of the screen');
    expect(at100(66)).toBe('Middle of the screen');
    expect(at100(67)).toBe('Bottom of the screen');
    expect(at100(95)).toBe('Bottom of the screen');
  });
  it('measures from the middle of the piece, down the page', () => {
    const f = (y: number, h: number) =>
      namerOf({ width: 100, height: 100, items: [item('a', { box: at(0, y, 10, h) })] }).place(
        'a',
        'build',
      );
    expect(f(29, 8)).toBe('Top of the screen');
    expect(f(30, 6)).toBe('Top of the screen');
    expect(f(31, 6)).toBe('Middle of the screen');
    expect(f(0, 80)).toBe('Middle of the screen');
    expect(f(60, 20)).toBe('Bottom of the screen');
  });
  it('treats a screen with no height as the bottom', () => {
    const z = namerOf({ width: 100, height: 0, items: [item('a', { box: at(0, 5, 10, 10) })] });
    expect(z.place('a', 'build')).toBe('Bottom of the screen');
  });
  it('is the whole screen for an id it does not hold', () => {
    const n = namerOf(screen([]));
    expect(n.place('nope', 'build')).toBe('The screen');
    expect(n.title('nope', 'build')).toBe('The screen');
    expect(n.piece('nope', 'build')).toBe('nope');
  });
});

describe('beside a mark', () => {
  const icon = item('I', { kind: 'icon', label: 'an icon', box: at(100, 110, 12, 12) });
  const p = (...texts: Item[]) => namerOf(screen([icon, ...texts])).piece('I', 'build');
  const word = (id: string, box: Box) => item(id, { label: `"${id}"`, box });
  it('is the nearest words on its line, by middle to middle', () => {
    expect(p(word('Near', at(80, 110, 20, 12)), word('Far', at(200, 110, 30, 12)))).toBe(
      'icon in Near',
    );
    expect(p(word('Far', at(200, 110, 30, 12)), word('Near', at(80, 110, 20, 12)))).toBe(
      'icon in Near',
    );
    // equal distances: the first stays
    expect(p(word('Left', at(60, 110, 20, 12)), word('Right', at(132, 110, 20, 12)))).toBe(
      'icon in Left',
    );
  });
  it('measures from the middle of each, not its edge', () => {
    // centre 106: a wide word at 10..110 has centre 60 (46 away); a narrow one at 140..150 centre 145 (39)
    expect(p(word('Wide', at(10, 110, 100, 12)), word('Narrow', at(140, 110, 10, 12)))).toBe(
      'icon in Narrow',
    );
    expect(p(word('Narrow', at(140, 110, 10, 12)), word('Wide', at(10, 110, 100, 12)))).toBe(
      'icon in Narrow',
    );
    // a wide word centred nearer than a narrow one that starts closer
    expect(p(word('Wide', at(50, 110, 120, 12)), word('Narrow', at(113, 110, 4, 12)))).toBe(
      'icon in Wide',
    );
  });
  it('takes a word on the same line only: half the shorter height overlapping', () => {
    expect(p(word('Half', at(80, 116, 20, 12)))).toBe('icon in Half');
    expect(p(word('Less', at(80, 117, 20, 12)))).toBe('icon');
    expect(p(word('Tall', at(80, 100, 20, 40)))).toBe('icon in Tall');
    expect(p(word('Under', at(80, 125, 20, 12)))).toBe('icon');
    expect(p(word('Above', at(80, 100, 20, 12)))).toBe('icon');
    expect(p(word('Above', at(80, 99, 20, 12)))).toBe('icon');
    expect(p(word('Slight', at(80, 101, 20, 11)))).toBe('icon');
  });
  it('skips words in a block over forty times its area', () => {
    // the icon is 12x12 = 144; 40x is 5760
    expect(p(word('Big', at(30, 100, 60, 96)))).toBe('icon in Big');
    expect(p(word('Huge', at(30, 100, 60, 97)))).toBe('icon');
  });
  it('is not words with no letters, not a box, not unquoted', () => {
    expect(p(word('▲', at(80, 110, 20, 12)))).toBe('icon');
    expect(p(item('B', { kind: 'box', label: '"Boxed"', box: at(80, 110, 20, 12) }))).toBe('icon');
    expect(p(item('U', { label: 'Unquoted', box: at(80, 110, 20, 12) }))).toBe('icon');
  });
});

describe('icons', () => {
  const p = (label: string, extra: Item[] = []) =>
    namerOf(
      screen([item('I', { kind: 'icon', label, box: at(100, 110, 12, 12) }), ...extra]),
    ).piece('I', 'build');
  it('read the words the lint gave them', () => {
    expect(p('the icon in "Sort"')).toBe('icon in Sort');
    expect(p('the icon in "Sort A→Z"')).toBe('icon in Sort A→Z');
  });
  it('do not read a label that merely contains or ends like that', () => {
    expect(p('not the icon in "A b"')).toBe('icon');
    expect(p('the icon in "A b" extra')).toBe('icon');
  });
  it('are just an icon with nothing to say where', () => {
    expect(p('an icon')).toBe('icon');
  });
});

describe('titles of chips', () => {
  const rowOf = (
    names: string[],
    over: (i: number) => Partial<Item> = () => ({}),
    extra: Item[] = [],
    heading: Partial<Item> = {},
  ) =>
    screen([
      item('h', {
        label: '"Good for"',
        box: at(10, 200, 300, 14),
        font: font(12, 600),
        ...heading,
      }),
      ...names.map((t, i) =>
        item(`ch${i}`, {
          kind: 'control',
          label: `"${t}"`,
          box: at(10 + i * 100, 230, 90, 40),
          ...over(i),
        }),
      ),
      ...extra,
    ]);
  it('names a chip with its row heading when three or more alike share the row', () => {
    const three = namerOf(rowOf(['Party', 'Family', 'Team']));
    expect(three.title('ch1', 'build')).toBe('Good for: Family');
    const two = namerOf(rowOf(['Party', 'Family']));
    expect(two.title('ch1', 'build')).toBe('Family');
  });
  it('counts a group, not the screen, when the chip names one', () => {
    const grouped = rowOf(['Party', 'Family'], () => ({ group: 'g' }), [
      item('o1', { kind: 'control', label: '"Other1"', box: at(10, 300, 90, 40) }),
      item('o2', { kind: 'control', label: '"Other2"', box: at(110, 300, 90, 40) }),
      item('o3', { kind: 'control', label: '"Other3"', box: at(210, 300, 90, 40) }),
    ]);
    expect(namerOf(grouped).title('ch0', 'build')).toBe('Party');
    const three = rowOf(['Party', 'Family', 'Team'], () => ({ group: 'g' }));
    expect(namerOf(three).title('ch0', 'build')).toBe('Good for: Party');
    const mixed = rowOf(['Party', 'Family', 'Team'], (i) => ({ group: i < 2 ? 'g' : 'other' }));
    expect(namerOf(mixed).title('ch0', 'build')).toBe('Party');
  });
  it('counts alike chips by kind and by size to within 3px', () => {
    const sized = (ws: number[], hs: number[] = [40, 40, 40]) =>
      namerOf(
        screen([
          item('h', { label: '"Good for"', box: at(10, 200, 80, 14), font: font(12, 600) }),
          ...ws.map((w, i) =>
            item(`ch${i}`, {
              kind: 'control',
              label: `"C${i}"`,
              box: at(10 + i * 100, 230, w, hs[i]),
            }),
          ),
        ]),
      ).title('ch0', 'build');
    expect(sized([90, 93, 87])).toBe('Good for: C0');
    expect(sized([90, 94, 87])).toBe('C0');
    expect(sized([90, 90, 86])).toBe('C0');
    expect(sized([90, 90, 90], [40, 43, 37])).toBe('Good for: C0');
    expect(sized([90, 90, 90], [40, 44, 40])).toBe('C0');
    expect(sized([90, 90, 90], [40, 40, 36])).toBe('C0');
    const kinds = namerOf(
      rowOf(['Party', 'Family', 'Team'], (i) => ({ kind: i === 2 ? 'box' : 'control' })),
    );
    expect(kinds.title('ch0', 'build')).toBe('Party');
  });
  it('counts chips that are alike in both width and height, not one or the other', () => {
    const s = namerOf(
      screen([
        item('h', { label: '"Good for"', box: at(10, 200, 80, 14), font: font(12, 600) }),
        item('a', { kind: 'control', label: '"A1"', box: at(10, 230, 90, 40) }),
        item('b', { kind: 'control', label: '"B1"', box: at(110, 230, 90, 10) }),
        item('c', { kind: 'control', label: '"C1"', box: at(210, 230, 20, 40) }),
        item('d', { kind: 'control', label: '"D1"', box: at(310, 230, 20, 10) }),
      ]),
    );
    expect(s.title('a', 'build')).toBe('A1');
  });
  it('looks for the heading from the words of a chip when the chip itself is read as like it', () => {
    const s = rowOf(
      ['Party', 'Family', 'Team'],
      () => ({ font: font(12, 600) }),
      ['Party', 'Family', 'Team'].map((t, i) =>
        item(`w${i}`, {
          label: `"${t}"`,
          box: at(20 + i * 100, 240, 40, 14),
          container: `ch${i}`,
          font: font(14, 400),
        }),
      ),
    );
    expect(namerOf(s).title('ch0', 'build')).toBe('Good for: Party');
  });
  it('does not repeat a heading that is the chip name', () => {
    const s = rowOf(['Party', 'Family', 'Team'], () => ({}), [], { label: '"Party"' });
    expect(namerOf(s).title('ch0', 'build')).toBe('Party');
  });
  it('titles a piece of a chip by its chip, and a quoted control or box by itself', () => {
    const s = rowOf(['Party', 'Family', 'Team'], () => ({}), [
      item('pt', { label: '"Party time"', box: at(20, 240, 40, 14), container: 'ch0' }),
    ]);
    expect(namerOf(s).title('pt', 'build')).toBe('Good for: Party');
    const boxy = screen([
      item('b', { kind: 'box', label: '"Panel"', box: at(10, 100, 100, 40) }),
      item('u', { kind: 'box', label: 'a box', box: at(10, 300, 100, 40) }),
      item('t', { kind: 'text', label: '"Words"', box: at(10, 400, 100, 20) }),
    ]);
    const n = namerOf(boxy);
    expect(n.title('b', 'build')).toBe('Panel');
    expect(n.title('u', 'build')).toBe('Middle of the screen');
    expect(n.title('t', 'build')).toBe('Bottom of the screen');
  });
  it('titles with the component path, then the heading, then where', () => {
    const s = screen([
      item('h', { label: '"Head"', box: at(10, 60, 60, 14), font: font(13, 600) }),
      item('a', {
        kind: 'icon',
        label: 'an icon',
        box: at(10, 100, 20, 20),
        component: ['Bar', 'Sort'],
      }),
      item('b', { kind: 'icon', label: 'an icon', box: at(10, 100, 20, 20) }),
      item('c', { kind: 'icon', label: 'an icon', box: at(10, 400, 20, 20) }),
    ]);
    const n = namerOf(s);
    expect(n.title('a', 'build')).toBe('Bar › Sort');
    expect(n.title('b', 'build')).toBe('Head');
    expect(n.title('c', 'build')).toBe('Bottom of the screen');
    expect(n.place('a', 'build')).toBe('Bar › Sort');
    expect(n.place('b', 'build')).toBe('Head');
  });
});

describe('what is outside the review', () => {
  const base = (over: Partial<Item>, sc: Partial<Screen>) =>
    namerOf(screen([item('a', { box: at(10, 10, 20, 20), ...over })], sc));
  it('is nothing for an id the screen does not hold, or a side with no screen', () => {
    const n = namerOf(screen([item('a')]));
    expect(n.outside('nope', 'build')).toBe(false);
    expect(n.outside('a', 'mock')).toBe(false);
    expect(n.outside('nope', 'mock')).toBe(false);
  });
  it('is what no feature region touches', () => {
    const features = [{ name: 'f', box: at(200, 200, 50, 50) }];
    expect(base({}, { features }).outside('a', 'build')).toBe(true);
    const inside = [{ name: 'f', box: at(0, 0, 50, 50) }];
    expect(base({}, { features: inside }).outside('a', 'build')).toBe(false);
  });
  it('is, on a marked screen, what is not inside a top component', () => {
    expect(base({ inTop: false }, { marked: true, tops: 1 }).outside('a', 'build')).toBe(true);
    expect(base({ inTop: true }, { marked: true, tops: 1 }).outside('a', 'build')).toBe(false);
    expect(base({}, { marked: true, tops: 1 }).outside('a', 'build')).toBe(true);
  });
  it('is, with tops but not marked, what has no component', () => {
    expect(base({}, { tops: 1 }).outside('a', 'build')).toBe(true);
    expect(base({ component: ['A'] }, { tops: 1 }).outside('a', 'build')).toBe(false);
    expect(base({ inTop: true }, { tops: 1 }).outside('a', 'build')).toBe(true);
  });
  it('is nothing when the page marks nothing', () => {
    expect(base({}, {}).outside('a', 'build')).toBe(false);
    expect(base({}, { marked: false }).outside('a', 'build')).toBe(false);
  });
  it('says the page marks components when either screen has tops', () => {
    expect(namerOf(screen([]), screen([], { tops: 2 })).marked).toBe(true);
    expect(namerOf(screen([], { tops: 2 })).marked).toBe(true);
    expect(namerOf(screen([]), screen([])).marked).toBe(false);
    expect(namerOf(screen([], { tops: 0 })).marked).toBe(false);
  });
});

describe('the two sides', () => {
  it('names a mock piece from the mock and a build piece from the build', () => {
    const mock = screen([
      item('c', { kind: 'control', label: '"Mock one"', box: at(0, 0, 100, 40) }),
      item('t', { label: '"Mock one"', box: at(5, 5, 50, 14), container: 'c' }),
    ]);
    const build = screen([
      item('c', { kind: 'control', label: '"Build one"', box: at(0, 0, 100, 40) }),
      item('t', { label: '"Build one"', box: at(5, 5, 50, 14), container: 'c' }),
    ]);
    const n = namerOf(build, mock);
    expect(n.piece('c', 'mock')).toBe('Mock one');
    expect(n.piece('c', 'build')).toBe('Build one');
    expect(n.piece('t', 'mock')).toBe('Mock one');
    expect(n.piece('t', 'build')).toBe('Build one');
    const bar = screen([
      item('bar', { kind: 'box', label: '"bar"', box: at(0, 0, 400, 60) }),
      item('a', { kind: 'control', label: '"M1"', box: at(5, 10, 60, 34), container: 'bar' }),
      item('b', { kind: 'control', label: '"M2"', box: at(100, 10, 60, 34), container: 'bar' }),
    ]);
    const nb = namerOf(screen([item('bar')]), bar);
    expect(nb.piece('bar', 'mock')).toBe('M1, M2');
  });
  it('names a bare value on the mock side by its mock label', () => {
    const mock = screen([
      item('c', { kind: 'control', label: '"Players4"', box: at(10, 10, 200, 40) }),
      item('l', { label: '"Players"', box: at(20, 20, 50, 16), container: 'c' }),
      item('v', { label: '"4"', box: at(120, 20, 40, 16), container: 'c' }),
    ]);
    const n = namerOf(screen([item('v')]), mock);
    expect(n.piece('v', 'mock')).toBe('Players: 4');
  });
});

describe('what the lint’s own readings leave out', () => {
  it('drops a repeated word and a word of only drawn marks, before counting', () => {
    const control = (label: string, texts: string[]) =>
      namerOf(
        screen([
          item('c', { kind: 'control', label: `"${label}"`, box: at(10, 10, 600, 40) }),
          ...texts.map((t, i) =>
            item(`t${i}`, { label: `"${t}"`, box: at(20 + i * 60, 20, 50, 16), container: 'c' }),
          ),
        ]),
      ).piece('c', 'build');
    expect(control('ab', ['a', 'a', 'b'])).toBe('a b');
    expect(control('abcd', ['a', '✕', 'b', 'c', 'd'])).toBe('a b c d');
    expect(control('AB4', ['A', 'B', '4'])).toBe('A B 4');
  });
  it('gives a value its label from a holder that is a control or box, skipping any other', () => {
    const s = screen([
      item('c', { kind: 'control', label: '"XPlayers4"', box: at(10, 10, 300, 40) }),
      item('x', { label: '"X"', box: at(15, 20, 10, 16), container: 'c' }),
      item('w', { kind: 'image', label: 'a picture', box: at(40, 15, 200, 30), container: 'c' }),
      item('l', { label: '"Players"', box: at(50, 20, 50, 16), container: 'w' }),
      item('v', { label: '"4"', box: at(150, 20, 40, 16), container: 'w' }),
    ]);
    expect(namerOf(s).piece('v', 'build')).toBe('number in X Players 4');
    const mid = screen([
      item('c', { kind: 'control', label: '"A4B"', box: at(10, 10, 300, 40) }),
      item('a', { label: '"A"', box: at(15, 20, 20, 16), container: 'c' }),
      item('v', { label: '"4"', box: at(80, 20, 20, 16), container: 'c' }),
      item('b', { label: '"B"', box: at(150, 20, 20, 16), container: 'c' }),
    ]);
    expect(namerOf(mid).piece('v', 'build')).toBe('number in A 4 B');
  });
  it('names an explicitly named holder with quoted words by those words, not its key', () => {
    const s = screen([
      item('ctl', {
        kind: 'control',
        label: '"Save"',
        explicit: true,
        key: 'my-key',
        box: at(10, 10, 100, 40),
      }),
      item('ico', { kind: 'icon', label: 'an icon', box: at(20, 20, 12, 12), container: 'ctl' }),
    ]);
    expect(namerOf(s).place('ico', 'build')).toBe('Save');
  });
  it('is not headed by itself, even when it is under 3px tall', () => {
    const s = screen([item('T', { label: '"SELF WORDS"', box: at(10, 300, 100, 2) })]);
    expect(namerOf(s).place('T', 'build')).toBe('Middle of the screen');
  });
  it('says nothing is outside the review for an id it lacks, on a page that marks components', () => {
    const n = namerOf(screen([item('a')], { tops: 1 }));
    expect(n.outside('nope', 'build')).toBe(false);
  });
  it('calls an unquoted box a box, and says where it is', () => {
    const p = (extra: Item[] = []) =>
      namerOf(
        screen([item('B', { kind: 'box', label: 'a box', box: at(10, 100, 100, 20) }), ...extra]),
      ).piece('B', 'build');
    expect(p()).toBe('box');
    expect(p([item('Near', { label: '"Near"', box: at(120, 100, 30, 20) })])).toBe('box in Near');
  });
  it('calls a digit with a mark after it a mark, not a number', () => {
    const p = (l: string) =>
      namerOf(screen([item('a', { label: `"${l}"`, box: at(10, 100, 12, 12) })])).piece(
        'a',
        'build',
      );
    expect(p('3.')).toBe('mark');
    expect(p('3')).toBe('number');
  });
});
