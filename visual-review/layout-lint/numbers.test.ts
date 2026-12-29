// The design numbers: for each rule a passing piece and a failing one, on measured items.
import { describe, expect, it } from 'vitest';
import {
  bodySize,
  BODY_MIN,
  edgeContrast,
  DROP_SPARE,
  dropWidth,
  FIELD_MIN,
  fieldSize,
  pillWords,
  gapScale,
  GAPS,
  gutter,
  lineLength,
  LINE_FAIL,
  LINE_WARN,
  numberFindings,
  onScale,
  rowAlign,
  wrappedButton,
  wrappedText,
  iconText,
  textColumn,
} from './numbers.ts';
import type { Box, Item, Screen } from './types.ts';

const at = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
const item = (id: string, box: Box, extra: Partial<Item> = {}): Item => ({
  id,
  label: `"${id}"`,
  kind: 'text',
  box,
  ...extra,
});
const screen = (items: Item[], width = 402): Screen => ({ width, height: 800, items });

describe('edge contrast', () => {
  const edge = (ratio: number, what: 'border' | 'fill' = 'border') => ({
    fg: '#444444',
    bg: '#000000',
    ratio,
    what,
  });
  it('passes an edge at 3 to 1 and a piece with no edge to judge', () => {
    expect(edgeContrast(screen([item('f', at(0, 0, 200, 44), { edge: edge(3) })]))).toEqual([]);
    expect(edgeContrast(screen([item('f', at(0, 0, 200, 44))]))).toEqual([]);
  });
  it('flags an edge under 3 to 1, and says which part of it', () => {
    const [f] = edgeContrast(screen([item('f', at(0, 0, 200, 44), { edge: edge(1.4, 'fill') })]));
    expect(f).toMatchObject({ rule: 'edge-contrast', severity: 'fix', item: 'f' });
    expect(f!.measured).toBe('its fill is 1.4 to 1 against the background, at least 3 to 1 is needed');
  });
  it('shows an author-approved exception as deliberate, with its reason', () => {
    const ok = [{ rule: 'edge-contrast' as const, reason: 'Jess approved' }];
    const [f] = edgeContrast(screen([item('f', at(0, 0, 9, 9), { edge: edge(2), ok })]));
    expect(f).toMatchObject({ severity: 'deliberate', reason: 'Jess approved' });
  });
});

describe('line length', () => {
  const run = (chars: number) => lineLength(screen([item('p', at(16, 0, 370, 60), { chars })]));
  it('passes a line under the warning', () => {
    expect(run(LINE_WARN - 1)).toEqual([]);
    expect(lineLength(screen([item('p', at(16, 0, 370, 20))]))).toEqual([]);
  });
  it('warns from 66 up to 80, and fails above 80', () => {
    expect(run(LINE_WARN)[0]).toMatchObject({ rule: 'line-length', severity: 'warning' });
    expect(run(LINE_FAIL)[0]!.severity).toBe('warning');
    const [bad] = run(LINE_FAIL + 1);
    expect(bad).toMatchObject({ severity: 'fix', title: '"p" runs 81 characters on a line' });
    expect(bad!.measured).toBe('81 characters on its longest line, at most 80');
  });
});

describe('body text floor', () => {
  const para = (size: number, extra: Partial<Item> = {}) =>
    item('p', at(16, 0, 300, 60), {
      lines: 3,
      font: { size, weight: 400, family: 'Inter' },
      ...extra,
    });
  it('passes a paragraph at 14px and a one-line caption at 12px', () => {
    expect(bodySize(screen([para(BODY_MIN)]))).toEqual([]);
    expect(bodySize(screen([para(12, { lines: undefined })]))).toEqual([]);
  });
  it('flags a paragraph under 14px', () => {
    const [f] = bodySize(screen([para(12)]));
    expect(f).toMatchObject({ rule: 'body-size', severity: 'fix' });
    expect(f!.measured).toBe('12px over 3 lines, body text is 14px or more');
  });
  it('leaves a heading, a capitals label and a control alone', () => {
    expect(bodySize(screen([para(12, { heading: true })]))).toEqual([]);
    expect(bodySize(screen([para(12, { upper: true })]))).toEqual([]);
    expect(bodySize(screen([para(12, { kind: 'control' })]))).toEqual([]);
  });
});

