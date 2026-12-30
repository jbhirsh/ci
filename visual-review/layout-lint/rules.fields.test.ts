// padded (room inside a card), alike (the same thing elsewhere) and labelField (a label and its field), by their
// numbers.
import { describe, expect, it } from 'vitest';
import { alike, labelField, padded, ratio, roomText } from './rules.ts';
import type { Item, Screen } from './types.ts';

const font = (size = 14) => ({ size, weight: 400, family: 'SF' });
const scr = (items: Item[], width = 402): Screen => ({ width, height: 600, items });

describe('roomText: room in words', () => {
  it('says content that sticks out as an overhang, never as a negative number', () => {
    expect(roomText(-9, 'top', 29, 'rule')).toBe(
      'the content sticks out 9px above the box (the other side has 29px of room; rule)',
    );
    expect(roomText(-3, 'left', 19, 'r')).toContain('3px past the box on the left');
    expect(roomText(-3, 'bottom', 19, 'r')).toContain('3px below the box');
    expect(roomText(2, 'left', 98, 'r')).toBe('2px on the left side against 98px on the other (r)');
  });
});

describe('padded', () => {
  const card = (over: Partial<Item> = {}): Item => ({
    id: 'card',
    label: 'the card',
    key: 'card',
    kind: 'box',
    box: { x: 20, y: 100, w: 200, h: 60 },
    paint: { bg: 'rgb(30, 30, 30)', border: '', radius: 8 },
    ...over,
  });
  /** One piece in the card at `x`, `y` (page coordinates) with a given size. */
  const kid = (x: number, y: number, w = 100, h = 20, over: Partial<Item> = {}): Item => ({
    id: 'kid',
    label: 'the words',
    key: 'kid',
    kind: 'text',
    container: 'card',
    box: { x, y, w, h },
    ...over,
  });
  const run = (c: Item, ...k: Item[]) => padded(scr([c, ...k]));

  it('names the tight side when the room differs by more than 4px and the small one is under 6px', () => {
    // card 20..220 across: 2px left, 98px right
    const f = run(card(), kid(22, 120));
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      rule: 'padded',
      item: 'card',
      title: 'the card has no room on its left side',
    });
    expect(f[0].measured).toBe(
      '2px on the left side against 98px on the other (the contents should sit at least 6px from each edge, or evenly)',
    );
    // 100..160 down: 20 top, 20 bottom is even; the right is tight the other way
    expect(run(card(), kid(118, 120))[0].title).toContain('right side');
    expect(run(card(), kid(70, 102, 100, 20))[0].title).toContain('top side');
    expect(run(card(), kid(70, 138, 100, 20))[0].title).toContain('bottom side');
  });

  it('flags a roomy box that is lopsided above and below by more than 0.5px', () => {
    // card 100..160 tall, words 20px high: 10 above and 30 below (both roomy)
    const f = run(card(), kid(70, 110, 100, 20));
    expect(f).toHaveLength(1);
    expect(f[0].title).toBe('the card has more room on its bottom side than on its top');
    expect(f[0].measured).toBe(
      '10px on the top side against 30px on the other (the contents should sit at least 6px from each edge, or evenly to 0.5px)',
    );
    expect(run(card(), kid(70, 120, 100, 20))).toEqual([]);
    expect(run(card(), kid(70, 119.75, 100, 20))).toEqual([]);
    expect(run(card(), kid(70, 119, 100, 20))).toHaveLength(1);
  });

  it('leaves a box alone that the layout made taller than its words, but still wants room on every side', () => {
    expect(run(card({ fits: false }), kid(70, 110, 100, 20))).toEqual([]);
    // hard against the top is still no room
    expect(run(card({ fits: false }), kid(70, 102, 100, 20))[0].title).toContain('top side');
  });

  it('measures words from their capitals to their baseline, not to the box or to a descender', () => {
    // the words' box is 100..160 tall, 4px above capitals and 8px under baseline; ink with a descender
    // reaches 5px lower
    const words = (over: Partial<Item>) => kid(70, 110, 100, 40, { ink: { x: 70, y: 114, w: 100, h: 40 }, ...over });
    // capitals from y=114 and baseline at y=146: 14 above, 14 below (card 100..160): even
    expect(run(card(), words({ caps: { top: 114, base: 146 } }))).toEqual([]);
    // the same words with the ink alone would read 14 above and 6 below: lopsided
    expect(run(card(), words({}))).toHaveLength(1);
  });

  it('lets evenly spaced contents be tight, sideways differences of 4px or less pass, and 6px of room passes', () => {
    expect(run(card(), kid(22, 120, 196))).toEqual([]);
    // 2px left and 6px right: differ by 4, within the slack
    expect(run(card(), kid(22, 120, 192))).toEqual([]);
    expect(run(card(), kid(22, 120, 191))).toHaveLength(1);
    // 6px or more on the small side is room enough
    expect(run(card(), kid(26, 120, 100))).toEqual([]);
    expect(run(card(), kid(25.9, 120, 100))).toHaveLength(1);
  });

  it('uses the ink of what is inside, not its box', () => {
    expect(run(card(), kid(22, 120, 100, 20, { ink: { x: 60, y: 120, w: 60, h: 20 } }))).toEqual([]);
  });

  it('measures the whole of what is inside, from its first edge to its last', () => {
    // two pieces: the left one at 24, the right one reaching 216: 4px each side (even)
    expect(run(card(), kid(24, 120, 40), { ...kid(176, 120, 40), id: 'k2' })).toEqual([]);
    // the left one at 24 and the right one reaching 200 leaves 4 and 20
    expect(run(card(), kid(24, 120, 40), { ...kid(160, 120, 40), id: 'k2' })).toHaveLength(1);
    // vertically: the top piece at 102, the bottom reaching 158: 2 and 2
    expect(
      run(card(), kid(24, 102, 40, 10), { ...kid(176, 148, 40, 10), id: 'k2' }).filter(
        (f) => f.title.includes('top') || f.title.includes('bottom'),
      ),
    ).toEqual([]);
  });

  it('judges only a painted card with rounded corners holding something and narrower than 90% of the screen', () => {
    expect(run(card({ paint: undefined }), kid(22, 120))).toEqual([]);
    expect(run(card({ paint: { bg: 'rgba(0, 0, 0, 0)', border: '', radius: 8 } }), kid(22, 120))).toEqual([]);
    expect(run(card({ paint: { bg: 'rgba(0, 0, 0, 0)', border: '1px #fff', radius: 8 } }), kid(22, 120))).toHaveLength(
      1,
    );
    expect(run(card({ paint: { bg: 'rgb(30, 30, 30)', border: '', radius: 0 } }), kid(22, 120))).toEqual([]);
    expect(run(card())).toEqual([]);
    expect(padded(scr([card({ box: { x: 20, y: 100, w: 361.8, h: 60 } }), kid(22, 120)]))).toHaveLength(1);
    expect(padded(scr([card({ box: { x: 20, y: 100, w: 362, h: 60 } }), kid(22, 120)]))).toEqual([]);
  });

  it('ignores pieces that are boxes, that are their own container, or have none', () => {
    expect(run(card(), kid(22, 120, 100, 20, { kind: 'box' }))).toEqual([]);
    expect(run(card(), kid(22, 120, 100, 20, { container: 'kid' }))).toEqual([]);
    expect(run(card(), kid(22, 120, 100, 20, { container: undefined }))).toEqual([]);
  });
});

