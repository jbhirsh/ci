import { describe, expect, it } from 'vitest';
import { namerOf, shorten } from './names.ts';
import { failedText, unitsOf } from './page.ts';
import type { Row } from './report.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, over: Partial<Item>): Item =>
  ({ id, kind: 'text', label: `"${id}"`, box: { x: 0, y: 0, w: 40, h: 16 }, ...over }) as Item;
const screen = (items: Item[]): Screen => ({ width: 400, height: 600, items });

/** A heading over two chips, and a sort button that holds its words and an arrow. */
const build = screen([
  item('Kind', {
    label: '"Kind of game"',
    box: { x: 10, y: 20, w: 80, h: 14 },
    font: { size: 12, weight: 600, family: 'x' },
  }),
  item('chip', {
    kind: 'control',
    label: '"Card Game"',
    box: { x: 10, y: 50, w: 90, h: 40 },
  }),
  item('Card', {
    label: '"Card Game"',
    box: { x: 20, y: 60, w: 60, h: 16 },
    container: 'chip',
    font: { size: 13, weight: 400, family: 'x' },
  }),
  item('sort', {
    kind: 'control',
    label: '"SortA→Z"',
    box: { x: 10, y: 300, w: 120, h: 34 },
  }),
  item('s1', { label: '"Sort"', box: { x: 20, y: 310, w: 30, h: 16 }, container: 'sort' }),
  item('s2', { label: '"A→Z"', box: { x: 60, y: 310, w: 30, h: 16 }, container: 'sort' }),
  item('ico', {
    kind: 'icon',
    label: 'an icon',
    box: { x: 100, y: 310, w: 12, h: 12 },
    container: 'sort',
  }),
  item('pl', { kind: 'control', label: '"Players▲"', box: { x: 10, y: 400, w: 120, h: 34 } }),
  item('p1', { label: '"Players"', box: { x: 20, y: 410, w: 50, h: 16 }, container: 'pl' }),
  item('tri', { label: '"▲"', box: { x: 100, y: 412, w: 8, h: 8 }, container: 'pl' }),
]);

describe('names, as a person says them', () => {
  const n = namerOf(build);
  it('names the place of a chip by the heading above it', () => {
    expect(n.place('chip', 'build')).toBe('Kind of game');
  });
  it('names the pieces of a button by it, with its words as it says them', () => {
    expect(n.place('s1', 'build')).toBe('Sort A→Z');
    expect(n.piece('s1', 'build')).toBe('Sort');
  });
  it('names an icon, and a bare mark, by what they sit in, never by a count or a bare glyph', () => {
    expect(n.piece('ico', 'build')).toBe('icon in Sort A→Z');
    expect(n.piece('tri', 'build')).toBe('sort arrow in Players');
  });
  it('says where on the screen when nothing names the place', () => {
    expect(n.place('Kind', 'build')).toBe('Top of the screen');
  });
});

describe('a group on the page', () => {
  const row = (r: Partial<Row>): Row =>
    ({
      n: 1,
      mark: 'fix',
      kind: 'missing',
      title: 't',
      detail: '',
      rule: 'matches-mock',
      item: 'chip',
      ...r,
    }) as Row;
  it('is called by its place, with the pieces under it, and never a comma list', () => {
    const rows = [
      row({ n: 1, name: '"Card Game"', mockAt: { x: 0, y: 0, w: 1, h: 1 } }),
      row({ n: 2, name: '"Card"', item: 'Card', mockAt: { x: 0, y: 0, w: 1, h: 1 } }),
    ];
    const [a] = unitsOf('s', rows, undefined, undefined, namerOf(build, build));
    expect(a.title).toBe('Kind of game');
    expect(a.items.map((i) => i.name)).toEqual(['Card Game (1 of 2)', 'Card Game (2 of 2)']);
  });
  it('writes a slip once: the piece and place, then how far, with no repeat', () => {
    const slip = row({
      kind: 'slip',
      item: 'ico',
      title: 'an icon is partly hidden by the box it sits in',
      measured: '2px',
      rule: 'hidden-part',
    });
    const [u] = unitsOf('s', [slip], undefined, undefined, namerOf(build));
    expect(u.slip).toBe(true);
    const fails = u.items.flatMap((i) =>
      i.parts.map((part) => ({ part, piece: i.name, where: u.title })),
    );
    expect(failedText(fails)).toBe(
      'the icon in Sort A→Z is partly hidden by the box it sits in (2px)',
    );
  });
});