describe('the spacing scale', () => {
  it.each(GAPS)('accepts a gap of %ipx', (g) => expect(onScale(g)).toBe(true));
  it.each([2.5, 6, 10, 14, 18, 20, 22, 28, 30])('rejects a gap of %ipx', (g) => expect(onScale(g)).toBe(false));
  it.each([32, 40, 48, 64])('accepts %ipx as a break between groups', (g) => expect(onScale(g)).toBe(true));
  it('allows a rounding error of under a pixel', () => {
    expect(onScale(8.5)).toBe(true);
    expect(onScale(9)).toBe(false);
  });

  const col = (gap: number) => [
    item('a', at(16, 0, 200, 20), { parent: 'p' }),
    item('b', at(16, 20 + gap, 200, 20), { parent: 'p' }),
  ];
  it('passes siblings on the scale, touching, and a break too wide to be spacing', () => {
    expect(gapScale(screen(col(12)))).toEqual([]);
    expect(gapScale(screen(col(0)))).toEqual([]);
    expect(gapScale(screen(col(1)))).toEqual([]);
    expect(gapScale(screen(col(90)))).toEqual([]);
  });
  it('flags a gap below one that is off the scale, naming both pieces', () => {
    const [f] = gapScale(screen(col(10)));
    expect(f).toMatchObject({ rule: 'gap-scale', item: 'b', other: 'a', severity: 'fix' });
    expect(f!.title).toBe('"b" sits 10px below "a", which is not on the spacing scale');
    expect(f!.measured).toBe('gap 10px, gaps are 4, 8, 12, 16, 24px, or a multiple of 8 above that');
  });
  it('flags a gap beside it too', () => {
    const row = [item('a', at(16, 0, 100, 40), { parent: 'p' }), item('b', at(126, 0, 100, 40), { parent: 'p' })];
    expect(gapScale(screen(row))[0]!.title).toContain('beside');
  });
  it('judges only siblings, and leaves words inside a line of text alone', () => {
    const apart = [item('a', at(16, 0, 200, 20), { parent: 'p' }), item('b', at(16, 30, 200, 20), { parent: 'q' })];
    expect(gapScale(screen(apart))).toEqual([]);
    const words = [
      item('a', at(16, 0, 60, 20), { parent: 'p', inline: true }),
      item('b', at(79, 0, 60, 20), { parent: 'p', inline: true }),
    ];
    expect(gapScale(screen(words))).toEqual([]);
  });
  it("leaves a gap with another parent's item in it, and judges one with it beside the gap", () => {
    const pair = [item('a', at(16, 0, 200, 20), { parent: 'p' }), item('b', at(16, 57, 200, 20), { parent: 'p' })];
    const inside = item('row', at(16, 28, 200, 17), { parent: 'q' });
    expect(gapScale(screen(pair))).toHaveLength(1);
    expect(gapScale(screen([...pair, inside]))).toEqual([]);
    const aside = item('row', at(300, 28, 50, 17), { parent: 'q' });
    expect(gapScale(screen([...pair, aside]))).toHaveLength(1);
    const touching = item('row', at(16, 20, 200, 37), { parent: 'q' });
    expect(gapScale(screen([...pair, touching]))).toEqual([]);
    const justBefore = item('row', at(16, 56.5, 200, 0.5), { parent: 'q' });
    expect(gapScale(screen([...pair, justBefore]))).toHaveLength(1);
    for (const flag of ['positioned', 'floating', 'buried'] as const) {
      const layer = item('layer', at(16, 28, 200, 17), { parent: 'q', [flag]: true });
      expect(gapScale(screen([...pair, layer]))).toHaveLength(1);
    }
    const laid = item('field', at(16, 28, 200, 17), { parent: 'q', positioned: true, overlaid: true });
    expect(gapScale(screen([...pair, laid]))).toEqual([]);
  });
  it('leaves the free space a layout spreads: along its own axis only', () => {
    const row = [
      item('a', at(16, 0, 100, 40), { parent: 'p', spread: 'x' }),
      item('b', at(160, 0, 100, 40), { parent: 'p', spread: 'x' }),
    ];
    expect(gapScale(screen(row))).toEqual([]);
    const stack = [
      item('a', at(16, 0, 100, 20), { parent: 'p', spread: 'x' }),
      item('b', at(16, 30, 100, 20), { parent: 'p', spread: 'x' }),
    ];
    expect(gapScale(screen(stack))).toHaveLength(1);
    const column = stack.map((i) => ({ ...i, spread: 'y' as const }));
    expect(gapScale(screen(column))).toEqual([]);
  });
  it('leaves a gap when either piece of the pair is spread, and the next pair when it is not', () => {
    const col = (a: Item['spread'], b: Item['spread']) =>
      gapScale(
        screen([
          item('a', at(16, 0, 100, 20), { parent: 'p', spread: a }),
          item('b', at(16, 30, 100, 20), { parent: 'p', spread: b }),
        ]),
      );
    expect(col('y', undefined)).toEqual([]);
    expect(col(undefined, 'y')).toEqual([]);
    expect(col(undefined, undefined)).toHaveLength(1);
    expect(col('x', 'x')).toHaveLength(1);
  });
  it('finds each pair once, whichever is below, and ignores pieces in a menu', () => {
    expect(gapScale(screen(col(10)))).toHaveLength(1);
    const menu = col(10).map((i) => ({ ...i, floating: true }));
    expect(gapScale(screen(menu))).toEqual([]);
  });
  it('measures from the nearest piece, so a column in a grid is judged by its neighbour below', () => {
    const grid = [
      item('a', at(16, 0, 100, 20), { parent: 'p' }),
      item('b', at(16, 28, 100, 20), { parent: 'p' }),
      item('c', at(16, 58, 100, 20), { parent: 'p' }),
    ];
    expect(gapScale(screen(grid)).map((f) => f.item)).toEqual(['c']);
  });
});

describe('field text on a phone', () => {
  const field = (typeSize?: number) => item('f', at(16, 0, 300, 44), { kind: 'control', typeSize });
  it('passes 16px, and a piece that is no field', () => {
    expect(fieldSize(screen([field(FIELD_MIN), field()]))).toEqual([]);
  });
  it('flags a smaller one', () => {
    const [f] = fieldSize(screen([field(14)]));
    expect(f).toMatchObject({ rule: 'field-size', severity: 'fix', item: 'f' });
    expect(f!.measured).toBe("14px, a field's text on a phone is 16px or more");
  });
  it('leaves a wide screen alone, where nothing zooms', () => {
    expect(fieldSize(screen([field(14)], 1470))).toEqual([]);
  });
});

