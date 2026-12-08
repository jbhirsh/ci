import { describe, expect, it } from 'vitest';
import { alike, labelField, lint, onScreen } from './rules.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'box',
  box: { x: 0, y: 0, w: 100, h: 40 },
  ...over,
});
const screen = (items: Item[], width = 402, over: Partial<Screen> = {}): Screen => ({
  width,
  height: 800,
  items,
  ...over,
});
const titles = (f: { title: string }[]) => f.map((x) => x.title);

describe('alike', () => {
  const piece = (w: number, over: Partial<Item> = {}) =>
    item('chip', { kind: 'control', key: 'chip', box: { x: 0, y: 0, w, h: 40 }, ...over });
  const three = (a: Item, b: Item, c: Item, width = 402) =>
    new Map([
      ['one', screen([a], width)],
      ['two', screen([b], width)],
      ['three', screen([c], width)],
    ]);
  it('tells the odd one out of three screens how it differs, by state', () => {
    const out = alike(three(piece(100), piece(100), piece(150)));
    expect([...out.keys()]).toEqual(['three']);
    expect(titles(out.get('three')!)).toEqual([
      'chip is about 1.5 times wider than the same thing on the other screens',
    ]);
    expect(out.get('three')![0].measured).toBe('width 150px here, 100px on most (limit 1px)');
    expect(out.get('three')![0].rule).toBe('alike');
    const narrow = alike(three(piece(100), piece(100), piece(50)));
    expect(titles(narrow.get('three')!)[0]).toContain('narrower');
    expect(alike(three(piece(100), piece(100), piece(101))).size).toBe(0);
  });
  it('compares heights and text sizes too', () => {
    const tall = (h: number, size: number) =>
      piece(100, { box: { x: 0, y: 0, w: 100, h }, font: { size, weight: 400, family: 'f' } });
    const out = alike(three(tall(40, 14), tall(40, 14), tall(60, 20)));
    expect(titles(out.get('three')!)).toEqual([
      'chip is about 1.5 times taller than the same thing on the other screens',
      'chip is about 1.4 times bigger than the same thing on the other screens',
    ]);
    expect(out.get('three')![1].measured).toBe('text size 20px here, 14px on most (limit 1px)');
    const short = alike(three(tall(40, 14), tall(40, 14), tall(20, 7)));
    expect(titles(short.get('three')!)).toEqual([
      'chip is about 2 times shorter than the same thing on the other screens',
      'chip is about 2 times smaller than the same thing on the other screens',
    ]);
  });
  it('needs three screens with the item, of one width, and a key that is not a box, icon or picture', () => {
    expect(
      alike(
        new Map([
          ['one', screen([piece(100)])],
          ['two', screen([piece(150)])],
        ]),
      ).size,
    ).toBe(0);
    expect(alike(three(piece(100), piece(100), piece(150), 402)).size).toBe(1);
    const mixed = new Map([
      ['one', screen([piece(100)], 402)],
      ['two', screen([piece(100)], 402)],
      ['three', screen([piece(150)], 800)],
    ]);
    expect(alike(mixed).size).toBe(0);
    for (const kind of ['box', 'icon', 'image'] as const)
      expect(
        alike(three(piece(100, { kind }), piece(100, { kind }), piece(150, { kind }))).size,
      ).toBe(0);
    expect(alike(three(piece(100, { key: undefined }), piece(100), piece(150))).size).toBe(0);
  });
  it('counts a key once for a screen, the one nearest the top', () => {
    const lower = piece(300, { box: { x: 0, y: 500, w: 300, h: 40 } });
    const s = new Map([
      ['one', screen([lower, piece(100)])],
      ['two', screen([piece(100), lower])],
      ['three', screen([piece(100)])],
    ]);
    expect(alike(s).size).toBe(0);
  });
  it('reads the width of the words of a text, and leaves out a piece that fills its row', () => {
    const words = (w: number, wordsW: number) => piece(w, { wordsW });
    expect(
      alike(three(words(300, 100), words(200, 100), words(250, 150))).get('three')![0].measured,
    ).toContain('width 150px here, 100px');
    const fill = (w: number, fills = true) => piece(w, { fills });
    expect(alike(three(fill(100), fill(100), fill(150))).size).toBe(0);
    // the fill is left out of the width only: two unfilled widths are fewer than three
    expect(alike(three(fill(100, false), fill(100), fill(150))).size).toBe(0);
  });
});

