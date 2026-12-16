// An unedited copy of a page must pair every piece with itself. Two pieces of different tags that
// share a name (a filter's "Players" label and the table's "Players" header) both read `"Players"#1`
// once the tag is dropped, so the header was paired with the label and reported as changed.

import { describe, expect, it } from 'vitest';
import { matchesMock, mockEdits, pairOf } from './rules.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, key: string, y: number): Item => ({
  id,
  label: '"Players"',
  kind: 'text',
  key,
  box: { x: 0, y, w: 80, h: 20 },
  ink: { x: 0, y, w: 60, h: 14 },
  font: { size: 14, weight: 400 } as Item['font'],
});
const label = (y = 0) => item('label', 'span:"Players"#1', y);
const header = (y = 100) => item('header', 'th:"Players"#1', y);
const page = (...items: Item[]): Screen => ({ width: 402, height: 600, items });

describe('pairOf with the same name under two tags', () => {
  it('pairs each piece with the one of its own tag first', () => {
    const mock = [label(), header()];
    expect(pairOf(mock, header())?.id).toBe('header');
    expect(pairOf(mock, label())?.id).toBe('label');
  });

  it('still pairs by name when the mock uses another tag', () => {
    const mock = [item('m', 'div:"Players"#1', 0)];
    expect(pairOf(mock, header())?.id).toBe('m');
  });

  it('finds nothing wrong between a page and an unedited copy of it', () => {
    const build = page(label(), header());
    const mock = page(label(), header());
    expect(matchesMock(mock, build)).toEqual([]);
    const feature = { box: { x: 300, y: 500, w: 50, h: 50 }, name: 'f' };
    expect(mockEdits({ ...mock, features: [feature] }, { ...build }, build)).toEqual([]);
  });

  it('does not pair a piece inside the feature with a same-named piece outside it', () => {
    // the feature is the filter's label: its copy in the mock is inside the feature, so the table header
    // that shares its name (without the tag) is not its pair, and the header is not reported
    const build = page(label(), header());
    const mock = page(label(), header());
    const feature = { box: { x: 0, y: 0, w: 80, h: 20 }, name: 'label' };
    expect(mockEdits({ ...mock, features: [feature] }, { ...build }, build)).toEqual([]);
  });
});
