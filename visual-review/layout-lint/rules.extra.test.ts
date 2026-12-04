import { describe, expect, it } from 'vitest';
import {
  alike,
  betweenNeighbours,
  bigControl,
  buttonsBeside,
  pairOf,
  placedAlike,
  iconSize,
  labelField,
  matchesMock,
  padded,
  pairBoxes,
} from './rules.ts';
import type { Item, Screen } from './types.ts';

const it1 = (id: string, x: number, w: number, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'icon',
  box: { x, y: 10, w, h: 20 },
  ...over,
});
const screen = (items: Item[]): Screen => ({ width: 402, height: 300, items });

describe('betweenNeighbours', () => {
  it('flags an icon nearer one neighbour, and passes a centred one', () => {
    const l = it1('Left', 0, 40, { kind: 'text' });
    const r = it1('Right', 100, 40, { kind: 'text' });
    expect(betweenNeighbours(screen([l, it1('Dot', 60, 20), r]))).toHaveLength(0);
    const f = betweenNeighbours(screen([l, it1('Dot', 46, 20), r]));
    expect(f).toHaveLength(1);
    expect(f[0].rule).toBe('between-neighbours');
    expect(f[0].title).toContain('nearer the left one');
  });

  it('leaves an icon beside its own label alone: the next tile is not its neighbour', () => {
    const prev = it1('Prev', 0, 40, { kind: 'text', container: 'tile1' });
    const own = it1('Wider', 60, 40, { kind: 'text', container: 'tile2' });
    const dot = it1('Dot', 46, 10, { container: 'tile2' });
    expect(betweenNeighbours(screen([prev, dot, own]))).toEqual([]);
  });

  it('needs a neighbour on each side within reach', () => {
    expect(betweenNeighbours(screen([it1('Dot', 60, 20, { kind: 'text' })]))).toEqual([]);
    expect(
      betweenNeighbours(screen([it1('Dot', 60, 20), it1('Far', 300, 20, { kind: 'text' })])),
    ).toEqual([]);
  });
});

describe('iconSize', () => {
  const text = it1('Label', 30, 60, { kind: 'text', font: { size: 14, weight: 400, family: 'x' } });
  it('passes an icon about the text height and flags a block or a speck', () => {
    expect(iconSize(screen([it1('Icon', 8, 20), text]))).toEqual([]);
    const big = it1('Icon', 0, 28, { box: { x: 0, y: 10, w: 28, h: 60 } });
    expect(
      iconSize(screen([big, { ...text, box: { x: 30, y: 10, w: 60, h: 60 } }]))[0].title,
    ).toContain('bigger');
    const tiny = it1('Icon', 14, 8, { box: { x: 14, y: 10, w: 8, h: 8 } });
    expect(iconSize(screen([tiny, text]))[0].title).toContain('smaller');
  });
});

describe('bigControl', () => {
  const c = (w: number, h: number, ok?: Item['ok']): Item => ({
    id: 'Add',
    label: 'Add',
    kind: 'control',
    iconOnly: true,
    box: { x: 0, y: 0, w, h },
    ok,
  });
  it('flags a small control drawn over 40px, but not a wide row or a modest one', () => {
    expect(bigControl(screen([c(48, 48)]))).toHaveLength(1);
    expect(bigControl(screen([c(32, 32)]))).toEqual([]);
    expect(bigControl(screen([c(300, 56)]))).toEqual([]);
  });
  it('lists a marked one as deliberate', () => {
    const f = bigControl(
      screen([c(48, 48, [{ rule: 'big-control', reason: 'the primary action' }])]),
    );
    expect(f[0].severity).toBe('deliberate');
  });
});

