// report.ts's rows, as a person reads them: how each way of measuring reads in a line, how rows
// that share a place are numbered together, and what sits "above" an item.

import { describe, expect, it } from 'vitest';
import { printed, rows } from './report.ts';
import { roomText } from './rules.ts';
import type { Box, Finding, Item, Screen } from './types.ts';

const item = (id: string, box: Box, more: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'box',
  box,
  ...more,
});
const screen = (items: Item[], width = 402, height = 800): Screen => ({ width, height, items });
const found = (more: Partial<Finding> & { item: string }): Finding => ({
  rule: 'same-size',
  severity: 'fix',
  title: `${more.item} differs`,
  measured: 'm',
  ...more,
});
const slip = (measured: string) =>
  rows([found({ item: 'a', measured })], screen([]), undefined, 1)[0];

describe('rows: a slip’s measure, short', () => {
  it('names how far the ink is off, in each direction, and nothing for under 0.05px', () => {
    expect(slip('ink centre is 0.5px across and -1.2px down (limit 0.5px)').measured).toBe(
      '1.2px too high, 0.5px too far right',
    );
    expect(slip('ink centre is -2px across and 3px down').measured).toBe(
      '3px too low, 2px too far left',
    );
    expect(slip('ink centre is 0.05px across and 0.05px down').measured).toBe('');
    expect(slip('ink centre is 0.06px across and 0.06px down').measured).toBe(
      '0.06px too low, 0.06px too far right',
    );
    expect(slip('ink centre is -0.06px across and 0px down').measured).toBe('0.06px too far left');
  });

  it('reads only a measure that starts the way the rule writes it', () => {
    expect(slip('so ink centre is 1px across and 1px down').measured).toBe(
      'so ink centre is 1px across and 1px down',
    );
    expect(slip('so 3px on the top side against 9px on the other (padded)').measured).toBe(
      'so 3px on the top side against 9px on the other (padded)',
    );
    expect(slip('so tap area 20 by 18px (at least 44)').measured).toBe(
      'so tap area 20 by 18px (at least 44)',
    );
  });

  it('gives the room round the contents in words, for each side', () => {
    expect(slip(roomText(12, 'top', 19, 'padded')).measured).toBe(
      '12px of room on the top, 19px on the bottom',
    );
    expect(slip(roomText(3.5, 'left', 20, 'padded')).measured).toBe(
      '3.5px of room on the left, 20px on the right',
    );
    expect(slip('-4px on the top side against 9px on the other (padded)').measured).toContain(
      'sticks out 4px',
    );
  });

  it('says how far the content sticks out, by the side it names', () => {
    const above = slip(roomText(-14, 'top', 26, 'padded')).measured;
    expect(above).toContain('sticks out 14px');
    expect(above).toContain('26px of room on the bottom');
    const below = slip(roomText(-14, 'bottom', 26, 'padded')).measured;
    expect(below).toContain('26px of room on the top');
    const left = slip(roomText(-14, 'left', 26, 'padded')).measured;
    expect(left).toContain('26px of room on the right');
    const right = slip(roomText(-14, 'right', 26, 'padded')).measured;
    expect(right).toContain('26px of room on the left');
    expect(above).not.toBe(below);
  });

  it('gives a tap area as its size and what it needs', () => {
    expect(slip('tap area 20.5 by 18px (at least 44)').measured).toBe('20.5×18px, needs 44');
    expect(slip('tap area 120 by 98px (at least 44)').measured).toBe('120×98px, needs 44');
  });

  it('drops the reminders from any other measure, at the end only', () => {
    expect(slip('off by 5px from the middle of the row (limit 2px)').measured).toBe('off by 5px');
    expect(slip('off by 5px (limit 2px)').measured).toBe('off by 5px');
    expect(slip('a from the middle of x\nmore').measured).toBe('a from the middle of x\nmore');
    expect(slip('a from the middle of xyz').measured).toBe('a');
    expect(slip('off (limit 2px) by 5px').measured).toBe('off (limit 2px) by 5px');
  });
});