describe('a piece of main the mock lacks', () => {
  const gone = (n: number, name: string): Row =>
    ({
      n,
      mark: 'fix',
      kind: 'slip',
      title: `${name} is in main but missing from the mock`,
      detail: '',
      rule: 'mock-edit',
      item: `i${n}`,
      name,
    }) as Row;
  it('is named by its own words, never by an id no picture holds', () => {
    const rows = [gone(1, '"Classic"'), gone(2, '"Strategy"')];
    const units = unitsOf('s', rows, undefined, undefined, namerOf(build));
    const names = units.flatMap((u) => u.items.map((i) => i.name));
    expect(names.join(' ')).not.toMatch(/\bi\d\b/);
    expect(units.map((u) => u.title).join(' ')).toContain('Classic');
  });
});

describe('pieces that say the same words', () => {
  const r = (n: number, kind: 'control' | 'text', x: number): Row =>
    ({
      n,
      mark: 'fix',
      kind: 'differs',
      title: 't',
      detail: '',
      name: 'Up to 15 min',
      item: `i${n}`,
      look: { kind, bold: false },
      group: 1,
      buildAt: { x, y: 0, w: 50, h: 20 },
      parts: [{ dir: 'wider', label: 'Wider', amount: '1 → 2px' }],
    }) as Row;
  it('are told apart by what they are when they differ in kind', () => {
    const [u] = unitsOf('s', [r(1, 'control', 0), r(2, 'text', 60)]);
    expect(u.items.map((i) => i.name)).toEqual(['Up to 15 min (button)', 'Up to 15 min (text)']);
  });
  it('are told apart by where they stand when they are the same kind', () => {
    const [u] = unitsOf('s', [r(1, 'text', 0), r(2, 'text', 60)]);
    expect(u.items.map((i) => i.name).join()).not.toMatch(/button|\(text\)/);
  });
});

describe('readable names', () => {
  const s = screen([
    item('tm', { kind: 'control', label: '"TimeAny"', box: { x: 10, y: 10, w: 150, h: 40 } }),
    item('t1', { label: '"Time"', box: { x: 20, y: 14, w: 40, h: 14 }, container: 'tm' }),
    item('t2', { label: '"Any"', box: { x: 20, y: 30, w: 30, h: 14 }, container: 'tm' }),
    item('bar', {
      kind: 'control',
      label: '"Filters✕"',
      box: { x: 10, y: 100, w: 150, h: 40 },
    }),
    item('b1', { label: '"Filters"', box: { x: 20, y: 110, w: 50, h: 14 }, container: 'bar' }),
    item('b2', { label: '"✕"', box: { x: 120, y: 110, w: 10, h: 14 }, container: 'bar' }),
    item('long', {
      label: '"30 games, 10 min to 8 hrs. What fits tonight?"',
      box: { x: 10, y: 200, w: 300, h: 20 },
    }),
  ]);
  const n = namerOf(s);
  it('puts a space between the words of a control, and a bare value under its label', () => {
    expect(n.piece('tm', 'build')).toBe('Time: Any');
    expect(n.piece('t2', 'build')).toBe('Time: Any');
    expect(n.place('t2', 'build')).toBe('Time: Any');
  });
  it('drops a chevron or a close mark from a name', () => {
    expect(n.piece('bar', 'build')).toBe('Filters');
    expect(n.piece('b2', 'build')).toBe('close mark in Filters');
  });
  it('shortens a long sentence at a clause or a word, never with an ellipsis', () => {
    expect(n.piece('long', 'build')).toBe('30 games, 10 min to 8 hrs');
    expect(shorten('Real-time race to build your own personal crossword no board needed')).toBe(
      'Real-time race to build your own',
    );
    expect(shorten('A short one')).toBe('A short one');
  });
});