describe('a drop-down as wide as its contents', () => {
  const panel = (width?: number) =>
    item('p', at(16, 0, 288, 120), { drop: width === undefined ? undefined : { width, need: 200 } });
  it('passes one within the spare, and a piece that is no drop-down', () => {
    expect(dropWidth(screen([panel(200 + DROP_SPARE), panel()]))).toEqual([]);
  });
  it('flags a wider one, on a wide screen too', () => {
    const [f] = dropWidth(screen([panel(288)], 1470));
    expect(f).toMatchObject({ rule: 'drop-width', severity: 'fix', item: 'p' });
    expect(f!.measured).toBe('288px wide, its contents and button need 200px');
  });
});

describe('words in a coloured pill', () => {
  it('flags words to one side and passes the rest', () => {
    const found = pillWords(
      screen([item('a', at(16, 0, 200, 32), { pillAside: true }), item('b', at(16, 40, 200, 32))]),
    );
    expect(found).toMatchObject([{ rule: 'pill-words', severity: 'fix', item: 'a' }]);
  });
});

describe('the phone gutter', () => {
  const at16 = (x: number, w = 200, extra: Partial<Item> = {}) => screen([item('t', at(x, 20, w, 20), extra)]);
  it('passes 16px, more, and a band that runs edge to edge', () => {
    expect(gutter(at16(16, 370))).toEqual([]);
    expect(gutter(at16(24))).toEqual([]);
    expect(gutter(at16(0, 402))).toEqual([]);
  });
  it('flags a piece closer than 16px to the left, and to the right', () => {
    const [l] = gutter(at16(12));
    expect(l).toMatchObject({ rule: 'gutter', severity: 'fix' });
    expect(l!.measured).toBe('12px from the left edge of the screen, the gutter is 16px');
    const [r] = gutter(at16(200, 190));
    expect(r!.title).toBe('"t" sits 12px from the right edge, not the 16px gutter');
  });
  it('does not judge a desktop screen, a bar pinned to an edge, a carousel or a menu', () => {
    expect(gutter(screen([item('t', at(4, 0, 200, 20))], 1470))).toEqual([]);
    for (const extra of [{ pinned: 'bottom' as const }, { scrolls: true }, { floating: true }])
      expect(gutter(at16(8, 200, extra))).toEqual([]);
  });
  it('judges a component by the phone it was cut from', () => {
    const part = { ...at16(8), width: 200, viewport: 402 };
    expect(gutter(part)).toHaveLength(1);
  });
  it('leaves an icon alone: its button holds the place', () => {
    expect(gutter(at16(8, 24, { kind: 'icon' }))).toEqual([]);
  });
});

it('runs every number on one screen', () => {
  const s = screen([
    item('a', at(8, 0, 200, 20), { parent: 'p', chars: 90 }),
    item('b', at(16, 30, 200, 20), { parent: 'p' }),
  ]);
  expect(numberFindings(s).map((f) => f.rule)).toEqual(['line-length', 'gap-scale', 'gutter']);
});