describe('rows: where a row points, and in what order', () => {
  it('orders rows by the side’s own picture, whichever side each finding is on', () => {
    const build = screen([item('b-low', { x: 0, y: 100, w: 10, h: 10 })]);
    const mock = screen([item('m-high', { x: 0, y: 10, w: 10, h: 10 })]);
    const first = rows(
      [found({ item: 'b-low' }), found({ item: 'm-high', side: 'mock' })],
      build,
      mock,
      5,
    );
    expect(first.map((r) => r.item)).toEqual(['m-high', 'b-low', undefined]);
    const buildHigh = screen([item('b-high', { x: 0, y: 10, w: 10, h: 10 })]);
    const mockLow = screen([item('m-low', { x: 0, y: 100, w: 10, h: 10 })]);
    const second = rows(
      [found({ item: 'm-low', side: 'mock' }), found({ item: 'b-high' })],
      buildHigh,
      mockLow,
      5,
    );
    expect(second.map((r) => r.item)).toEqual(['b-high', 'm-low', undefined]);
  });

  it('puts an item with no place first among its kind', () => {
    const build = screen([item('b', { x: 0, y: 30, w: 10, h: 10 })]);
    const r = rows([found({ item: 'b' }), found({ item: 'gone' })], build, undefined, 5);
    expect(r.map((x) => x.item)).toEqual(['gone', 'b', undefined]);
  });

  it('points a missing piece at the mock, or at where main has it when the mock has none', () => {
    const mock = screen([item('m', { x: 5, y: 6, w: 7, h: 8 })]);
    const at = { x: 1, y: 2, w: 3, h: 4 };
    const [here] = rows([found({ item: 'm', drift: 'missing', at })], screen([]), mock, 1);
    expect(here.mockAt).toEqual({ x: 5, y: 6, w: 7, h: 8 });
    expect(here.buildAt).toBeUndefined();
    const [nowhere] = rows([found({ item: 'x', drift: 'missing', at })], screen([]), mock, 1);
    expect(nowhere.mockAt).toEqual(at);
    expect(nowhere.buildAt).toEqual(at);
    const [onMock] = rows([found({ item: 'x', side: 'mock', at })], screen([]), mock, 1);
    expect(onMock.mockAt).toEqual(at);
    expect(onMock.buildAt).toEqual(at);
  });

  it('points a difference at the build’s text box when the mock’s is the whole box, and the reverse', () => {
    const own = { x: 0, y: 0, w: 100, h: 20 };
    const text = { x: 4, y: 2, w: 60, h: 16 };
    const build = screen([item('b', own, { key: 'k', textBox: text })]);
    const mock = screen([item('m', { x: 0, y: 0, w: 90, h: 20 }, { key: 'k' })]);
    const [row] = rows([found({ item: 'b', drift: 'differs' })], build, mock, 1);
    expect(row.buildAt).toEqual(text);
    expect(row.mockAt).toEqual({ x: 0, y: 0, w: 90, h: 20 });
    const build2 = screen([item('b', own, { key: 'k' })]);
    const mock2 = screen([item('m', own, { key: 'k', textBox: text })]);
    const [row2] = rows([found({ item: 'b', drift: 'differs' })], build2, mock2, 1);
    expect(row2.buildAt).toEqual(own);
    expect(row2.mockAt).toEqual(text);
  });

  it('points a difference with no pair at the build alone, and a no-key item at no pair', () => {
    const build = screen([item('b', { x: 1, y: 2, w: 3, h: 4 }, { key: 'k' })]);
    const mock = screen([item('m', { x: 9, y: 9, w: 9, h: 9 }, { key: 'other' })]);
    const [row] = rows([found({ item: 'b' })], build, mock, 1);
    expect(row.buildAt).toEqual({ x: 1, y: 2, w: 3, h: 4 });
    expect(row.mockAt).toBeUndefined();
    const keyless = screen([item('b', { x: 1, y: 2, w: 3, h: 4 })]);
    const [row2] = rows([found({ item: 'b' })], keyless, mock, 1);
    expect(row2.mockAt).toBeUndefined();
  });

  it('takes the other item of a matches-mock finding from the mock', () => {
    const build = screen([item('b', { x: 0, y: 0, w: 10, h: 10 })]);
    const mock = screen([item('o', { x: 5, y: 5, w: 10, h: 10 })]);
    const [row] = rows([found({ item: 'b', rule: 'matches-mock', other: 'o' })], build, mock, 1);
    expect(row.mockAt).toEqual({ x: 5, y: 5, w: 10, h: 10 });
    expect(row.buildAt).toEqual({ x: 0, y: 0, w: 10, h: 10 });
  });
});