describe('alike', () => {
  const state = (w: number, size = 14): Screen =>
    screen([
      {
        id: 'pill',
        label: 'Pill',
        kind: 'control',
        key: 'pill',
        box: { x: 0, y: 0, w, h: 30 },
        font: { size, weight: 400, family: 'x' },
      },
    ]);
  it('leaves icons alone: their key is a place in the tag, not an identity', () => {
    const icon = (w: number): Screen =>
      screen([{ ...it1('i', 0, w), key: 'svg:the icon#1', box: { x: 0, y: 0, w, h: 20 } }]);
    expect(
      alike(
        new Map([
          ['a', icon(10)],
          ['b', icon(14)],
          ['c', icon(16)],
        ]),
      ).size,
    ).toBe(0);
  });
  it('judges text by the width of its own words, not the block round them', () => {
    const note = (w: number, words: number): Screen => {
      const s = state(w);
      return { ...s, items: s.items.map((i) => ({ ...i, kind: 'text', wordsW: words })) };
    };
    const same = new Map([
      ['a', note(100, 90)],
      ['b', note(100, 90)],
      ['c', note(114, 90)],
    ]);
    expect(alike(same).size).toBe(0);
    const differ = new Map([
      ['a', note(100, 90)],
      ['b', note(100, 90)],
      ['c', note(100, 104)],
    ]);
    expect(alike(differ).size).toBe(1);
  });
  it('does not judge the width of a piece that fills its row (a badge beside it takes the rest)', () => {
    const fill = (w: number): Screen => {
      const s = state(w);
      return { ...s, items: s.items.map((i) => ({ ...i, fills: true })) };
    };
    const map = new Map([
      ['a', fill(331)],
      ['b', fill(331)],
      ['c', fill(308)],
    ]);
    expect(alike(map).size).toBe(0);
    const plain = new Map([
      ['a', state(331)],
      ['b', state(331)],
      ['c', state(308)],
    ]);
    expect(alike(plain).get('c')).toHaveLength(1);
  });
  it('tells the odd one out how it differs, and needs three screens', () => {
    const map = new Map([
      ['a', state(100)],
      ['b', state(100)],
      ['c', state(140, 16)],
    ]);
    const out = alike(map);
    expect([...out.keys()]).toEqual(['c']);
    expect(out.get('c')).toHaveLength(2);
    expect(out.get('c')?.[0].rule).toBe('alike');
    expect(
      alike(
        new Map([
          ['a', state(100)],
          ['b', state(140)],
        ]),
      ).size,
    ).toBe(0);
  });
});

describe('matchesMock drift, plumbing', () => {
  const at = (id: string, label: string, kind: Item['kind'], x: number, w: number): Item => ({
    id,
    label,
    kind,
    key: id,
    box: { x, y: 0, w, h: 20 },
  });
  it('counts icons as icons whatever they sit in, and leaves out a control named by its parts', () => {
    const mock = screen([
      at('i1', 'the icon', 'icon', 0, 10),
      at('s', 'Sort', 'text', 20, 30),
      at('a', 'A', 'text', 60, 10),
    ]);
    const build = screen([
      at('b1', 'the icon in "Sort"', 'icon', 0, 10),
      at('s', 'Sort', 'text', 20, 30),
      at('a', 'A', 'text', 60, 10),
      at('c', 'Sort A', 'control', 0, 100),
    ]);
    expect(
      matchesMock(mock, build, true).filter(
        (f) => f.title.includes('missing') || f.title.includes('not in'),
      ),
    ).toEqual([]);
  });
});

describe('matchesMock drift, an icon beside bare words', () => {
  const at = (
    id: string,
    label: string,
    kind: Item['kind'],
    x: number,
    w: number,
    y = 0,
  ): Item => ({
    id,
    label,
    kind,
    key: id,
    box: { x, y, w, h: 20 },
  });
  const icons = (f: ReturnType<typeof matchesMock>) =>
    f.filter((x) => x.title.includes('missing') || x.title.includes('not in'));
  it('pairs the build icon inside a button with the mock icon beside the words', () => {
    const mock = screen([at('a', '"A"', 'text', 0, 100), at('i1', 'the icon', 'icon', 110, 10)]);
    const build = screen([
      at('a', '"A"', 'control', 0, 140),
      at('i2', 'the icon in "A"', 'icon', 120, 10),
    ]);
    expect(icons(matchesMock(mock, build, true))).toEqual([]);
  });
  it('reports a missing and an extra icon that are far apart, as two icons', () => {
    const mock = screen([
      at('a', '"A"', 'text', 0, 100),
      at('i1', 'the icon', 'icon', 110, 10, 300),
    ]);
    const build = screen([
      at('a', '"A"', 'control', 0, 140),
      at('i2', 'the icon in "A"', 'icon', 120, 10),
    ]);
    expect(icons(matchesMock(mock, build, true))).toHaveLength(2);
  });
  it('still reports an icon on a line the build has no icon on', () => {
    const mock = screen([
      at('a', '"A"', 'text', 0, 100),
      at('i1', 'the icon', 'icon', 110, 10),
      at('b', '"B"', 'text', 0, 100, 100),
      at('i3', 'the icon', 'icon', 110, 10, 100),
    ]);
    const build = screen([
      at('a', '"A"', 'control', 0, 140),
      at('i2', 'the icon in "A"', 'icon', 120, 10),
      at('b', '"B"', 'control', 0, 140, 100),
    ]);
    expect(icons(matchesMock(mock, build, true))).toHaveLength(1);
  });
});