describe('labelField', () => {
  const field = (w: number, over: Partial<Item> = {}) =>
    item('field', { kind: 'control', field: true, box: { x: 100, y: 0, w, h: 40 }, ...over });
  const value = (size: number, w = 30, over: Partial<Item> = {}) =>
    item('value', {
      kind: 'text',
      font: { size, weight: 400, family: 'f' },
      box: { x: 110, y: 10, w, h: 20 },
      ...over,
    });
  const label = (size: number, over: Partial<Item> = {}) =>
    item('label', {
      kind: 'text',
      font: { size, weight: 400, family: 'f' },
      box: { x: 20, y: 10, w: 60, h: 20 },
      ...over,
    });
  it('names a value bigger than its label, and a field much wider than its value', () => {
    const f = labelField(screen([label(12), field(40), value(16)]));
    expect(titles(f)).toEqual(['value is a quarter bigger than its label label']);
    expect(f[0].measured).toBe('16px against 12px');
    expect(f[0].other).toBe('label');
    expect(f[0].rule).toBe('label-field');
    const wide = labelField(screen([label(14), field(80), value(14)]));
    expect(titles(wide)).toEqual(['The field for label is about 2.7 times wider than value needs']);
    expect(wide[0].measured).toBe('field 80px for a value 30px wide (at most 2 times)');
    expect(wide[0].item).toBe('field');
    expect(wide[0].other).toBe('value');
    expect(labelField(screen([label(14), field(60), value(14)]))).toEqual([]);
    expect(labelField(screen([label(14), field(60.1), value(14)]))).toHaveLength(1);
    expect(labelField(screen([label(12), field(40), value(12.5)]))).toEqual([]);
    expect(labelField(screen([label(12), field(40), value(12.6)]))).toHaveLength(1);
  });
  it('holds a small form field with exactly its value inside it', () => {
    const base = [label(14), field(80), value(14)];
    expect(labelField(screen(base))).toHaveLength(1);
    expect(
      labelField(
        screen([label(14), field(80, { box: { x: 100, y: 0, w: 80, h: 49 } }), value(14)]),
      ),
    ).toEqual([]);
    expect(
      labelField(
        screen([label(14), field(80, { box: { x: 100, y: 0, w: 80, h: 48 } }), value(14)]),
      ),
    ).toHaveLength(1);
    expect(labelField(screen([label(14), field(201), value(14)]))).toEqual([]);
    expect(labelField(screen([label(14), field(200), value(14, 30)]))).toHaveLength(1);
    expect(labelField(screen([label(14), field(80, { kind: 'text' }), value(14)]))).toEqual([]);
    expect(labelField(screen([label(14), field(80, { field: false }), value(14)]))).toEqual([]);
    // a bordered box is a field too, a plain or filled one is not
    const boxField = (paint: Item['paint']) =>
      item('field', { kind: 'box', paint, box: { x: 100, y: 0, w: 80, h: 40 } });
    expect(
      labelField(
        screen([label(14), boxField({ bg: '', border: 'rgb(1,1,1)', radius: 4 }), value(14)]),
      ),
    ).toHaveLength(1);
    expect(
      labelField(
        screen([label(14), boxField({ bg: 'rgb(1,1,1)', border: '', radius: 4 }), value(14)]),
      ),
    ).toEqual([]);
    expect(labelField(screen([label(14), boxField(undefined), value(14)]))).toEqual([]);
    // an icon beside the words, or two words, is not just a value
    expect(
      labelField(
        screen([...base, item('i', { kind: 'icon', box: { x: 150, y: 10, w: 20, h: 20 } })]),
      ),
    ).toEqual([]);
    expect(
      labelField(
        screen([
          ...base,
          value(14, 10, { id: 'v2', label: 'v2', box: { x: 150, y: 10, w: 10, h: 20 } }),
        ]),
      ),
    ).toEqual([]);
    // a box inside is no content
    expect(
      labelField(screen([...base, item('in', { box: { x: 105, y: 5, w: 20, h: 20 } })])),
    ).toHaveLength(1);
    // the value must have a font
    expect(labelField(screen([label(14), field(80), value(14, 30, { font: undefined })]))).toEqual(
      [],
    );
  });
  it('takes the nearest text within 48px to the left in the field row as its label', () => {
    const at = (x: number, over: Partial<Item> = {}) =>
      label(14, { box: { x, y: 10, w: 20, h: 20 }, ...over });
    // right edge at 100 - 48 = 52 is within reach
    expect(labelField(screen([at(32), field(80), value(14)]))).toHaveLength(1);
    expect(labelField(screen([at(31), field(80), value(14)]))).toEqual([]);
    // the nearer of two
    const near = labelField(
      screen([at(0, { id: 'far', label: 'far' }), at(70, { label: 'near' }), field(80), value(14)]),
    );
    expect(near[0].title).toContain('The field for near');
    // a label touching the field by half a pixel is beside it
    expect(labelField(screen([at(80.5), field(80), value(14)]))).toHaveLength(1);
    expect(labelField(screen([at(80.6), field(80), value(14)]))).toEqual([]);
    // not on another row, not a non-text, not without a font
    expect(
      labelField(screen([at(60, { box: { x: 60, y: 40, w: 20, h: 20 } }), field(80), value(14)])),
    ).toEqual([]);
    expect(
      labelField(screen([at(60, { box: { x: 60, y: -20, w: 20, h: 20 } }), field(80), value(14)])),
    ).toEqual([]);
    expect(labelField(screen([at(60, { kind: 'control' }), field(80), value(14)]))).toEqual([]);
    expect(labelField(screen([at(60, { font: undefined }), field(80), value(14)]))).toEqual([]);
    expect(labelField(screen([field(80), value(14)]))).toEqual([]);
    // a label inside the field is the value, not a label
    expect(
      labelField(
        screen([
          label(14, { box: { x: 105, y: 10, w: 10, h: 20 } }),
          field(80),
          value(14, 30, { box: { x: 130, y: 10, w: 30, h: 20 } }),
        ]),
      ),
    ).toEqual([]);
  });
});