describe('the boundaries', () => {
  const sevOf = (extra: Partial<Item>, rule: 'edge-contrast' | 'gutter' | 'body-size') =>
    numberFindings(
      screen([
        item('x', at(8, 0, 100, 20), {
          lines: 2,
          font: { size: 12, weight: 400, family: 'Inter' },
          edge: { fg: '#111111', bg: '#000000', ratio: 1, what: 'border' },
          ...extra,
        }),
      ]),
    )
      .filter((f) => f.rule === rule)
      .map((f) => f.severity);

  it('an exception for another rule does not excuse this one', () => {
    const ok = [{ rule: 'contrast' as const, reason: 'not this one' }];
    expect(sevOf({ ok }, 'edge-contrast')).toEqual(['fix']);
    expect(sevOf({ ok }, 'gutter')).toEqual(['fix']);
    expect(sevOf({ ok }, 'body-size')).toEqual(['fix']);
  });
  it('an exception excuses a warning too, as deliberate', () => {
    const ok = [{ rule: 'line-length' as const, reason: 'a quotation' }];
    const [f] = lineLength(screen([item('p', at(16, 0, 300, 20), { chars: 70, ok })]));
    expect(f).toMatchObject({ severity: 'deliberate', reason: 'a quotation' });
  });
  it('an edge of 2.99 to 1 fails and one of 3 passes', () => {
    const edge = (ratio: number) => ({
      fg: '#111111',
      bg: '#000000',
      ratio,
      what: 'fill' as const,
    });
    expect(edgeContrast(screen([item('f', at(0, 0, 9, 9), { edge: edge(2.99) })]))).toHaveLength(1);
    expect(edgeContrast(screen([item('f', at(0, 0, 9, 9), { edge: edge(3) })]))).toHaveLength(0);
  });
  it('a line is judged from 66 characters, and fails above 80', () => {
    const one = (chars: number) =>
      lineLength(screen([item('p', at(16, 0, 300, 20), { chars })])).map((f) => [f.severity, f.measured]);
    expect(one(65)).toEqual([]);
    expect(one(66)).toEqual([['warning', '66 characters on its longest line, about 65 reads best']]);
    expect(one(80)).toEqual([['warning', '80 characters on its longest line, about 65 reads best']]);
    expect(one(81)).toEqual([['fix', '81 characters on its longest line, at most 80']]);
  });
  it('body text is judged by its size at 13.9px and not at 14px, and needs a font', () => {
    const size = (n: number) =>
      bodySize(screen([item('p', at(16, 0, 300, 60), { lines: 2, font: { size: n, weight: 400, family: 'x' } })]));
    expect(size(13.9)).toHaveLength(1);
    expect(size(14)).toHaveLength(0);
    expect(bodySize(screen([item('p', at(16, 0, 300, 60), { lines: 2 })]))).toEqual([]);
  });
  it('a gap is on the scale to 0.75px either side of a number, and a break is a multiple of 8', () => {
    for (const g of [3.25, 4.75, 7.25, 8.75, 31.25, 32.75, 40.75, 48]) expect(onScale(g)).toBe(true);
    for (const g of [3.24, 4.76, 7.24, 8.76, 20, 28, 31.24, 32.76, 36]) expect(onScale(g)).toBe(false);
  });
  it('a gap is spacing from 2px to 60px', () => {
    const col = (gap: number) => [
      item('a', at(16, 0, 200, 20), { parent: 'p' }),
      item('b', at(16, 20 + gap, 200, 20), { parent: 'p' }),
    ];
    expect(gapScale(screen(col(1.9)))).toHaveLength(0);
    expect(gapScale(screen(col(2)))).toHaveLength(1);
    expect(gapScale(screen(col(60)))).toHaveLength(1);
    expect(gapScale(screen(col(60.1)))).toHaveLength(0);
  });
  it('names the gap to a tenth of a pixel', () => {
    const f = gapScale(
      screen([item('a', at(16, 0, 200, 20), { parent: 'p' }), item('b', at(16, 30.26, 200, 20), { parent: 'p' })]),
    );
    expect(f[0]!.title).toContain('sits 10.3px below');
  });
  it('a sibling follows the one before it when it overlaps by half a pixel, not by more', () => {
    const rows = (second: number) =>
      gapScale(
        screen([
          item('a', at(16, 0, 200, 20), { parent: 'p' }),
          item('b', at(16, second, 200, 10), { parent: 'p' }),
          item('c', at(16, second + 20, 200, 20), { parent: 'p' }),
        ]),
      ).map((f) => [f.item, f.other]);
    // b overlaps a by 0.5: b follows a (touching), and c follows b at 10px: off the scale
    expect(rows(19.5)).toEqual([['c', 'b']]);
    // b overlaps a by 0.6: b is not after a, so c follows a (at 19.4px) as well as b
    expect(rows(19.4)).toEqual([
      ['c', 'a'],
      ['c', 'b'],
    ]);
  });
  it('touching pieces follow each other: the next one is judged from the one it touches', () => {
    const f = gapScale(
      screen([
        item('a', at(16, 0, 200, 20), { parent: 'p' }),
        item('b', at(16, 20, 200, 20), { parent: 'p' }),
        item('c', at(16, 50, 200, 20), { parent: 'p' }),
      ]),
    );
    expect(f.map((x) => [x.item, x.other])).toEqual([['c', 'b']]);
  });
  it('pieces in columns that only touch are not neighbours', () => {
    const f = gapScale(
      screen([
        item('a', at(0, 0, 100, 20), { parent: 'p' }),
        item('b', at(100, 50, 100, 20), { parent: 'p' }),
        item('c', at(150, 50, 100, 20), { parent: 'p' }),
      ]),
    );
    expect(f.map((x) => x.measured)).toEqual([]);
    const apart = gapScale(
      screen([item('a', at(0, 0, 100, 20), { parent: 'p' }), item('b', at(150, 50, 100, 20), { parent: 'p' })]),
    );
    expect(apart).toEqual([]);
  });
  it('two pieces that start together: the first listed is the one it follows', () => {
    const f = gapScale(
      screen([
        item('a', at(16, 0, 200, 20), { parent: 'p' }),
        item('b', at(16, 30, 100, 20), { parent: 'p' }),
        item('c', at(116, 30, 100, 20), { parent: 'p' }),
      ]),
    );
    expect(f.filter((x) => x.other === 'a').map((x) => x.item)).toEqual(['b']);
  });
  it('a nearer sibling beats a farther one, whichever is listed first', () => {
    const f = gapScale(
      screen([
        item('a', at(16, 0, 200, 20), { parent: 'p' }),
        item('far', at(16, 60, 200, 20), { parent: 'p' }),
        item('near', at(16, 30, 200, 20), { parent: 'p' }),
      ]),
    );
    expect(f.map((x) => [x.item, x.other])).toEqual([
      ['near', 'a'],
      ['far', 'near'],
    ]);
  });
  it('a row follows the same way: the nearest start, with a half pixel of overlap allowed', () => {
    const row = (second: number) =>
      gapScale(
        screen([
          item('a', at(16, 0, 100, 40), { parent: 'p' }),
          item('b', at(second, 0, 20, 40), { parent: 'p' }),
          item('c', at(second + 30, 0, 100, 40), { parent: 'p' }),
        ]),
      ).map((x) => [x.item, x.other]);
    expect(row(115.5)).toEqual([['c', 'b']]);
    expect(row(115.4)).toEqual([
      ['c', 'a'],
      ['c', 'b'],
    ]);
  });
  it('a piece in another row is not beside it', () => {
    const f = gapScale(
      screen([item('a', at(16, 0, 100, 20), { parent: 'p' }), item('b', at(130, 20, 100, 20), { parent: 'p' })]),
    );
    expect(f.filter((x) => x.measured.includes('gap 14'))).toEqual([]);
  });
  it('leaves pieces nested in another, buried, or with no parent', () => {
    const col = (extra: Partial<Item>) => [
      item('a', at(16, 0, 200, 20), { parent: 'p' }),
      item('b', at(16, 30, 200, 20), { parent: 'p', ...extra }),
    ];
    expect(gapScale(screen(col({})))).toHaveLength(1);
    expect(gapScale(screen(col({ nested: 'a' })))).toEqual([]);
    expect(gapScale(screen(col({ buried: 3 })))).toEqual([]);
    expect(gapScale(screen(col({ parent: undefined })))).toEqual([]);
    expect(gapScale(screen(col({ inline: true })))).toEqual([]);
    expect(gapScale(screen(col({ positioned: true })))).toEqual([]);
  });
});