describe('matchesMock, a button the mock draws as one control with two texts', () => {
  const mk = (
    id: string,
    label: string,
    kind: Item['kind'],
    x: number,
    w: number,
    h = 34,
  ): Item => ({
    id,
    label,
    kind,
    key: `${label}#1`,
    box: { x, y: 0, w, h },
  });
  it('pairs the button with the control, and the text with the text', () => {
    const mock = screen([
      mk('mc', '"PlayersAny"', 'control', 0, 168),
      mk('mt', '"Players"', 'text', 30, 45, 16),
    ]);
    const build = screen([
      mk('bc', '"Players"', 'control', 0, 168),
      mk('bt', '"Players"', 'text', 30, 45, 16),
    ]);
    expect(matchesMock(mock, build, true)).toEqual([]);
  });
  it('leaves a control that does not hold the text to the old pairing', () => {
    const mock = screen([
      mk('mc', '"PlayersAny"', 'control', 300, 168),
      mk('mt', '"Players"', 'text', 30, 45, 16),
    ]);
    const build = screen([
      mk('bc', '"Players"', 'control', 0, 168),
      mk('bt', '"Players"', 'text', 30, 45, 16),
    ]);
    expect(matchesMock(mock, build, true).length).toBeGreaterThan(0);
  });
});

describe('matchesMock drift, case', () => {
  it('takes NAME and Name as one heading', () => {
    const one = (label: string): Screen =>
      screen([{ ...it1('h', 0, 40, { kind: 'text' }), label, key: label }]);
    expect(matchesMock(one('NAME'), one('Name'), true)).toEqual([]);
  });
});

describe('betweenNeighbours, left alone', () => {
  it('names the odd gap in a row of alike chips, and passes an even row', () => {
    const chip = (id: string, x: number): Item => ({
      ...it1(id, x, 30, { kind: 'control' }),
      group: 'chips',
    });
    const even = betweenNeighbours(
      screen([chip('a', 0), chip('b', 36), chip('c', 72), chip('d', 108)]),
    );
    expect(even).toEqual([]);
    const odd = betweenNeighbours(
      screen([chip('a', 0), chip('b', 36), chip('c', 82), chip('d', 118)]),
    );
    expect(odd).toHaveLength(1);
    expect(odd[0].title).toContain('The space before c is');
    expect(odd[0].measured).toContain('gap 16px, the rest 6px');
  });

  it('ignores a field between a label and a button, and an icon beside a control', () => {
    const button = it1('Btn', 0, 40, { kind: 'control' });
    expect(
      betweenNeighbours(screen([button, it1('Dot', 46, 20), it1('T', 100, 40, { kind: 'text' })])),
    ).toEqual([]);
  });
});

describe('matchesMock icons by control', () => {
  it("counts an icon inside the control it sits in, by that control's pair", () => {
    const box = (id: string, x: number, label: string): Item =>
      it1(id, x, 100, { kind: 'control', label, explicit: true, key: label });
    const icon = (id: string, x: number): Item => ({
      ...it1(id, x, 10),
      kind: 'icon',
      label: `the icon in ${id}`,
    });
    // the mock's Time pill holds an icon, the build's holds none; the Sort pill's icon is in both
    const mock = screen([
      box('mt', 0, 'Time'),
      icon('time-icon', 5),
      box('ms', 200, 'Sort'),
      icon('sort-icon', 205),
    ]);
    const build = screen([box('bt', 0, 'Time'), box('bs', 200, 'Sort'), icon('b-sort', 205)]);
    const f = matchesMock(mock, build, true).filter((x) => x.drift);
    expect(f.map((x) => x.title)).toEqual([
      'the icon in time-icon is in the mock but missing from the build',
    ]);
    expect(f[0].item).toBe('time-icon');
  });
});

