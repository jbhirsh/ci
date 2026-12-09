// report.ts: the cases the other report tests leave open, each a way an item may be missing from a
// screen, a finding may be read on the wrong picture, or a measure may only look like one the rules write.

import { describe, expect, it } from 'vitest';
import { rows } from './report.ts';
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
const drift = (id: string, kind: 'missing' | 'extra' | 'differs' = 'differs') =>
  found({ item: id, drift: kind });
const at = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });

describe('rows: a measure that only contains what a rule writes', () => {
  const measured = (m: string) =>
    rows([found({ item: 'a', measured: m })], screen([]), undefined, 1)[0].measured;
  const sticks = 'the content sticks out 14px above the box (the other side has 26px of room';

  it('reads the sticking-out measure only from its start', () => {
    expect(measured(sticks)).not.toBe(measured(`see: ${sticks}`));
    expect(measured(`see: ${sticks}`)).toBe(`see: ${sticks}`);
  });
});

describe('rows: grouping with items the screen does not hold', () => {
  const group = (items: Item[], findings: Finding[], mock?: Screen) =>
    rows(findings, screen(items), mock, 1).map((r) => r.group);
  const near = [
    item('C', at(0, 0, 200, 100)),
    item('x1', at(10, 10, 20, 20), { container: 'C' }),
    item('x2', at(10, 60, 20, 20), { container: 'C' }),
  ];

  it('groups nothing it cannot find, and does not fail on it', () => {
    expect(group(near, [drift('ghost1'), drift('ghost2')])).toEqual([1, 2, undefined]);
    expect(group(near, [drift('x1'), drift('ghost')])).toEqual([1, 2, undefined]);
    expect(group(near, [drift('ghost'), drift('x1')])).toEqual([1, 2, undefined]);
    expect(group(near, [drift('ghost'), drift('x1')])).toHaveLength(3);
  });

  it('judges missing pieces on a mock that does not exist as no group, and fails on nothing', () => {
    expect(group(near, [drift('x1', 'missing'), drift('x2', 'missing')])).toEqual([
      1,
      2,
      undefined,
    ]);
  });

  it('puts two pieces on one line, with no container, in one group, whichever lacks a box', () => {
    const line = [item('p', at(0, 0, 50, 20)), item('q', at(100, 2, 50, 20))];
    expect(group(line, [drift('p'), drift('q')])).toEqual([1, 1, undefined]);
    expect(group(line, [drift('p'), drift('ghost')])).toEqual([1, 2, undefined]);
    expect(group(line, [drift('ghost'), drift('q')])).toEqual([1, 2, undefined]);
  });
});

describe('rows: which picture a finding is read on', () => {
  const both = (y: number) => item('x', at(0, y, 10, 10));
  const build = screen([both(0), item('y', at(0, 50, 10, 10))]);
  const mock = screen([both(100)]);

  it('orders by the mock’s picture for a finding of the mock’s, whichever comes first', () => {
    const onMock = found({ item: 'x', side: 'mock' });
    const onBuild = found({ item: 'y' });
    expect(rows([onMock, onBuild], build, mock, 1).map((r) => r.item)).toEqual([
      'y',
      'x',
      undefined,
    ]);
    expect(rows([onBuild, onMock], build, mock, 1).map((r) => r.item)).toEqual([
      'y',
      'x',
      undefined,
    ]);
  });

  it('points a finding of the mock’s at the mock’s box, and a missing piece too', () => {
    const [mine] = rows([found({ item: 'x', side: 'mock' })], build, mock, 1);
    expect(mine.mockAt).toEqual(at(0, 100, 10, 10));
    expect(mine.buildAt).toBeUndefined();
    const [gone] = rows([drift('x', 'missing')], build, mock, 1);
    expect(gone.mockAt).toEqual(at(0, 100, 10, 10));
    expect(gone.buildAt).toBeUndefined();
    const [extra] = rows([drift('x', 'extra')], build, mock, 1);
    expect(extra.buildAt).toEqual(at(0, 0, 10, 10));
  });
});

describe('rows: what sits above an item', () => {
  it('is never the item itself, however thin it is', () => {
    const thin = item('t', at(0, 100, 100, 0.5));
    const [row] = rows(
      [
        found({
          item: 't',
          drift: 'differs',
          parts: [{ dir: 'lower', label: 'lower', amount: '3px' }],
        }),
      ],
      screen([thin]),
      screen([thin]),
      1,
    );
    expect(row.above).toEqual({ mock: undefined, build: undefined });
  });
});