describe('the gutter boundaries', () => {
  const near = (x: number, extra: Partial<Item> = {}, wide = 402) =>
    gutter(screen([item('t', at(x, 20, 100, 20), extra)], wide)).map((f) => f.measured);
  it('judges from just past the edge to just short of 16px', () => {
    expect(near(1.5)).toEqual([]);
    expect(near(1.6)).toHaveLength(1);
    expect(near(15.2)).toHaveLength(1);
    expect(near(15.25)).toEqual([]);
  });
  it('judges the right edge the same way', () => {
    const right = (gap: number) => near(402 - gap - 100);
    expect(right(1.5)).toEqual([]);
    expect(right(1.6)).toHaveLength(1);
    expect(right(15.2)).toHaveLength(1);
    expect(right(15.25)).toEqual([]);
  });
  it('a piece close to both edges has a finding for each', () => {
    expect(gutter(screen([item('t', at(8, 20, 386, 20))]))).toHaveLength(2);
  });
  it('judges a phone to 520px and no wider, by the screen it was cut from', () => {
    expect(near(8, {}, 520)).toHaveLength(1);
    expect(near(8, {}, 521)).toEqual([]);
    const part = (viewport: number) => gutter({ ...screen([item('t', at(8, 20, 100, 20))], 200), viewport });
    expect(part(402)).toHaveLength(1);
    expect(part(1470)).toEqual([]);
  });
  it('judges text, controls, pictures and boxes, and each is skipped when it is set aside', () => {
    for (const kind of ['text', 'control', 'image', 'box'] as const) expect(near(8, { kind })).toHaveLength(1);
    expect(near(8, { kind: 'icon' })).toEqual([]);
    for (const set of [
      { pinned: 'top' as const },
      { floating: true },
      { scrolls: true },
      { nested: 'o' },
      { cut: true },
      { buried: 3 },
    ])
      expect(near(8, set)).toEqual([]);
  });
  it('leaves a button with no fill and no border: what is in it is judged on its own', () => {
    const style = (bg: string, border = '') => ({ color: '#fff', bg, border, radius: 0 });
    const plain = style('rgba(0, 0, 0, 0)');
    expect(near(8, { kind: 'control', style: plain })).toEqual([]);
    expect(near(8, { kind: 'control', style: style('transparent') })).toEqual([]);
    expect(near(8, { kind: 'control', style: style('') })).toEqual([]);
    expect(near(8, { kind: 'control', style: style('rgba(0, 0, 0, 0.1)') })).toHaveLength(1);
    expect(near(8, { kind: 'control', style: style('rgb(20, 20, 20)') })).toHaveLength(1);
    expect(near(8, { kind: 'control', style: style('rgba(0, 0, 0, 0)', '1px #fff') })).toHaveLength(1);
    expect(near(8, { kind: 'text', style: plain })).toHaveLength(1);
    const paint = (bg: string, border = '') => ({ bg, border, radius: 0 });
    expect(near(8, { kind: 'box', paint: paint('rgba(0, 0, 0, 0)') })).toEqual([]);
    expect(near(8, { kind: 'box', paint: paint('rgb(9, 9, 9)') })).toHaveLength(1);
    expect(near(8, { kind: 'box', paint: paint('x rgba(9, 9, 9, 0.5)') })).toEqual([]);
    expect(near(8, { kind: 'box', paint: paint('rgba(9, 9, 9, 0.5) x') })).toEqual([]);
    expect(near(8, { kind: 'box', paint: paint('rgba(0, 0, 0, 0)', '1px #fff') })).toHaveLength(1);
    expect(near(8, { kind: 'box', style: plain, paint: paint('rgb(9, 9, 9)') })).toHaveLength(1);
    expect(near(8, { kind: 'box' })).toHaveLength(1);
  });
});