describe('matchesMock drift', () => {
  const label = (text: string, n = 1): Item[] =>
    Array.from({ length: n }, (_, i) =>
      it1(`${text}${i}`, i * 30, 20, { kind: 'text', label: text, key: `tag${i}:${text}` }),
    );
  it('counts what each says, whatever the tags, and reports fewer and more', () => {
    const icons = (n: number) => label('the icon', n).map((i): Item => ({ ...i, kind: 'icon' }));
    const mock = screen([...label('Save'), ...icons(3)]);
    const build = screen([...label('Cancel'), ...icons(1)]);
    const titles = matchesMock(mock, build, true).map((f) => f.title);
    expect(titles).toContain('Save is in the mock but missing from the build');
    expect(
      titles.filter((t) => t === 'the icon is in the mock but missing from the build'),
    ).toHaveLength(2);
    expect(titles).toContain('Cancel is in the build but not in the mock');
    expect(
      matchesMock(build, mock, true).filter(
        (f) => f.title === 'the icon is in the build but not in the mock',
      ),
    ).toHaveLength(2);
    expect(matchesMock(mock, mock, true)).toEqual([]);
  });
});

describe('betweenNeighbours, by section', () => {
  const chip = (id: string, x: number, y: number, stack: string): Item => ({
    ...it1(id, x, 30, { kind: 'control' }),
    box: { x, y, w: 30, h: 20 },
    group: 'chip',
    stack,
  });
  it('compares chips only inside their own section, so a wider gap between sections is no finding', () => {
    // two sections of two columns: 6px inside each, 30px between them
    const items = [
      chip('a', 0, 0, 's1'),
      chip('b', 36, 0, 's1'),
      chip('c', 0, 30, 's1'),
      chip('d', 36, 30, 's1'),
      chip('e', 96, 0, 's2'),
      chip('f', 132, 0, 's2'),
      chip('g', 96, 30, 's2'),
      chip('h', 132, 30, 's2'),
    ];
    expect(betweenNeighbours(screen(items))).toEqual([]);
  });
  it('names a gap that differs from the rest of its own section', () => {
    const items = [
      chip('a', 0, 0, 's1'),
      chip('b', 36, 0, 's1'),
      chip('c', 0, 30, 's1'),
      chip('d', 44, 30, 's1'),
    ];
    const f = betweenNeighbours(screen(items));
    expect(f).toHaveLength(1);
    expect(f[0].item).toBe('d');
    expect(f[0].title).toContain('in its section');
  });
});

describe('labelField', () => {
  const label = (size = 14): Item => ({
    ...it1('Players', 0, 60, { kind: 'text' }),
    font: { size, weight: 400, family: 'x' },
  });
  const field = (w: number): Item => ({
    ...it1('field', 100, w, { kind: 'box', label: 'Any field', field: true }),
    box: { x: 100, y: 5, w, h: 28 },
  });
  const value = (size: number, w = 40): Item => ({
    ...it1('Any', 110, w, { kind: 'text' }),
    font: { size, weight: 400, family: 'x' },
    box: { x: 110, y: 10, w, h: 18 },
  });
  it('passes a value no bigger than its label in a snug field', () => {
    expect(labelField(screen([label(), field(60), value(12)]))).toEqual([]);
  });
  it('flags a value bigger than its label, and a field much wider than its value', () => {
    expect(labelField(screen([label(12), field(60), value(16)]))[0].title).toContain(
      'bigger than its label',
    );
    const wide = labelField(screen([label(), field(122), value(12, 40)]));
    expect(wide).toHaveLength(1);
    expect(wide[0].title).toContain('wider than');
  });
  it('leaves out a wide table cell: only a small form field is a field', () => {
    const cell = { ...field(300), box: { x: 100, y: 5, w: 300, h: 28 } };
    expect(labelField(screen([label(), cell, value(12)]))).toEqual([]);
  });
  it('leaves out a field with no label beside it or with two things in it', () => {
    expect(labelField(screen([field(122), value(12)]))).toEqual([]);
    expect(
      labelField(screen([label(), field(122), value(12), { ...value(12), id: 'b', label: 'b' }])),
    ).toEqual([]);
  });
});