describe('rows: which fields a row carries', () => {
  const build = screen([item('b', { x: 0, y: 0, w: 10, h: 10 })]);
  const mock = screen([item('m', { x: 0, y: 0, w: 10, h: 10 })]);
  const part = (dir: 'higher' | 'lower' | 'wider') => ({ dir, label: dir, amount: '1px' });
  const one = (f: Finding) => rows([f], build, mock, 1)[0];

  it('says "slip" for what is not a difference, and the kind of a difference', () => {
    expect(one(found({ item: 'b' })).kind).toBe('slip');
    expect(one(found({ item: 'b', drift: 'extra' })).kind).toBe('extra');
    expect(one(found({ item: 'b', drift: 'differs' })).kind).toBe('differs');
    expect(one(found({ item: 'm', side: 'mock', drift: 'differs' })).kind).toBe('slip');
  });

  it('measures a slip and not a difference', () => {
    expect('measured' in one(found({ item: 'b' }))).toBe(true);
    expect('measured' in one(found({ item: 'b', drift: 'differs' }))).toBe(false);
  });

  it('carries the colours of a contrast finding, and no key for any other', () => {
    const contrast = { fg: '#000', bg: '#111', fade: 1, ratio: 1.2, need: 4.5, sample: 'Aa' };
    expect(one(found({ item: 'b', contrast })).contrast).toEqual(contrast);
    expect('contrast' in one(found({ item: 'b' }))).toBe(false);
  });

  it('names a difference by what the finding says, only for the build’s own', () => {
    const f = found({
      item: 'b',
      drift: 'differs',
      name: 'Sort',
      parts: [part('wider')],
      area: ['Bar'],
      look: { kind: 'control', bold: true },
    });
    expect(one(f)).toMatchObject({
      name: 'Sort',
      parts: [part('wider')],
      area: ['Bar'],
      look: { kind: 'control', bold: true },
    });
    const slipNamed = one(found({ item: 'b', name: 'Sort', area: ['Bar'] }));
    expect('name' in slipNamed).toBe(false);
    expect('area' in slipNamed).toBe(false);
  });

  it('names a piece of main the mock lacks, and only when the finding has a name', () => {
    const named = one(found({ item: 'x', side: 'mock', drift: 'missing', name: 'Sort' }));
    expect(named.name).toBe('Sort');
    expect('name' in one(found({ item: 'x', side: 'mock', drift: 'missing' }))).toBe(false);
    expect('name' in one(found({ item: 'x', side: 'mock', name: 'Sort' }))).toBe(false);
    expect('parts' in named).toBe(false);
  });

  it('adds what sits above only for a build difference that moves up or down', () => {
    const above = (f: Finding) => 'above' in one(f);
    expect(above(found({ item: 'b', drift: 'differs', parts: [part('higher')] }))).toBe(true);
    expect(above(found({ item: 'b', drift: 'differs', parts: [part('lower')] }))).toBe(true);
    expect(
      above(found({ item: 'b', drift: 'differs', parts: [part('wider'), part('lower')] })),
    ).toBe(true);
    expect(above(found({ item: 'b', drift: 'differs', parts: [part('wider')] }))).toBe(false);
    expect(above(found({ item: 'b', drift: 'differs' }))).toBe(false);
    expect(above(found({ item: 'b', parts: [part('lower')] }))).toBe(false);
    expect(
      above(found({ item: 'm', side: 'mock', drift: 'differs', parts: [part('lower')] })),
    ).toBe(false);
  });

  it('keeps the rule and the item, and marks by severity', () => {
    const r = one(found({ item: 'b', severity: 'warning', rule: 'padded' }));
    expect(r).toMatchObject({ rule: 'padded', item: 'b', mark: 'warning' });
  });
});