describe('row align', () => {
  const ctl = (id: string, box: Box, extra: Partial<Item> = {}) =>
    item(id, box, { kind: 'control', parent: 'row', ...extra });
  const run = (b: Partial<Item> = {}, y = 0, h = 32) =>
    rowAlign(screen([ctl('field', at(16, 0, 200, 44)), ctl('go', at(224, y, 60, h), b)]));
  it('passes controls on one middle line, within a pixel', () => {
    expect(run({}, 6)).toEqual([]);
    expect(run({}, 0, 44)).toEqual([]);
    expect(run({}, 6.9)).toEqual([]);
  });
  it('flags a control above or below the middle of its neighbour, and says which way', () => {
    expect(run({}, 0)[0]).toMatchObject({
      rule: 'row-align',
      severity: 'fix',
      item: 'go',
      other: 'field',
    });
    expect(run({}, 0)[0]!.title).toBe('"go" sits 6px higher than "field", beside it');
    expect(run({}, 12)[0]!.title).toBe('"go" sits 6px lower than "field", beside it');
    expect(run({}, 0)[0]!.measured).toBe('middles are 6px apart (limit 1px)');
  });
  it('judges at 1px and a little past it', () => {
    expect(run({}, 7.1)).toHaveLength(1);
    expect(run({}, 4.9)).toHaveLength(1);
  });
  it('leaves blocks, other kinds, other rows and set-aside pieces', () => {
    expect(rowAlign(screen([ctl('a', at(16, 0, 200, 120)), ctl('b', at(224, 0, 60, 32))]))).toEqual([]);
    expect(rowAlign(screen([ctl('a', at(16, 0, 200, 64)), ctl('b', at(224, 0, 60, 32))]))).toHaveLength(1);
    expect(rowAlign(screen([ctl('a', at(16, 0, 200, 44)), item('t', at(224, 0, 60, 20), { parent: 'row' })]))).toEqual(
      [],
    );
    expect(rowAlign(screen([ctl('a', at(16, 0, 200, 44)), ctl('b', at(224, 0, 60, 32), { parent: 'other' })]))).toEqual(
      [],
    );
    for (const k of ['inline', 'positioned', 'floating', 'buried'] as const) {
      const flag = k === 'buried' ? 5 : true;
      expect(run({ [k]: flag } as Partial<Item>)).toEqual([]);
    }
    expect(run({ nested: 'x' })).toEqual([]);
    expect(
      rowAlign(screen([ctl('a', at(16, 0, 200, 44)), { ...ctl('b', at(224, 0, 60, 32)), parent: undefined }])),
    ).toEqual([]);
  });
  it('flags two buttons with words that are not one height, and leaves a field or a wordless button', () => {
    const word = (id: string, box: Box) => ctl(id, box, { shown: id });
    const [f] = rowAlign(screen([word('Pause', at(16, 0, 200, 64)), word('Reset', at(224, 16, 80, 32))]));
    expect(f).toMatchObject({ rule: 'row-align', severity: 'fix', item: 'Reset', other: 'Pause' });
    expect(f!.title).toBe('"Reset" is 32px tall beside "Pause", which is 64px');
    expect(f!.measured).toBe('heights are 32px apart (limit 2px): buttons side by side are one height');
    expect(rowAlign(screen([word('A', at(16, 0, 100, 44)), word('B', at(124, 0, 80, 42))]))).toEqual([]);
    expect(rowAlign(screen([word('A', at(16, 0, 100, 44)), word('B', at(124, 0, 80, 41.9))]))).toHaveLength(1);
    expect(rowAlign(screen([ctl('field', at(16, 0, 200, 44)), word('Go', at(224, 6, 60, 32))]))).toEqual([]);
  });
  it('shows an approved exception as deliberate', () => {
    expect(run({ ok: [{ rule: 'row-align', reason: 'Jess approved' }] })[0]).toMatchObject({
      severity: 'deliberate',
      reason: 'Jess approved',
    });
  });
});

describe('text column', () => {
  const words = (w: number, h: number, extra: Partial<Item> = {}) =>
    item('words', at(16, 0, w, h), {
      parent: 'row',
      font: { size: 14, weight: 400, family: 'x' },
      ...extra,
    });
  const btn = (box: Box = at(w0, 0, 80, 32)) => item('btn', box, { kind: 'control', parent: 'row' });
  const w0 = 200;
  it('flags three lines in under 160px with a button beside them', () => {
    const [f] = textColumn(screen([words(150, 60), btn()]));
    expect(f).toMatchObject({ rule: 'text-column', severity: 'fix', item: 'words' });
    expect(f!.title).toBe('"words" is squeezed into a column 150px wide beside a button');
    expect(f!.measured).toBe('150px wide and 60px tall, a column is at least 160px or the button moves below');
  });
  it('passes a wide column, two lines, or no button beside', () => {
    expect(textColumn(screen([words(160, 60), btn(at(200, 0, 80, 32))]))).toEqual([]);
    expect(textColumn(screen([words(150, 50.3), btn()]))).toEqual([]);
    expect(textColumn(screen([words(150, 50.5), btn()]))).toHaveLength(1);
    expect(textColumn(screen([words(150, 60)]))).toEqual([]);
    expect(textColumn(screen([words(150, 60), btn(at(16, 70, 80, 32))]))).toEqual([]);
    expect(textColumn(screen([words(150, 60), { ...btn(), parent: 'other' }]))).toEqual([]);
  });
  it('judges three lines at exactly 1.2 times the type size, and only a control beside it', () => {
    expect(textColumn(screen([words(150, 3 * 14 * 1.2), btn()]))).toHaveLength(1);
    const text2 = item('other', at(200, 0, 80, 32), { parent: 'row' });
    expect(textColumn(screen([words(150, 60), text2]))).toEqual([]);
    // below, touching, and over the words are not beside them
    expect(textColumn(screen([words(150, 60), btn(at(200, 60, 80, 32))]))).toEqual([]);
    expect(textColumn(screen([words(150, 60), btn(at(200, 59, 80, 32))]))).toHaveLength(1);
    expect(textColumn(screen([words(150, 60), btn(at(90, 0, 80, 32))]))).toEqual([]);
    expect(textColumn(screen([words(150, 60), btn(at(200, -32, 80, 32))]))).toEqual([]);
  });
  it('sees a button on the left too, and one just touching', () => {
    expect(textColumn(screen([words(150, 60), btn(at(165.5, 0, 80, 32))]))).toHaveLength(1);
    expect(textColumn(screen([words(150, 60), btn(at(-63.5, 0, 80, 32))]))).toHaveLength(1);
    expect(textColumn(screen([words(150, 60), btn(at(-63.4, 0, 80, 32))]))).toEqual([]);
    expect(textColumn(screen([words(150, 60), btn(at(-70, 0, 80, 32))]))).toHaveLength(1);
    expect(textColumn(screen([words(150, 60), btn(at(165.6, 0, 80, 32))]))).toHaveLength(1);
    expect(textColumn(screen([words(150, 60), btn(at(165.4, 0, 80, 32))]))).toEqual([]);
  });
  it('leaves other kinds, no parent, no font and set-aside pieces', () => {
    expect(textColumn(screen([words(150, 60, { kind: 'box' }), btn()]))).toEqual([]);
    expect(textColumn(screen([words(150, 60, { parent: undefined }), btn()]))).toEqual([]);
    expect(textColumn(screen([words(150, 60, { font: undefined }), btn()]))).toEqual([]);
    for (const k of ['inline', 'positioned', 'floating'] as const)
      expect(textColumn(screen([words(150, 60, { [k]: true }), btn()]))).toEqual([]);
    expect(textColumn(screen([words(150, 60, { buried: 5 }), btn()]))).toEqual([]);
  });
  it('shows an approved exception as deliberate', () => {
    const ok = [{ rule: 'text-column' as const, reason: 'Jess approved' }];
    expect(textColumn(screen([words(150, 60, { ok }), btn()]))[0]).toMatchObject({
      severity: 'deliberate',
    });
  });
});