describe('matchesMock pairing', () => {
  it('pairs a named item by its name even when the mock tags it differently', () => {
    const at = (key: string, y: number) =>
      ({ id: key, key, label: 'Go', kind: 'control', box: { x: 0, y, w: 50, h: 20 } }) as Item;
    const f = matchesMock(
      { width: 100, height: 100, items: [at('span:"Go"#1', 10)] },
      { width: 100, height: 100, items: [at('button:"Go"#1', 20)] },
    );
    expect(f.map((x) => x.parts?.[0]?.dir)).toEqual(['lower']);
  });
});

describe('a control with a switch in it, and items the author keyed', () => {
  const label = (over: Partial<Item>): Item => ({
    id: 'l',
    label: 'Match all filters',
    kind: 'control',
    box: { x: 10, y: 10, w: 145, h: 20 },
    key: 'Match all filters#1',
    ...over,
  });

  it('compares a control by its own words when the mock draws the words alone', () => {
    const build = label({ textBox: { x: 10, y: 11, w: 94, h: 18 } });
    const mock = label({ kind: 'text', box: { x: 10, y: 10, w: 94, h: 20 } });
    expect(pairBoxes(build, mock)).toEqual({ it: build.textBox, m: mock.box });
    expect(pairBoxes(mock, build)).toEqual({ it: mock.box, m: build.textBox });
    expect(pairBoxes(build, build)).toEqual({ it: build.box, m: build.box });
    // so the switch inside the control is not the label growing
    const found = matchesMock(screen([mock]), screen([build]));
    expect(found.every((f) => !f.parts?.some((p) => p.dir === 'wider'))).toBe(true);
  });

  it('counts a keyed item that is only plumbing, so a switch missing from the build is reported', () => {
    const track = (over: Partial<Item> = {}): Item => ({
      id: 't',
      label: 'the i',
      kind: 'box',
      box: { x: 100, y: 10, w: 40, h: 24 },
      key: 'switch-track#1',
      explicit: true,
      ...over,
    });
    const found = matchesMock(screen([track()]), screen([]), true);
    expect(found.map((f) => [f.drift, f.name])).toEqual([['missing', 'switch-track']]);
    expect(matchesMock(screen([]), screen([track()]), true).map((f) => f.drift)).toEqual(['extra']);
    // the same switch with no key is plumbing, and nothing is said of it
    const plain = { explicit: undefined, key: undefined };
    expect(matchesMock(screen([track(plain)]), screen([]), true)).toEqual([]);
  });

  it('pairs keyed items by their key, whatever their tags', () => {
    const mock = it1('i', 100, 40, { kind: 'box', key: 'switch#1', explicit: true });
    const build = it1('span', 104, 36, { kind: 'box', key: 'switch#1', explicit: true });
    const found = matchesMock(screen([mock]), screen([build]));
    expect(found.flatMap((f) => f.parts?.map((p) => p.dir) ?? [])).toEqual(
      expect.arrayContaining(['right', 'narrower']),
    );
  });
});

