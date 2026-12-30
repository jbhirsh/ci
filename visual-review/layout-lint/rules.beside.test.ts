// buttonsBeside (controls side by side) and betweenNeighbours (gaps in a row), by their numbers.
import { describe, expect, it } from 'vitest';
import { betweenNeighbours, buttonsBeside } from './rules.ts';
import type { Item, Screen } from './types.ts';

const font = (size = 14, weight = 400) => ({ size, weight, family: 'SF' });
const ctl = (
  id: string,
  x: number,
  { over = {}, y = 100, w = 60, h = 40 }: { over?: Partial<Item>; y?: number; w?: number; h?: number } = {},
): Item => ({
  id,
  label: id,
  key: id,
  kind: 'control',
  stack: 's',
  box: { x, y, w, h },
  font: font(),
  ...over,
});
const scr = (...items: Item[]): Screen => ({ width: 402, height: 600, items });
const buttons = (...items: Item[]) => buttonsBeside(scr(...items));

describe('buttonsBeside', () => {
  it('names a button of another height beside one, by more than 1px', () => {
    expect(buttons(ctl('a', 0), ctl('b', 70, { over: {}, y: 100, w: 60, h: 40.9 }))).toEqual([]);
    const f = buttons(ctl('a', 0), ctl('b', 70, { over: {}, y: 100, w: 60, h: 44 }));
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      rule: 'same-size',
      item: 'b',
      other: 'a',
      title: 'b is a bit taller than a beside it',
    });
    expect(f[0].measured).toBe('height 44px against 40px (limit 1px)');
    expect(buttons(ctl('a', 0), ctl('b', 70, { over: {}, y: 100, w: 60, h: 36 }))[0].title).toContain('shorter');
    expect(buttons(ctl('a', 0), ctl('b', 70, { over: {}, y: 100, w: 60, h: 41 }))).toEqual([]);
  });

  it('leaves out controls of one group, which sameSize judges, and judges ones in different groups', () => {
    expect(
      buttons(ctl('a', 0, { over: { group: 'g' } }), ctl('b', 70, { over: { group: 'g' }, y: 100, w: 60, h: 44 })),
    ).toEqual([]);
    expect(
      buttons(ctl('a', 0, { over: { group: 'g' } }), ctl('b', 70, { over: { group: 'h' }, y: 100, w: 60, h: 44 })),
    ).toHaveLength(1);
    expect(buttons(ctl('a', 0), ctl('b', 70, { over: { group: 'h' }, y: 100, w: 60, h: 44 }))).toHaveLength(1);
  });

  it('leaves a button beside a card (a control that holds other pieces) alone', () => {
    const card = ctl('card', 0, { over: {}, y: 100, w: 300, h: 69 });
    const picture: Item = {
      id: 'p',
      label: 'p',
      kind: 'image',
      box: { x: 10, y: 105, w: 50, h: 50 },
      container: 'card',
    };
    const line = (id: string, y: number): Item => ({
      id,
      label: id,
      kind: 'text',
      box: { x: 70, y, w: 100, h: 20 },
      container: 'card',
    });
    expect(buttons(card, ctl('handle', 310, { over: {}, y: 112, w: 44, h: 44 }), picture)).toEqual([]);
    expect(
      buttons(
        ctl('handle', 0, { over: {}, y: 112, w: 44, h: 44 }),
        { ...card, box: { x: 54, y: 100, w: 300, h: 69 } },
        picture,
      ),
    ).toEqual([]);
    // two lines of words make a card too; one line is a button's own label
    expect(
      buttons(card, ctl('handle', 310, { over: {}, y: 112, w: 44, h: 44 }), line('a', 105), line('b', 130)),
    ).toEqual([]);
    expect(buttons(card, ctl('handle', 310, { over: {}, y: 112, w: 44, h: 44 }), line('a', 105))).toHaveLength(1);
    // a card that holds nothing measured is held to its neighbour like any button
    expect(buttons(card, ctl('handle', 310, { over: {}, y: 112, w: 44, h: 44 }))).toHaveLength(1);
  });

  it('makes a card of a control holding a box or another control, and not of one holding its label and an icon', () => {
    const card = ctl('card', 0, { over: { container: 'card' }, y: 100, w: 300, h: 69 });
    const handle = ctl('handle', 310, { over: { container: 'handle' }, y: 112, w: 44, h: 44 });
    const inside = (kind: Item['kind'], container = 'card'): Item => ({
      id: kind,
      label: kind,
      kind,
      box: { x: 10, y: 105, w: 50, h: 20 },
      container,
    });
    expect(buttons(card, handle, inside('box'))).toEqual([]);
    expect(buttons(card, handle, { ...inside('control'), stack: 'other' })).toEqual([]);
    // the label, an icon beside it and the control itself (its own container) are a button's
    expect(buttons(card, handle, inside('text'), inside('icon'))).toHaveLength(1);
    expect(buttons(card, handle, inside('text'), inside('text', 'handle'))).toHaveLength(1);
    // words held by nothing are no card's
    expect(buttons(card, handle, { ...inside('text'), container: undefined }, inside('text'))).toHaveLength(1);
  });

  it('only compares neighbours with 0 to 24px between them, side by side in one row', () => {
    const tall = (gap: number) => buttons(ctl('a', 0), ctl('b', 60 + gap, { over: {}, y: 100, w: 60, h: 44 }));
    expect(tall(0)).toHaveLength(1);
    expect(tall(24)).toHaveLength(1);
    expect(tall(24.5)).toEqual([]);
    expect(tall(-1)).toEqual([]);
    // overlapping vertically by half the shorter one counts as one row; less does not
    expect(buttons(ctl('a', 0), ctl('b', 70, { over: {}, y: 120, w: 60, h: 44 }))).toHaveLength(1);
    expect(buttons(ctl('a', 0), ctl('b', 70, { over: {}, y: 121, w: 60, h: 44 }))).toEqual([]);
  });

  it('sorts a row by its left edge and does not compare across stacks or non-controls, and holds a button with words and one without to one height', () => {
    const f = buttons(ctl('b', 70, { over: {}, y: 100, w: 60, h: 44 }), ctl('a', 0));
    expect(f.map((x) => x.item)).toEqual(['b']);
    expect(buttons(ctl('a', 0), ctl('b', 70, { over: { stack: 't' }, y: 100, w: 60, h: 44 }))).toEqual([]);
    expect(buttons(ctl('a', 0), ctl('b', 70, { over: { kind: 'text' }, y: 100, w: 60, h: 44 }))).toEqual([]);
    expect(buttons(ctl('a', 0), ctl('b', 70, { over: { stack: undefined }, y: 100, w: 60, h: 44 }))).toEqual([]);
    // an icon button beside a text button shares its height (its text is not compared)
    const mixed = buttons(ctl('a', 0), ctl('b', 70, { over: { font: undefined }, y: 100, w: 60, h: 44 }));
    expect(mixed.map((x) => x.rule)).toEqual(['same-size']);
    expect(buttons(ctl('a', 0), ctl('b', 70, { over: { font: undefined } }))).toEqual([]);
    expect(
      buttons(
        ctl('a', 0, { over: { font: undefined } }),
        ctl('b', 70, { over: { font: undefined }, y: 100, w: 60, h: 44 }),
      ),
    ).toHaveLength(1);
  });

  it('names text of another size, by more than half a pixel, and weight apart by 100 or more', () => {
    expect(buttons(ctl('a', 0), ctl('b', 70, { over: { font: font(14.5) } }))).toEqual([]);
    const f = buttons(ctl('a', 0), ctl('b', 70, { over: { font: font(15) } }));
    expect(f).toHaveLength(1);
    expect(f[0].title).toBe('b has slightly bigger text than a beside it');
    expect(f[0].measured).toBe('text 15px against 14px');
    expect(buttons(ctl('a', 0), ctl('b', 70, { over: { font: font(13) } }))[0].title).toContain('smaller text');
    expect(buttons(ctl('a', 0), ctl('b', 70, { over: { font: font(14, 499) } }))).toEqual([]);
    const bold = buttons(
      ctl('a', 0),
      ctl('b', 70, { over: { font: font(14, 400) } }),
      ctl('c', 140, { over: { font: font(14, 500) } }),
    );
    expect(bold.map((x) => x.title)).toEqual(['c is bolder than b beside it']);
    expect(
      buttons(ctl('a', 0, { over: { font: font(14, 600) } }), ctl('b', 70, { over: { font: font(14, 400) } }))[0].title,
    ).toBe('b is lighter than a beside it');
    expect(
      buttons(ctl('a', 0, { over: { font: font(14, 600) } }), ctl('b', 70, { over: { font: font(14, 400) } }))[0]
        .measured,
    ).toBe('weight 400 against 600');
    // the chosen one of a set (the page's tab) may be bolder or lighter; two chosen may not differ
    expect(buttons(ctl('a', 0, { over: { font: font(14, 600), current: true } }), ctl('b', 70))).toEqual([]);
    expect(buttons(ctl('a', 0), ctl('b', 70, { over: { font: font(14, 600), current: true } }))).toEqual([]);
    expect(
      buttons(
        ctl('a', 0, { over: { font: font(14, 600), current: true } }),
        ctl('b', 70, { over: { font: font(14, 400), current: true } }),
      ),
    ).toHaveLength(1);
    // a different size is reported instead of a different weight, not as well
    expect(buttons(ctl('a', 0), ctl('b', 70, { over: { font: font(16, 700) } }))).toHaveLength(1);
  });
});