describe('rows: what sits above an item', () => {
  /** the item under test, at y 50 and x 100 to 200, with the candidates the case gives */
  const T = item('T', { x: 100, y: 50, w: 100, h: 20 }, { key: 'T' });
  const aboveOf = (candidates: Item[]) => {
    const s = screen([T, ...candidates]);
    const [row] = rows(
      [found({ item: 'T', drift: 'differs', parts: [{ dir: 'lower', label: 'l', amount: '1' }] })],
      s,
      s,
      1,
    );
    return row.above?.build;
  };
  const at = (id: string, box: Partial<Box>, more: Partial<Item> = {}) =>
    item(id, { x: 100, y: 0, w: 100, h: 20, ...box }, more);

  it('is the nearest item that ends above it', () => {
    expect(
      aboveOf([
        at('far', { y: 0, h: 20 }),
        at('near', { y: 25, h: 20 }),
        at('mid', { y: 5, h: 20 }),
      ]),
    ).toEqual({ x: 100, y: 25, w: 100, h: 20 });
  });

  it('judges the nearest by where an item ends, not where it starts', () => {
    expect(aboveOf([at('long', { y: 0, h: 45 }), at('short', { y: 30, h: 10 })])).toEqual({
      x: 100,
      y: 0,
      w: 100,
      h: 45,
    });
    expect(aboveOf([at('short', { y: 30, h: 10 }), at('long', { y: 0, h: 45 })])).toEqual({
      x: 100,
      y: 0,
      w: 100,
      h: 45,
    });
  });

  it('keeps the first of two that end together', () => {
    expect(aboveOf([at('one', { y: 20, h: 25 }), at('two', { y: 25, h: 20 })])).toEqual({
      x: 100,
      y: 20,
      w: 100,
      h: 25,
    });
  });

  it('takes one that ends within a pixel below its top, and not one that ends lower', () => {
    expect(aboveOf([at('touch', { y: 31, h: 20 })])).toEqual({ x: 100, y: 31, w: 100, h: 20 });
    expect(aboveOf([at('overlap', { y: 32, h: 20 })])).toBeUndefined();
    expect(aboveOf([at('inside', { y: 60, h: 20 }), at('far', { y: 0, h: 20 })])).toEqual({
      x: 100,
      y: 0,
      w: 100,
      h: 20,
    });
  });

  it('needs a third of the narrower width in common, and no less', () => {
    expect(aboveOf([at('side', { x: 0, w: 130, y: 0, h: 20 })])).toEqual({
      x: 0,
      y: 0,
      w: 130,
      h: 20,
    });
    expect(aboveOf([at('barely', { x: 0, w: 129, y: 0, h: 20 })])).toBeUndefined();
    expect(aboveOf([at('wide', { x: 70, w: 130, y: 0, h: 20 })])).toEqual({
      x: 70,
      y: 0,
      w: 130,
      h: 20,
    });
    expect(aboveOf([at('apart', { x: 300, w: 100, y: 0, h: 20 })])).toBeUndefined();
  });

  it('measures the overlap against the narrower of the two', () => {
    // 20px in common is over a third of 60 (the narrower), though under a third of 100
    expect(aboveOf([at('small', { x: 180, w: 60, y: 0, h: 20 })])).toEqual({
      x: 180,
      y: 0,
      w: 60,
      h: 20,
    });
    expect(aboveOf([at('inner', { x: 140, w: 30, y: 0, h: 20 })])).toEqual({
      x: 140,
      y: 0,
      w: 30,
      h: 20,
    });
  });

  it('skips a row that spans the page, and an image, and the item itself', () => {
    expect(aboveOf([at('row', { x: 0, w: 441, y: 0, h: 20 })])).toBeUndefined();
    expect(aboveOf([at('row', { x: 0, w: 440, y: 0, h: 20 })])).toEqual({
      x: 0,
      y: 0,
      w: 440,
      h: 20,
    });
    expect(aboveOf([at('picture', { y: 0, h: 20 }, { kind: 'image' })])).toBeUndefined();
    expect(aboveOf([])).toBeUndefined();
  });

  it('has nothing above an item that is not in the screen', () => {
    const s = screen([item('o', { x: 0, y: 0, w: 10, h: 10 })]);
    const [row] = rows(
      [found({ item: 'T', drift: 'differs', parts: [{ dir: 'lower', label: 'l', amount: '1' }] })],
      s,
      s,
      1,
    );
    expect(row.above).toEqual({ mock: undefined, build: undefined });
  });
});