describe('padded', () => {
  const card = (h: number): Item => ({
    id: 'card',
    label: 'the card',
    kind: 'box',
    box: { x: 0, y: 0, w: 300, h },
    paint: { bg: 'rgb(44, 44, 46)', border: '', radius: 14 },
  });
  const text = (y: number): Item => ({
    id: 't',
    label: 'text',
    kind: 'text',
    box: { x: 12, y, w: 100, h: 20 },
    container: 'card',
  });

  it('flags a card whose contents sit hard against one edge', () => {
    const found = padded(screen([card(53), text(30)]));
    expect(found).toHaveLength(1);
    expect(found[0].title).toBe('the card has no room on its bottom side');
  });

  it('counts a painted row inside the card as contents, as the eye does, not only the words', () => {
    // words at the top and a painted row at the bottom, each 18px from its edge: the card is even
    const row: Item = {
      id: 'row',
      label: 'the row',
      kind: 'box',
      box: { x: 18, y: 130, w: 264, h: 52 },
      paint: { bg: 'rgb(60, 60, 62)', border: '', radius: 10 },
    };
    const title = { ...text(18), box: { x: 18, y: 18, w: 100, h: 20 } };
    expect(padded(screen([card(200), title, row]))).toEqual([]);
    // the same card without the row has the words far from its bottom, and says so
    expect(padded(screen([card(200), title])).map((f) => f.title)).toEqual([
      'the card has more room on its bottom side than on its top',
    ]);
    // and a row that touches the bottom edge is no room there
    const low = { ...row, box: { ...row.box, y: 146, h: 52 } };
    expect(padded(screen([card(200), title, low])).map((f) => f.title)).toEqual([
      'the card has no room on its bottom side',
    ]);
  });

  it('counts a picture whose frame is not its container, and not what a nested row holds', () => {
    const pic: Item = {
      id: 'pic',
      label: 'the picture',
      kind: 'image',
      box: { x: 18, y: 60, w: 264, h: 122 },
    };
    const title = { ...text(18), box: { x: 18, y: 18, w: 100, h: 20 } };
    expect(padded(screen([card(200), title, pic]))).toEqual([]);
    // a word inside a painted row is the row's to pad: the card is judged by the row's edge
    const row: Item = {
      id: 'row',
      label: 'the row',
      kind: 'box',
      box: { x: 18, y: 60, w: 264, h: 122 },
      paint: { bg: 'rgb(60, 60, 62)', border: '', radius: 10 },
    };
    const inRow: Item = {
      ...text(0),
      id: 'w',
      container: 'row',
      box: { x: 40, y: 150, w: 90, h: 20 },
    };
    expect(padded(screen([card(200), title, row, inRow])).map((f) => f.item)).not.toContain('card');
  });

  it('counts a button beside the words as contents, by its whole shape when it is painted, and not a track of only buttons', () => {
    const title = { ...text(18), box: { x: 18, y: 18, w: 100, h: 20 } };
    const button = (y: number, bg: string): Item => ({
      id: 'go',
      label: 'Go',
      kind: 'control',
      container: 'go',
      box: { x: 200, y, w: 80, h: 40 },
      ink: { x: 220, y: y + 12, w: 40, h: 12 },
      style: { color: 'rgb(255, 255, 255)', bg, border: '', radius: 20 },
    });
    // the button ends 18px above the bottom: even with the words' 18px at the top
    expect(padded(screen([card(100), title, button(42, 'rgb(10, 132, 255)')]))).toEqual([]);
    // the same button drawn with no fill is judged by its words: they sit 28px up, the button's own shape no longer counts
    expect(
      padded(screen([card(100), title, button(42, 'rgba(0, 0, 0, 0)')])).map((f) => f.title),
    ).toEqual(['the card has more room on its bottom side than on its top']);
    // buttons alone (a segmented track) are set close by design and are not judged
    expect(padded(screen([card(100), button(42, 'rgb(10, 132, 255)')]))).toEqual([]);
  });

  it('accepts evenly padded contents and a card with no painted fill', () => {
    expect(padded(screen([card(52), text(16)]))).toEqual([]);
    expect(padded(screen([{ ...card(60), paint: undefined }, text(30)]))).toEqual([]);
  });
});

describe('buttonsBeside', () => {
  const btn = (id: string, x: number, h: number, size: number, weight = 600): Item => ({
    id,
    label: id,
    kind: 'control',
    box: { x, y: 10, w: 80, h },
    stack: 'bar|control',
    font: { size, weight, family: 'x' },
  });

  it('flags a button beside another that is shorter or has smaller text', () => {
    const found = buttonsBeside(screen([btn('Done', 100, 40, 15), btn('Reset', 8, 34, 14)]));
    expect(found.map((f) => f.title)).toEqual([
      'Done is a bit taller than Reset beside it',
      'Done has slightly bigger text than Reset beside it',
    ]);
  });

  it('accepts buttons of one size, and buttons that are far apart', () => {
    expect(buttonsBeside(screen([btn('a', 8, 40, 15), btn('b', 100, 40, 15)]))).toEqual([]);
    expect(buttonsBeside(screen([btn('a', 8, 40, 15), btn('b', 300, 30, 12)]))).toEqual([]);
  });
});