describe('names of bars, values and chips', () => {
  const s = screen([
    item('bar', {
      kind: 'box',
      label: '"Sort A→ZTimeAnyPlayers"',
      box: { x: 0, y: 0, w: 400, h: 60 },
    }),
    item('c1', {
      kind: 'control',
      label: '"Sort A→Z"',
      box: { x: 10, y: 10, w: 90, h: 34 },
      container: 'bar',
    }),
    item('c1t', { label: '"Sort"', box: { x: 20, y: 18, w: 30, h: 16 }, container: 'c1' }),
    item('c2', {
      kind: 'control',
      label: '"TimeAny"',
      box: { x: 110, y: 10, w: 90, h: 34 },
      container: 'bar',
    }),
    item('c2t', { label: '"Time"', box: { x: 120, y: 18, w: 30, h: 16 }, container: 'c2' }),
    item('c3', {
      kind: 'control',
      label: '"Players"',
      box: { x: 210, y: 10, w: 90, h: 34 },
      container: 'bar',
    }),
    item('c3t', { label: '"Players"', box: { x: 220, y: 18, w: 40, h: 16 }, container: 'c3' }),
    // a row with its value drawn a little higher than its label: the label still reads first
    item('row', { kind: 'box', label: '"Players4"', box: { x: 10, y: 100, w: 380, h: 46 } }),
    item('rl', { label: '"Players"', box: { x: 20, y: 114, w: 60, h: 20 }, container: 'row' }),
    item('rv', { label: '"4"', box: { x: 300, y: 110, w: 40, h: 26 }, container: 'row' }),
    // a row of chips under a heading
    item('h', {
      label: '"Good for"',
      box: { x: 10, y: 200, w: 80, h: 14 },
      font: { size: 12, weight: 600, family: 'x' },
    }),
    ...['Party', 'Family', 'Team'].map((t, i) =>
      item(`ch${i}`, {
        kind: 'control',
        label: `"${t}"`,
        box: { x: 10 + i * 100, y: 230, w: 90, h: 40 },
      }),
    ),
  ]);
  const n = namerOf(s);
  it('names a bar of several controls by them, never by their texts run together', () => {
    expect(n.place('c1', 'build')).toBe('Sort, Time, Players');
  });
  it('reads a value after its label even when its box sits higher', () => {
    expect(n.piece('rv', 'build')).toBe('Players: 4');
  });
  it('titles a chip with the heading of its row, and groups it by the heading alone', () => {
    expect(n.title('ch0', 'build')).toBe('Good for: Party');
    expect(n.place('ch0', 'build')).toBe('Good for');
  });
  it('words a bare number with no label as a number, not as its digits in quotes', () => {
    const lone = namerOf(screen([item('x', { label: '"3"' })]));
    expect(lone.piece('x', 'build')).toBe('number');
  });
});

describe('slips and titles in words', () => {
  const mk = (r: Partial<Row>): Row =>
    ({
      n: 1,
      mark: 'fix',
      kind: 'slip',
      title: 't',
      detail: '',
      rule: 'padded',
      item: 'pl',
      ...r,
    }) as Row;
  it("says the piece for the lint's quoted label, with no drawn marks", () => {
    const [u] = unitsOf(
      's',
      [
        mk({
          title: 'In the mock: "Players▲" runs off the edge of the screen',
          item: 'pl',
          measured: '1px',
        }),
      ],
      undefined,
      undefined,
      namerOf(build, build),
    );
    expect(u.items[0].parts[0].label).toBe('In the mock: Players runs off the edge of the screen');
  });
  it('names a bare mark by where it is', () => {
    const [u] = unitsOf(
      's',
      [
        mk({
          title: '"▲" is hard to read against what is behind it',
          item: 'tri',
          measured: '1.6 to 1',
        }),
      ],
      undefined,
      undefined,
      namerOf(build),
    );
    expect(u.items[0].parts[0].label).toBe(
      'sort arrow in Players is hard to read against what is behind it',
    );
  });
});

describe('components the page marks', () => {
  const s: Screen = {
    ...screen([
      item('a', {
        label: '"Sort"',
        kind: 'control',
        box: { x: 10, y: 50, w: 90, h: 40 },
        component: ['Filter bar', 'Sort'],
      }),
      item('b', { label: '"Theme"', kind: 'control', box: { x: 10, y: 150, w: 90, h: 40 } }),
    ]),
    tops: 1,
  };
  const n = namerOf(s, s);
  it('names the place by its path from the top component down', () => {
    expect(n.place('a', 'build')).toBe('Filter bar › Sort');
  });
  it('leaves what no component holds outside the review (bad: a hero control)', () => {
    expect(n.outside('a', 'build')).toBe(false);
    expect(n.outside('b', 'build')).toBe(true);
  });
  it('keeps everything when no component is marked', () => {
    const plain = namerOf(screen([item('c', {})]), screen([item('c', {})]));
    expect([plain.marked, plain.outside('c', 'build')]).toEqual([false, false]);
  });
});