describe('wrapped button', () => {
  const line = { x: 16, w: 370 };
  const words = (extra: Partial<Item> = {}) => item('words', at(16, 0, 370, 40), { parent: 'row', ...extra });
  const btn = (box: Box, extra: Partial<Item> = {}) =>
    item('try', box, { kind: 'control', parent: 'row', shown: 'Try again', line, ...extra });
  const run = (box: Box, extra: Partial<Item> = {}, others: Item[] = [words()]) =>
    wrappedButton(screen([...others, btn(box, extra)]));
  it('flags a button alone on its line that is narrower than the row, with the shortfall', () => {
    const [f] = run(at(16, 52, 100, 32));
    expect(f).toMatchObject({ rule: 'wrapped-button', severity: 'fix', item: 'try' });
    expect(f!.title).toBe('"try" sits alone on its line and is 100px wide in a row 370px wide');
    expect(f!.measured).toBe('a button that wraps onto its own line fills it (270px short)');
  });
  it('passes one that fills the row, to a pixel', () => {
    expect(run(at(16, 52, 370, 32))).toEqual([]);
    expect(run(at(16, 52, 369.3, 32))).toEqual([]);
    expect(run(at(16, 52, 369.2, 32))).toHaveLength(1);
  });
  it('passes one beside its words, one with nothing above it, and one that is not in a wrapping row', () => {
    expect(run(at(300, 0, 86, 32))).toEqual([]);
    expect(run(at(16, 0, 100, 32), {}, [])).toEqual([]);
    expect(run(at(16, 52, 100, 32), { line: undefined })).toEqual([]);
  });
  it('leaves words, an unworded control and set-aside pieces', () => {
    expect(run(at(16, 52, 100, 32), { shown: undefined })).toEqual([]);
    expect(run(at(16, 52, 100, 32), { kind: 'text' })).toEqual([]);
    for (const extra of [{ inline: true }, { positioned: true }, { floating: true }, { nested: 'x' }, { buried: 1 }])
      expect(run(at(16, 52, 100, 32), extra)).toEqual([]);
  });
  it('counts a neighbour that ends where the button starts as above it, and one that runs into it as beside it', () => {
    expect(run(at(16, 40, 100, 32))).toHaveLength(1);
    expect(run(at(16, 39.5, 100, 32))).toEqual([]);
    expect(run(at(16, 20, 100, 32))).toEqual([]);
  });
  it('is judged at the row width less 0.75px', () => {
    expect(run(at(16, 52, 369.25, 32))).toEqual([]);
    expect(run(at(16, 52, 369.2, 32))).toHaveLength(1);
  });
  it('needs a neighbour of its own row above it, and none of its row beside it', () => {
    const other = item('other', at(16, 0, 370, 40), { parent: 'elsewhere' });
    expect(run(at(16, 52, 100, 32), {}, [other])).toEqual([]);
    expect(run(at(16, 52, 100, 32), {}, [words(), other])).toHaveLength(1);
    const beside = item('beside', at(130, 52, 100, 32), { parent: 'row' });
    expect(run(at(16, 52, 100, 32), {}, [words(), beside])).toEqual([]);
    const below = item('below', at(16, 100, 100, 32), { parent: 'row' });
    expect(run(at(16, 52, 100, 32), {}, [words(), below])).toHaveLength(1);
    const half = item('half', at(130, 60, 100, 32), { parent: 'row' });
    expect(run(at(16, 52, 100, 32), {}, [words(), half])).toEqual([]);
    const strip = item('strip', at(130, 40, 100, 12), { parent: 'row' });
    expect(run(at(16, 52, 100, 32), {}, [words(), strip])).toHaveLength(1);
    const above = item('above', at(130, 30, 100, 32), { parent: 'row' });
    expect(run(at(16, 52, 100, 32), {}, [words(), above])).toEqual([]);
  });
});