describe('placedAlike', () => {
  const box = (id: string, y: number): Item => ({
    id,
    label: id,
    kind: 'box',
    box: { x: 0, y, w: 400, h: 60 },
  });
  /** a pair of named buttons, each 100px wide, starting at x, inside the box `in` */
  const pair = (inBox: string, x: number, y: number, tag: string): Item[] =>
    ['match-mock', 'accept-build'].map((name, i) => ({
      id: `${tag}${i}`,
      label: name,
      kind: 'control',
      box: { x: x + i * 108, y, w: 100, h: 30 },
      stack: `${tag}|control`,
      key: `${name}#${i + 1}`,
      explicit: true,
    }));

  it('flags a pair at the left where the same pair is centred in the other places', () => {
    const found = placedAlike(
      screen([
        box('h', 0),
        ...pair('h', 8, 10, 'a'),
        box('c1', 100),
        ...pair('c1', 96, 110, 'b'),
        box('c2', 200),
        ...pair('c2', 96, 210, 'c'),
      ]),
    );
    expect(found).toHaveLength(1);
    expect(found[0].rule).toBe('placed-alike');
    expect(found[0].item).toBe('a0');
    expect(found[0].title).toBe(
      'match-mock and accept-build sit at the left here, but in the middle of their box in the other 2 places',
    );
  });

  it('accepts a pair placed the same way everywhere', () => {
    const found = placedAlike(
      screen([box('h', 0), ...pair('h', 96, 10, 'a'), box('c', 100), ...pair('c', 97, 110, 'b')]),
    );
    expect(found).toEqual([]);
  });

  it('compares only rows of the same names, and only when shown more than once', () => {
    expect(placedAlike(screen([box('h', 0), ...pair('h', 8, 10, 'a')]))).toEqual([]);
    const other = pair('c', 8, 110, 'b').map((i) => ({ ...i, key: `other#1` }));
    expect(
      placedAlike(screen([box('h', 0), ...pair('h', 96, 10, 'a'), box('c', 100), ...other])),
    ).toEqual([]);
  });

  it('ignores controls the author did not name', () => {
    const unnamed = (items: Item[]) => items.map((i) => ({ ...i, explicit: undefined }));
    expect(
      placedAlike(
        screen([
          box('h', 0),
          ...unnamed(pair('h', 8, 10, 'a')),
          box('c', 100),
          ...unnamed(pair('c', 96, 110, 'b')),
        ]),
      ),
    ).toEqual([]);
  });

  it('measures against the nearest box wider than the row, not a box that only hugs it', () => {
    const hug: Item = { ...box('hug', 0), box: { x: 8, y: 0, w: 208, h: 60 } };
    const found = placedAlike(
      screen([
        { ...box('page', 0), box: { x: 0, y: 0, w: 400, h: 60 } },
        { ...hug, container: 'page' },
        ...pair('hug', 8, 10, 'a'),
        box('c', 100),
        ...pair('c', 96, 110, 'b'),
        box('d', 200),
        ...pair('d', 96, 210, 'c'),
      ]),
    );
    expect(found.map((f) => f.item)).toEqual(['a0']);
  });
});

describe('pairOf', () => {
  const mk = (id: string, kind: Item['kind'], key?: string): Item => ({
    id,
    label: 'Players',
    kind,
    box: { x: 0, y: 0, w: 10, h: 10 },
    key,
  });

  it('pairs a button with the button, not with the text that shares its name', () => {
    const mock = [mk('mt', 'text', 'span:"Players"#1'), mk('mb', 'control', 'label:"Players"#1')];
    expect(pairOf(mock, mk('b', 'control', 'label:"Players"#1'))?.id).toBe('mb');
    expect(pairOf(mock, mk('t', 'text', 'span:"Players"#1'))?.id).toBe('mt');
  });

  it('pairs by name when the mock tags the thing as another kind, and takes each mock item once', () => {
    const mock = [mk('m', 'text', 'span:"Players"#1')];
    const taken = new Set<Item>();
    const first = pairOf(mock, mk('b1', 'control', 'label:"Players"#1'), taken);
    expect(first?.id).toBe('m');
    taken.add(first as Item);
    expect(pairOf(mock, mk('b2', 'control', 'label:"Players"#1'), taken)).toBeUndefined();
  });

  it('has no pair for an item without a name, or one the mock lacks', () => {
    expect(pairOf([mk('m', 'text', 'span:"Players"#1')], mk('b', 'control'))).toBeUndefined();
    expect(
      pairOf([mk('m', 'text', 'span:"Other"#1')], mk('b', 'control', 'label:"Players"#1')),
    ).toBeUndefined();
  });
});