describe('alike', () => {
  const t = (id: string, w: number, h = 20, over: Partial<Item> = {}): Item => ({
    id,
    label: 'the title',
    key: 'title#1',
    kind: 'text',
    box: { x: 10, y: 10, w, h },
    font: font(),
    ...over,
  });
  const map = (...entries: [string, Item[], number?][]) =>
    new Map(entries.map(([name, items, width]) => [name, scr(items, width ?? 402)]));

  it('names a size that is not the one most screens have, by more than 1px', () => {
    const r = alike(map(['a', [t('a1', 100)]], ['b', [t('b1', 100)]], ['c', [t('c1', 130)]]));
    expect([...r.keys()]).toEqual(['c']);
    const f = r.get('c')!;
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ rule: 'alike', item: 'c1' });
    expect(f[0].title).toBe('the title is a quarter wider than the same thing on the other screens');
    expect(f[0].measured).toBe('width 130px here, 100px on most (limit 1px)');
    expect(alike(map(['a', [t('a1', 100)]], ['b', [t('b1', 100)]], ['c', [t('c1', 100.9)]])).size).toBe(0);
    expect(alike(map(['a', [t('a1', 100)]], ['b', [t('b1', 100)]], ['c', [t('c1', 101.5)]])).size).toBe(1);
    expect(alike(map(['a', [t('a1', 100)]], ['b', [t('b1', 100)]], ['c', [t('c1', 70)]])).get('c')![0].title).toContain(
      'narrower',
    );
  });

  it('judges height and text size as well', () => {
    const h = alike(map(['a', [t('a1', 100, 20)]], ['b', [t('b1', 100, 20)]], ['c', [t('c1', 100, 30)]])).get('c')!;
    expect(h[0].title).toBe('the title is about 1.5 times taller than the same thing on the other screens');
    expect(h[0].measured).toBe('height 30px here, 20px on most (limit 1px)');
    const small = alike(
      map(
        ['a', [t('a1', 100, 20, { font: font(14) })]],
        ['b', [t('b1', 100, 20, { font: font(14) })]],
        ['c', [t('c1', 100, 20, { font: font(11) })]],
      ),
    ).get('c')!;
    expect(small[0].title).toContain('smaller than the same thing');
    expect(small[0].measured).toBe('text size 11px here, 14px on most (limit 1px)');
    const big = alike(
      map(
        ['a', [t('a1', 100, 20, { font: font(14) })]],
        ['b', [t('b1', 100, 20, { font: font(14) })]],
        ['c', [t('c1', 100, 20, { font: font(18) })]],
      ),
    ).get('c')!;
    expect(big[0].title).toContain('bigger than the same thing');
    // a piece with no font is not compared for text size, only for the rest
    expect(
      alike(
        map(
          ['a', [t('a1', 100, 20, { font: undefined })]],
          ['b', [t('b1', 100, 20)]],
          ['c', [t('c1', 100, 20, { font: font(30) })]],
        ),
      ).size,
    ).toBe(0);
  });

  it('needs three screens of one width with the thing on them, and does not compare icons, pictures or boxes', () => {
    expect(alike(map(['a', [t('a1', 100)]], ['b', [t('b1', 130)]])).size).toBe(0);
    expect(
      alike(map(['a', [t('a1', 100)]], ['b', [t('b1', 100)]], ['c', [t('c1', 130)]], ['d', [t('d1', 130)]])).size,
    ).toBe(2);
    expect(
      alike(
        map(
          ['a', [t('a1', 100)]],
          ['b', [t('b1', 100)]],
          ['c', [t('c1', 130)]],
          ['d', [t('d1', 130)]],
          ['e', [t('e1', 100)]],
        ),
      ).size,
    ).toBe(2);
    for (const kind of ['icon', 'image', 'box'] as const)
      expect(
        alike(
          map(
            ['a', [t('a1', 100, 20, { kind })]],
            ['b', [t('b1', 100, 20, { kind })]],
            ['c', [t('c1', 130, 20, { kind })]],
          ),
        ).size,
      ).toBe(0);
    expect(
      alike(
        map(
          ['a', [t('a1', 100, 20, { key: undefined })]],
          ['b', [t('b1', 100, 20, { key: undefined })]],
          ['c', [t('c1', 130, 20, { key: undefined })]],
        ),
      ).size,
    ).toBe(0);
    // screens of a different width are never compared with each other
    expect(alike(map(['a', [t('a1', 100)], 402], ['b', [t('b1', 100)], 402], ['c', [t('c1', 130)], 1470])).size).toBe(
      0,
    );
  });

  it('counts a key once on one screen, the topmost, and adds findings of the same screen', () => {
    const two = [
      t('c1', 130, 20, { box: { x: 10, y: 50, w: 130, h: 20 } }),
      t('c0', 100, 20, { box: { x: 10, y: 5, w: 100, h: 20 } }),
    ];
    // the topmost (width 100) is the one that counts for screen c
    expect(alike(map(['a', [t('a1', 100)]], ['b', [t('b1', 100)]], ['c', two])).size).toBe(0);
    const f = alike(map(['a', [t('a1', 100, 20)]], ['b', [t('b1', 100, 20)]], ['c', [t('c1', 130, 30)]])).get('c')!;
    expect(f.map((x) => x.measured.split(' ')[0])).toEqual(['width', 'height']);
  });
});