describe('onScreen', () => {
  const at = (x: number, w: number, over: Partial<Item> = {}) =>
    item('a', { box: { x, y: 0, w, h: 10 }, ...over });
  it('names an item more than half a pixel past either edge, saying how far', () => {
    const [f] = onScreen(screen([at(300, 110.6)]));
    expect(f.title).toBe('a runs off the edge of the screen');
    expect(f.measured).toBe('8.6px past the 402px screen');
    expect(f.rule).toBe('on-screen');
    expect(onScreen(screen([at(300, 102.5)]))).toEqual([]);
    expect(onScreen(screen([at(300, 102.6)]))).toHaveLength(1);
    expect(onScreen(screen([at(-0.5, 10)]))).toEqual([]);
    expect(onScreen(screen([at(-3, 10)]))[0].measured).toBe('3px past the 402px screen');
    expect(onScreen(screen([at(300, 200, { scrolls: true })]))).toEqual([]);
  });
});

describe('lint: component names and long names', () => {
  const plain = [item('a', { kind: 'text', box: { x: 0, y: 0, w: 50, h: 10 } })];
  it('says nothing of components when the page marks none to check, and names an unmarked screen', () => {
    expect(lint(screen(plain)).filter((f) => f.rule === 'components')).toEqual([]);
    const f = lint(screen(plain, 402, { tops: 0 })).filter((x) => x.rule === 'components');
    expect(f).toHaveLength(1);
    expect(f[0].title).toBe('No component is named on this screen');
    expect(f[0].measured).toContain('give each one an aria-label');
    expect(lint(screen(plain, 402, { tops: 2 })).filter((x) => x.rule === 'components')).toEqual(
      [],
    );
    expect(lint(screen([], 402, { tops: 0 }))).toEqual([]);
  });
  it('names each kind of unnamed component once', () => {
    const un = (id: string, unnamed: string) =>
      item(id, { kind: 'text', unnamed, box: { x: 0, y: 0, w: 50, h: 10 } });
    const f = lint(
      screen([un('a', 'dialog|x'), un('b', 'dialog|x'), un('c', 'menu')], 402, { tops: 1 }),
    ).filter((x) => x.rule === 'components');
    expect(f.map((x) => x.title)).toEqual([
      'a is in a dialog with no name',
      'c is in a menu with no name',
    ]);
    expect(f[0].measured).toBe(
      'a dialog needs an aria-label (or a heading, caption or legend) so the review page can name it',
    );
  });
  it('warns of a name over 30 characters, once, and not at 30', () => {
    const long = 'x'.repeat(31);
    const f = lint(screen(plain, 402, { names: [long, long, 'y'.repeat(30)] })).filter(
      (x) => x.rule === 'long-name',
    );
    expect(f).toEqual([
      {
        rule: 'long-name',
        severity: 'warning',
        item: 'a',
        title: `The name "${long}" is long`,
        measured: '31 characters (over 30): shorten it, names read better short',
      },
    ]);
    expect(lint(screen([], 402, { names: [long] }))).toEqual([]);
  });
  it('marks the findings of a mock with its side, and leaves out what is mostly hidden', () => {
    const wide = [item('a', { kind: 'text', box: { x: 300, y: 0, w: 200, h: 10 } })];
    expect(lint(screen(wide)).map((f) => f.side)).toEqual([undefined]);
    expect(lint(screen(wide), undefined, 'mock').map((f) => f.side)).toEqual(['mock']);
    const hidden = [item('a', { kind: 'text', buried: 3, box: { x: 300, y: 0, w: 200, h: 10 } })];
    expect(lint(screen(hidden)).filter((f) => f.rule === 'on-screen')).toEqual([]);
    const shown = [item('a', { kind: 'text', buried: 2, box: { x: 300, y: 0, w: 200, h: 10 } })];
    expect(lint(screen(shown)).filter((f) => f.rule === 'on-screen')).toHaveLength(1);
  });
});