describe('rows: the places rows are grouped in', () => {
  const drift = (id: string, kind: 'missing' | 'extra' | 'differs' = 'differs') =>
    found({ item: id, drift: kind });
  const groups = (items: Item[], findings: Finding[], kind: 'build' | 'mock' = 'build') => {
    const s = screen(items);
    const r = rows(findings, kind === 'build' ? s : screen([]), kind === 'mock' ? s : undefined, 1);
    return r.map((x) => x.group);
  };
  const small = (id: string, y: number, container?: string) =>
    item(id, { x: 10, y, w: 20, h: 20 }, { container });

  it('numbers rows that share a small container together, from 1', () => {
    const items = [
      item('C1', { x: 0, y: 0, w: 200, h: 100 }),
      small('x1', 10, 'C1'),
      small('x2', 60, 'C1'),
      item('C2', { x: 0, y: 300, w: 200, h: 100 }),
      small('y1', 310, 'C2'),
    ];
    expect(groups(items, [drift('x1'), drift('x2'), drift('y1')])).toEqual([1, 1, 2, undefined]);
  });

  it('sees a container two levels up, and stops at a loop', () => {
    const items = [
      item('G', { x: 0, y: 0, w: 200, h: 400 }),
      item('P1', { x: 0, y: 0, w: 100, h: 100 }, { container: 'G' }),
      item('P2', { x: 0, y: 200, w: 100, h: 100 }, { container: 'G' }),
      small('x1', 10, 'P1'),
      small('x2', 210, 'P2'),
    ];
    expect(groups(items, [drift('x1'), drift('x2')])[0]).toBe(1);
    expect(groups(items, [drift('x1'), drift('x2')])[1]).toBe(1);
    const loop = [
      item('A', { x: 0, y: 0, w: 100, h: 100 }, { container: 'B' }),
      item('B', { x: 0, y: 0, w: 100, h: 100 }, { container: 'A' }),
      small('x1', 10, 'A'),
      small('x2', 210, 'B'),
    ];
    expect(groups(loop, [drift('x1'), drift('x2')]).slice(0, 2)).toEqual([1, 1]);
  });

  it('does not group rows of different kinds, and leaves a slip with no group', () => {
    const items = [
      item('C1', { x: 0, y: 0, w: 200, h: 100 }),
      small('x1', 10, 'C1'),
      small('x2', 60, 'C1'),
    ];
    expect(groups(items, [drift('x1', 'differs'), drift('x2', 'extra')])).toEqual([
      1,
      2,
      undefined,
    ]);
    expect(groups(items, [found({ item: 'x1' }), found({ item: 'x2' })])).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(groups(items, [drift('x1', 'extra'), drift('x2', 'extra')])).toEqual([1, 1, undefined]);
  });

  it('judges a missing piece on the mock’s screen', () => {
    const items = [
      item('C1', { x: 0, y: 0, w: 200, h: 100 }),
      small('x1', 10, 'C1'),
      small('x2', 60, 'C1'),
    ];
    expect(groups(items, [drift('x1', 'missing'), drift('x2', 'missing')], 'mock')).toEqual([
      1,
      1,
      undefined,
    ]);
  });

  it('counts a container up to a quarter of the screen as one place, and no more', () => {
    const inside = (w: number, h: number) => [
      item('C', { x: 0, y: 0, w, h }),
      small('x1', 10, 'C'),
      small('x2', 600, 'C'),
    ];
    expect(groups(inside(402, 200), [drift('x1'), drift('x2')]).slice(0, 2)).toEqual([1, 1]);
    expect(groups(inside(402, 201), [drift('x1'), drift('x2')]).slice(0, 2)).toEqual([1, 2]);
    expect(groups(inside(200, 402), [drift('x1'), drift('x2')]).slice(0, 2)).toEqual([1, 1]);
    expect(groups(inside(402, 400), [drift('x1'), drift('x2')]).slice(0, 2)).toEqual([1, 2]);
  });

  it('gives something a quarter of the screen across a place of its own', () => {
    const items = [
      item('C', { x: 0, y: 0, w: 402, h: 400 }),
      item('Big', { x: 0, y: 0, w: 402, h: 201 }, { container: 'C' }),
      small('x1', 10, 'C'),
    ];
    const s = screen(items);
    expect(rows([drift('Big'), drift('x1')], s, undefined, 1).map((r) => r.group)).toEqual([
      1,
      2,
      undefined,
    ]);
  });

  it('keeps an item exactly a quarter of the screen with the ones beside it on a line', () => {
    const items = [
      item('Q', { x: 0, y: 0, w: 1608, h: 50 }),
      item('N', { x: 0, y: 0, w: 20, h: 50 }),
    ];
    expect(groups(items, [drift('Q'), drift('N')]).slice(0, 2)).toEqual([1, 1]);
    const over = [
      item('Q', { x: 0, y: 0, w: 1609, h: 50 }),
      item('N', { x: 0, y: 0, w: 20, h: 50 }),
    ];
    expect(groups(over, [drift('Q'), drift('N')]).slice(0, 2)).toEqual([1, 2]);
  });

  const line = (a: Partial<Box>, b: Partial<Box>) => [
    item('a', { x: 0, y: 0, w: 20, h: 20, ...a }),
    item('b', { x: 100, y: 0, w: 20, h: 20, ...b }),
  ];
  const together = (a: Partial<Box>, b: Partial<Box>) =>
    groups(line(a, b), [drift('a'), drift('b')])[0] ===
    groups(line(a, b), [drift('a'), drift('b')])[1];

  it('groups items on one line of the screen, as a toolbar’s are', () => {
    expect(together({}, {})).toBe(true);
    // 12px in common is exactly 0.6 of a 20px item
    expect(together({ y: 0 }, { y: 8 })).toBe(true);
    expect(together({ y: 0 }, { y: 9 })).toBe(false);
    expect(together({ y: 0, h: 20 }, { y: 15, h: 20 })).toBe(false);
    // the shorter of the two sets the share, and the limit on height
    expect(together({ h: 50 }, { h: 100 })).toBe(true);
    expect(together({ h: 80 }, { h: 80 })).toBe(true);
    expect(together({ h: 81 }, { h: 81 })).toBe(false);
    expect(together({ h: 81 }, { h: 80 })).toBe(true);
  });

  it('takes the shorter item’s share of the shared height, not the taller’s', () => {
    // 50px in common is 0.6 of 50 (the shorter) but under 0.6 of 100 (the taller)
    expect(together({ y: 0, h: 50 }, { y: 0, h: 100 })).toBe(true);
    expect(together({ y: 0, h: 50 }, { y: 0, h: 100 })).toBe(true);
    expect(together({ y: 30, h: 50 }, { y: 0, h: 100 })).toBe(true);
  });

  it('puts rows on different lines in different places, and a lone row alone', () => {
    const items = [
      item('a', { x: 0, y: 0, w: 20, h: 20 }),
      item('b', { x: 0, y: 100, w: 20, h: 20 }),
      item('c', { x: 0, y: 200, w: 20, h: 20 }),
    ];
    expect(groups(items, [drift('a'), drift('b'), drift('c')])).toEqual([1, 2, 3, undefined]);
    expect(groups(items, [drift('c')])).toEqual([1, undefined]);
  });

  it('joins rows through a third: a with b on a line, b with c in a container', () => {
    const items = [
      item('C', { x: 0, y: 300, w: 200, h: 100 }),
      item('a', { x: 0, y: 0, w: 20, h: 20 }),
      item('b', { x: 100, y: 0, w: 20, h: 20 }, { container: 'C' }),
      item('c', { x: 0, y: 320, w: 20, h: 20 }, { container: 'C' }),
    ];
    expect(groups(items, [drift('a'), drift('c'), drift('b')]).slice(0, 3)).toEqual([1, 1, 1]);
  });
});