describe('labelField', () => {
  const field = (over: Partial<Item> = {}): Item => ({
    id: 'f',
    label: 'the field',
    key: 'f',
    kind: 'box',
    field: true,
    box: { x: 100, y: 100, w: 100, h: 40 },
    ...over,
  });
  const value = (over: Partial<Item> = {}): Item => ({
    id: 'v',
    label: 'the value',
    key: 'v',
    kind: 'text',
    font: font(14),
    box: { x: 110, y: 110, w: 60, h: 20 },
    ...over,
  });
  const lab = (over: Partial<Item> = {}): Item => ({
    id: 'l',
    label: 'the label',
    key: 'l',
    kind: 'text',
    font: font(14),
    box: { x: 20, y: 110, w: 60, h: 20 },
    ...over,
  });
  const run = (...items: Item[]) => labelField(scr(items));

  it('names a value bigger than its label by more than half a pixel', () => {
    expect(run(field(), value({ font: font(14.5) }), lab())).toEqual([]);
    const f = run(field(), value({ font: font(16) }), lab());
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ rule: 'label-field', item: 'v', other: 'l' });
    expect(f[0].title).toBe(
      'the value is slightly bigger than its label the label'.replace(
        'slightly bigger',
        ratio(16, 14, 'bigger', 'smaller'),
      ),
    );
    expect(f[0].measured).toBe('16px against 14px');
  });

  it('names a field more than twice as wide as its value', () => {
    expect(run(field(), value({ box: { x: 110, y: 110, w: 50, h: 20 } }), lab())).toEqual([]);
    const f = run(field(), value({ box: { x: 110, y: 110, w: 49, h: 20 } }), lab());
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ item: 'f', other: 'v' });
    expect(f[0].title).toBe('The field for the label is about 2 times wider than the value needs');
    expect(f[0].measured).toBe('field 100px for a value 49px wide (at most 2 times, or 44px)');
  });

  it('judges only a small field: a box or control of at most 48px tall and 200px wide', () => {
    expect(
      run(field({ box: { x: 100, y: 100, w: 100, h: 48 } }), value({ box: { x: 110, y: 110, w: 20, h: 20 } }), lab()),
    ).toHaveLength(1);
    expect(
      run(field({ box: { x: 100, y: 100, w: 100, h: 49 } }), value({ box: { x: 110, y: 110, w: 20, h: 20 } }), lab()),
    ).toEqual([]);
    expect(
      run(field({ box: { x: 100, y: 100, w: 200, h: 40 } }), value({ box: { x: 110, y: 110, w: 20, h: 20 } }), lab()),
    ).toHaveLength(1);
    expect(
      run(field({ box: { x: 100, y: 100, w: 201, h: 40 } }), value({ box: { x: 110, y: 110, w: 20, h: 20 } }), lab()),
    ).toEqual([]);
    expect(run(field({ kind: 'control' }), value({ box: { x: 110, y: 110, w: 20, h: 20 } }), lab())).toHaveLength(1);
    expect(run(field({ kind: 'text' }), value({ box: { x: 110, y: 110, w: 20, h: 20 } }), lab())).toEqual([]);
  });

  it('takes no other box’s value for a label, as in a row of boxed choices', () => {
    // Two 84px choices 8px apart, so the first's digit ends within a label's reach of the second.
    const one = value({ id: 'v1', label: '1', box: { x: 46, y: 110, w: 9, h: 20 } });
    const two = value({ id: 'v2', label: '2', box: { x: 138, y: 110, w: 9, h: 20 } });
    const edged = { bg: '', border: '1px solid', radius: 8 };
    const boxed = (id: string, x: number, over: Partial<Item> = {}) =>
      field({ id, field: undefined, paint: edged, box: { x, y: 100, w: 84, h: 40 }, ...over });
    expect(run(boxed('a', 8), one, boxed('b', 100), two)).toEqual([]);
    expect(run(field({ id: 'a', box: { x: 8, y: 100, w: 84, h: 40 } }), one, boxed('b', 100), two)).toEqual([]);
    // With no box of its own, the word beside it is a label again.
    expect(run(one, boxed('b', 100), two)).toHaveLength(1);
    // A card that holds both the label and the field takes nothing from the label.
    const card = boxed('c', 0, { box: { x: 0, y: 80, w: 300, h: 80 } });
    expect(run(card, field(), value({ box: { x: 110, y: 110, w: 20, h: 20 } }), lab())).toHaveLength(1);
  });

  it('needs exactly one text with a font in the field, and a label with a font beside it', () => {
    const narrow = { box: { x: 110, y: 110, w: 20, h: 20 } };
    expect(run(field(), value(narrow), value({ ...narrow, id: 'v2' }), lab())).toEqual([]);
    expect(run(field(), lab())).toEqual([]);
    expect(run(field(), value({ ...narrow, font: undefined }), lab())).toEqual([]);
    expect(run(field(), value(narrow), lab({ font: undefined }))).toEqual([]);
    expect(run(field(), value({ ...narrow, kind: 'control' }), lab())).toEqual([]);
    expect(run(field(), value(narrow))).toEqual([]);
  });

  it('finds the label to the left of the field, within 48px and level with it, and the nearest one', () => {
    const narrow = { box: { x: 110, y: 110, w: 20, h: 20 } };
    // ends at 80, 20px from the field at 100
    expect(run(field(), value(narrow), lab())).toHaveLength(1);
    expect(run(field(), value(narrow), lab({ box: { x: 0, y: 110, w: 52, h: 20 } }))).toHaveLength(1);
    expect(run(field(), value(narrow), lab({ box: { x: 0, y: 110, w: 51, h: 20 } }))).toEqual([]);
    // overlapping the field's row by any amount; touching only is not
    expect(run(field(), value(narrow), lab({ box: { x: 20, y: 139, w: 60, h: 20 } }))).toHaveLength(1);
    expect(run(field(), value(narrow), lab({ box: { x: 20, y: 140, w: 60, h: 20 } }))).toEqual([]);
    expect(run(field(), value(narrow), lab({ box: { x: 20, y: 81, w: 60, h: 20 } }))).toHaveLength(1);
    expect(run(field(), value(narrow), lab({ box: { x: 20, y: 80, w: 60, h: 20 } }))).toEqual([]);
    // to the right of the field is not its label; half a pixel past its left edge still is
    expect(run(field(), value(narrow), lab({ box: { x: 210, y: 110, w: 20, h: 20 } }))).toEqual([]);
    expect(run(field(), value(narrow), lab({ box: { x: 40.5, y: 110, w: 60, h: 20 } }))).toHaveLength(1);
    expect(run(field(), value(narrow), lab({ box: { x: 40.6, y: 110, w: 60, h: 20 } }))).toEqual([]);
    // the nearer of two labels names it
    const f = run(
      field(),
      value(narrow),
      lab({ id: 'far', label: 'the far one', box: { x: 0, y: 110, w: 20, h: 20 } }),
      lab(),
    );
    expect(f[0].title).toContain('the label');
  });

  it('says what is inside the field to half a pixel', () => {
    const narrow = { box: { x: 99.6, y: 110, w: 20, h: 20 } };
    expect(run(field(), value(narrow), lab())).toHaveLength(1);
    expect(run(field(), value({ box: { x: 99.4, y: 110, w: 20, h: 20 } }), lab())).toEqual([]);
    expect(run(field(), value({ box: { x: 110, y: 99.6, w: 20, h: 20 } }), lab())).toHaveLength(1);
    expect(run(field(), value({ box: { x: 110, y: 99.4, w: 20, h: 20 } }), lab())).toEqual([]);
    expect(run(field(), value({ box: { x: 180.4, y: 110, w: 20, h: 20 } }), lab())).toHaveLength(1);
    expect(run(field(), value({ box: { x: 181, y: 110, w: 20, h: 20 } }), lab())).toEqual([]);
    expect(run(field(), value({ box: { x: 110, y: 120.4, w: 20, h: 20 } }), lab())).toHaveLength(1);
    expect(run(field(), value({ box: { x: 110, y: 121, w: 20, h: 20 } }), lab())).toEqual([]);
  });
});