const icon = (id: string, x: number, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  key: id,
  kind: 'icon',
  container: 'c',
  box: { x, y: 100, w: 20, h: 20 },
  ...over,
});
const word = (id: string, x: number, w = 40, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  key: id,
  kind: 'text',
  container: 'c',
  box: { x, y: 100, w, h: 20 },
  ...over,
});
const between = (...items: Item[]) => betweenNeighbours(scr(...items));

describe('betweenNeighbours: an icon between two things', () => {
  // left word 0..40, icon, right word: gap to each side set by the icon's x
  it('names an icon nearer one side by more than 1px', () => {
    expect(between(word('L', 0), icon('i', 50), word('R', 80))).toEqual([]);
    expect(between(word('L', 0), icon('i', 50.5), word('R', 80))).toEqual([]);
    const f = between(word('L', 0), icon('i', 52), word('R', 80));
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ rule: 'between-neighbours', item: 'i', other: 'R' });
    expect(f[0].title).toMatch(/^i is not centred between L and R: .*nearer the right one$/);
    expect(f[0].measured).toBe('12px from L, 8px from R (limit 1px)');
    expect(between(word('L', 0), icon('i', 48), word('R', 80))[0].title).toContain('nearer the left one');
  });

  it('needs a neighbour on each side, within 48px, in the same container, that is not a control or a box', () => {
    expect(between(icon('i', 50), word('R', 80))).toEqual([]);
    expect(between(word('L', 0), icon('i', 52))).toEqual([]);
    expect(between(word('L', 0), icon('i', 52), word('R', 80, 40, { container: 'd' }))).toEqual([]);
    expect(between(word('L', 0, 40, { container: 'd' }), icon('i', 52), word('R', 80))).toEqual([]);
    expect(between(word('L', 0, 40, { kind: 'control' }), icon('i', 52), word('R', 80))).toEqual([]);
    expect(between(word('L', 0), icon('i', 52), word('R', 80, 40, { kind: 'control' }))).toEqual([]);
    expect(between(word('L', 0, 40, { kind: 'box' }), icon('i', 52), word('R', 80))).toEqual([]);
    // 48px away is still a neighbour; 49 is not
    expect(between(word('L', 0, 40), icon('i', 40 + 48 - 10), word('R', 40 + 48 + 10 + 38, 40))).toHaveLength(0);
    expect(between(word('L', 0, 40), icon('i', 88), word('R', 88 + 20 + 48, 40))).toEqual([]);
    expect(
      between(word('L', 0, 40), icon('i', 88), word('R', 88 + 20 + 48, 40, { box: { x: 156, y: 100, w: 40, h: 20 } })),
    ).toEqual([]);
    const far = between(word('L', 0, 40), icon('i', 88), word('R', 88 + 20 + 49, 40));
    expect(far).toEqual([]);
  });

  it('skips an icon that belongs to a group of three or more, and only looks at icons', () => {
    const g = (id: string, x: number) => icon(id, x, { group: 'g' });
    const centring = (...items: Item[]) => between(...items).filter((f) => f.title.includes('is not centred'));
    expect(centring(word('L', 0), g('i', 52), word('R', 80), g('j', 200), g('k', 300))).toEqual([]);
    expect(centring(word('L', 0), g('i', 52), word('R', 80), g('j', 200))).toHaveLength(1);
    expect(between(word('L', 0), word('i', 52, 20), word('R', 80))).toEqual([]);
  });

  it('only counts things beside it in its own row, to the half pixel', () => {
    // a word whose row does not overlap the icon's is not beside it
    expect(between(word('L', 0, 40, { box: { x: 0, y: 120, w: 40, h: 20 } }), icon('i', 52), word('R', 80))).toEqual(
      [],
    );
    expect(between(word('L', 0, 40, { box: { x: 0, y: 80, w: 40, h: 20 } }), icon('i', 52), word('R', 80))).toEqual([]);
    expect(between(word('L', 0, 0), icon('i', 52), word('R', 80))).toEqual([]);
    // a word that overlaps the icon by half a pixel or less is still on its left
    expect(between(word('L', 0, 52.5), icon('i', 52), word('R', 80))).toHaveLength(1);
    expect(between(word('L', 0, 52.6), icon('i', 52), word('R', 80))).toEqual([]);
    expect(between(word('L', 0, 40), icon('i', 52), word('R', 71.6, 40))).toHaveLength(1);
    expect(between(word('L', 0, 40), icon('i', 52), word('R', 71.4, 40))).toEqual([]);
  });

  it('picks the nearest word on each side', () => {
    const f = between(word('far', 0, 10), word('L', 20, 20), icon('i', 52), word('R', 80), word('far2', 200, 10));
    expect(f[0].title).toContain('between L and R');
  });
});