describe('printed', () => {
  const f = (severity: Finding['severity'], more: Partial<Finding> = {}) =>
    found({ item: 'a', title: 'a is off', measured: '1px', rule: 'centred', severity, ...more });

  it('writes each finding with its mark, rule, numbers and what is asked of the author', () => {
    expect(printed([f('fix'), f('warning'), f('deliberate', { reason: 'optical' })], 20)).toBe(
      [
        'layout lint: 3 of 20 checks',
        '✗ centred: a is off\n    1px\n    Exception? Why?',
        '! centred: a is off\n    1px\n    Exception? Why?',
        '! centred: a is off\n    1px\n    deliberate: optical',
      ].join('\n'),
    );
  });

  it('says a finding is the mock’s, and explains it once however many there are', () => {
    const out = printed([f('fix', { side: 'mock' }), f('fix', { side: 'mock' }), f('fix')], 9);
    expect(out.split('(mock) is a slip in the mock itself')).toHaveLength(2);
    expect(out).toContain('✗ centred (mock): a is off');
    expect(out.endsWith('it fails the pair like any other')).toBe(true);
    expect(printed([f('fix'), f('fix', { side: 'mock' })], 9)).toContain('(mock) is a slip');
    expect(printed([f('fix'), f('fix')], 9)).not.toContain('(mock) is a slip');
    expect(printed([f('fix'), f('fix')], 9).endsWith('Exception? Why?')).toBe(true);
  });
});

describe('rows: a finding from a stressed screen', () => {
  it('points at no box on the picture, even when an item of that name is on it', () => {
    const build = screen([item('t', { x: 10, y: 10, w: 50, h: 20 })]);
    const out = rows([found({ item: 't', rule: 'stress', side: 'build' })], build, undefined, 1);
    expect(out[0].buildAt).toBeUndefined();
    // the same finding from a plain screen does point at it
    const plain = rows([found({ item: 't', side: 'build' })], build, undefined, 1);
    expect(plain[0].buildAt).toEqual({ x: 10, y: 10, w: 50, h: 20 });
  });
});