describe('wrapped text', () => {
  const line = { x: 16, w: 370 };
  const words = (extra: Partial<Item> = {}) => item('words', at(16, 0, 370, 40), { parent: 'row', line, ...extra });
  const btn = (box: Box, extra: Partial<Item> = {}) => item('try', box, { kind: 'control', parent: 'row', ...extra });
  const run = (w: Partial<Item> = {}, c: Box = at(16, 52, 370, 32), cx: Partial<Item> = {}) =>
    wrappedText(screen([words(w), btn(c, cx)]));
  it('flags words left-aligned above a button on the next line', () => {
    const [f] = run();
    expect(f).toMatchObject({ rule: 'wrapped-text', severity: 'fix', item: 'words' });
    expect(f!.title).toBe('"words" is left-aligned above a button on the next line');
    expect(f!.measured).toBe('words with a button wrapped below them are centred over it');
  });
  it('passes words that are centred, by their own alignment or their box', () => {
    expect(run({ wordsCentred: true })).toEqual([]);
    expect(run({ centres: { x: true, y: false } })).toEqual([]);
    expect(run({ centres: { x: false, y: true } })).toHaveLength(1);
  });
  it('passes a button beside the words or above them, and rows that do not wrap', () => {
    expect(run({}, at(300, 0, 86, 32))).toEqual([]);
    expect(wrappedText(screen([words(), btn(at(16, -40, 370, 32))]))).toEqual([]);
    expect(run({ line: undefined })).toEqual([]);
    expect(run({}, at(16, 52, 370, 32), { parent: 'other' })).toEqual([]);
  });
  it('judges a button that starts where the words end, to a pixel', () => {
    expect(run({}, at(16, 39.25, 370, 32))).toHaveLength(1);
    expect(run({}, at(16, 39.3, 370, 32))).toHaveLength(1);
    expect(run({}, at(16, 39.2, 370, 32))).toEqual([]);
  });
  it('leaves other kinds and set-aside pieces', () => {
    expect(run({ kind: 'control' })).toEqual([]);
    expect(run({}, at(16, 52, 370, 32), { kind: 'text' })).toEqual([]);
    for (const extra of [{ inline: true }, { positioned: true }, { floating: true }, { nested: 'x' }, { buried: 1 }])
      expect(run(extra)).toEqual([]);
  });
});

describe('icon text', () => {
  const icon = (extra: Partial<Item> = {}) =>
    item('icon', at(16, 10, 14, 14), { kind: 'icon', parent: 'row', ...extra });
  const words = (extra: Partial<Item> = {}) =>
    item('words', at(40, 8, 340, 20), { parent: 'row', wordsCentred: true, wordsW: 200, ...extra });
  const run = (i: Partial<Item> = {}, w: Partial<Item> = {}) => iconText(screen([icon(i), words(w)]));
  it('flags an icon left at the edge while its words are centred in a wide box', () => {
    const [f] = run();
    expect(f).toMatchObject({ rule: 'icon-text', severity: 'fix', item: 'icon' });
    expect(f!.title).toBe('"icon" is 80px from "words", which is centred in a wider box');
    expect(f!.measured).toBe('an icon sits within 16px of its words: centre them as one group');
  });
  it('passes an icon next to its words, to a pixel', () => {
    expect(run({}, { wordsW: 340 })).toEqual([]);
    expect(run({}, { wordsW: 326.5 })).toEqual([]);
    expect(run({}, { wordsW: 326.4 })).toHaveLength(1);
  });
  it('passes words that are not centred, other rows, another parent, and icons set aside', () => {
    expect(run({}, { wordsCentred: false })).toEqual([]);
    expect(run({}, { wordsW: undefined })).toEqual([]);
    expect(run({}, { parent: 'other' })).toEqual([]);
    expect(run({ box: at(16, 60, 14, 14) })).toEqual([]);
    expect(run({ box: at(16, 28, 14, 14) })).toEqual([]);
    expect(run({ box: at(16, 27.5, 14, 14) })).toHaveLength(1);
    expect(run({ parent: undefined })).toEqual([]);
    for (const extra of [{ positioned: true }, { floating: true }, { nested: 'x' }, { buried: 1 }])
      expect(run(extra)).toEqual([]);
    expect(iconText(screen([words(), icon({ kind: 'text' })]))).toEqual([]);
    expect(iconText(screen([icon(), words({ kind: 'icon' })]))).toEqual([]);
  });
});

describe('the spacing scale with a sibling in another column', () => {
  const labels = (extra: Item[]) =>
    gapScale(
      screen([
        item('a', at(16, 0, 80, 20), { parent: 'grid' }),
        item('b', at(16, 51, 80, 20), { parent: 'grid' }),
        ...extra,
      ]),
    );
  const side = (y: number, h: number, extra: Partial<Item> = {}) =>
    item('field', at(112, y, 200, h), { kind: 'control', parent: 'grid', ...extra });
  it('flags the gap between two items with nothing in it', () => {
    expect(labels([])).toHaveLength(1);
  });
  it('leaves two labels with a field in the next column across the room between them (a grid row)', () => {
    expect(labels([side(10, 34)])).toEqual([]);
  });
  it('judges the gap when the item is of another parent', () => {
    expect(labels([side(10, 34, { parent: 'other' })])).toHaveLength(1);
  });
  it('takes only an item clear of the second label: one over its width is in its column', () => {
    const run = (o: Box) =>
      gapScale(
        screen([
          item('a', at(16, 0, 40, 20), { parent: 'grid' }),
          item('b', at(16, 51, 184, 20), { parent: 'grid' }),
          item('o', o, { parent: 'grid' }),
        ]),
      );
    expect(run(at(100, 28, 50, 15))).toHaveLength(1);
    expect(run(at(200, 28, 50, 15))).toEqual([]);
    expect(run(at(199.5, 28, 50, 15))).toHaveLength(1);
  });
  it('takes only a column of its own: one that touches the labels edge to edge counts, one that shares width does not', () => {
    expect(labels([item('f', at(96, 10, 100, 34), { parent: 'grid' })])).toEqual([]);
    expect(labels([item('f', at(95, 28, 100, 15), { parent: 'grid' })])).toEqual([]);
  });
  it('judges an item that only just reaches into the room, and one that only touches it', () => {
    expect(labels([side(0, 20.5)])).toHaveLength(1);
    expect(labels([side(0, 20.6)])).toEqual([]);
    expect(labels([side(50.5, 20)])).toHaveLength(1);
    expect(labels([side(50.4, 20)])).toEqual([]);
  });
});