const chip = (id: string, x: number, y = 100, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  key: id,
  kind: 'text',
  group: 'g',
  container: 'c',
  box: { x, y, w: 40, h: 20 },
  ...over,
});

describe('betweenNeighbours: an icon that is part of its label', () => {
  it('leaves alone an icon drawn inside its label (a clock before "1 hr"), and names one beside it', () => {
    // a picture 0..40, then a label 52..100 whose first 20px is its icon, then the next label at 112
    const pic = word('pic', 0, 40, { kind: 'image' });
    expect(between(pic, word('L', 52, 48), icon('i', 52), word('R', 112))).toEqual([]);
    expect(between(pic, icon('i', 52), word('R', 112))).toHaveLength(1);
  });
});

describe('betweenNeighbours: the gaps in a row of alike items', () => {
  it('names a gap that is not the usual one, by more than 1px', () => {
    // three chips 8px apart, then one 20px apart: the usual gap is 8
    const f = between(chip('a', 0), chip('b', 48), chip('c', 96), chip('d', 156));
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ rule: 'between-neighbours', item: 'd', other: 'c' });
    expect(f[0].title).toBe(
      'The space before d is more than twice bigger than between the others in its section'.replace(
        'more than twice bigger',
        f[0].title.split(' is ')[1].split(' than ')[0],
      ),
    );
    expect(f[0].measured).toBe('gap 20px, the rest 8px (limit 1px)');
    expect(between(chip('a', 0), chip('b', 48), chip('c', 96), chip('d', 144.9))).toEqual([]);
    expect(between(chip('a', 0), chip('b', 48), chip('c', 96), chip('d', 145.5))).toHaveLength(1);
    expect(between(chip('a', 0), chip('b', 48), chip('c', 96), chip('d', 140))[0].title).toContain('smaller');
  });

  it('leaves alone the links of a sentence, and no other links', () => {
    const sentence = word('s', 0, 300, { box: { x: 0, y: 90, w: 300, h: 40 } });
    const row = (over: Partial<Item>) =>
      [0, 68, 136, 260].map((x, i) => ctl(`l${i}`, x, { over: { inline: true, parent: 's', ...over } }));
    expect(between(sentence, ...row({}))).toEqual([]);
    expect(between(sentence, ...row({ inline: false }))).toHaveLength(1);
    expect(between(sentence, ...row({ parent: undefined }))).toHaveLength(1);
    expect(between({ ...sentence, kind: 'box' }, ...row({}))).toHaveLength(1);
  });

  it('needs three items, and two gaps, in one section, with chips in a row told by their top', () => {
    expect(between(chip('a', 0), chip('b', 48))).toEqual([]);
    // three chips in three rows: no gaps at all
    expect(between(chip('a', 0, 100), chip('b', 48, 140), chip('c', 96, 180))).toEqual([]);
    // two chips in one row and one in another make a single gap
    expect(between(chip('a', 0), chip('b', 48), chip('c', 0, 140))).toEqual([]);
    // rows are told by their rounded top
    expect(between(chip('a', 0, 100.4), chip('b', 48, 100), chip('c', 96, 99.6), chip('d', 156, 100))).toHaveLength(1);
    // an unsorted row is sorted by its left edge
    expect(between(chip('d', 156), chip('b', 48), chip('c', 96), chip('a', 0))).toHaveLength(1);
  });

  it('keeps sections apart by their stack or container, and by their look, and ignores boxes and lone words', () => {
    // two sections of 3 chips each, evenly spaced, with different gaps between sections: no findings
    const a = [chip('a1', 0), chip('a2', 48), chip('a3', 96)];
    const b = [
      chip('b1', 0, 200, { container: 'd' }),
      chip('b2', 50, 200, { container: 'd' }),
      chip('b3', 100, 200, { container: 'd' }),
    ];
    expect(between(...a, ...b)).toEqual([]);
    // a section keyed by its stack comes before its container
    const s = [
      chip('s1', 0, 100, { stack: 'x' }),
      chip('s2', 48, 100, { stack: 'x' }),
      chip('s3', 96, 100, { stack: 'x' }),
      chip('s4', 156, 100, { stack: 'y' }),
    ];
    expect(between(...s)).toEqual([]);
    expect(between(chip('a', 0), chip('b', 48), chip('c', 96), chip('d', 156, 100, { kind: 'box' }))).toEqual([]);
    expect(between(chip('a', 0), chip('b', 48), chip('c', 96), chip('d', 156, 100, { group: undefined }))).toEqual([]);
  });

  it('puts controls of one size in a section, even with no group', () => {
    const c = (id: string, x: number, w = 40): Item => ({
      id,
      label: id,
      key: id,
      kind: 'control',
      container: 'c',
      box: { x, y: 100, w, h: 30 },
    });
    expect(between(c('a', 0), c('b', 48), c('c', 96), c('d', 156))).toHaveLength(1);
    expect(between(c('a', 0), c('b', 48), c('c', 96), c('d', 156, 41))).toEqual([]);
  });
});
