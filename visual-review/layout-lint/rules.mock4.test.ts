import { describe, expect, it } from 'vitest';
import { matchesMock } from './rules.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'text',
  box: { x: 0, y: 0, w: 100, h: 20 },
  ...over,
});
const scr = (...items: Item[]): Screen => ({ width: 402, height: 300, items });
const run = (mock: Item[], build: Item[]) => matchesMock(scr(...mock), scr(...build), true);

// the mock draws one control holding "Players" and "Any"; the build has a button "Players" and its own words
const holder = (over: Partial<Item> = {}) =>
  item('mc', {
    kind: 'control',
    key: 'span:"PlayersAny"',
    label: '"PlayersAny"',
    box: { x: 0, y: 0, w: 200, h: 40 },
    ...over,
  });
const word = (over: Partial<Item> = {}) =>
  item('mt', {
    kind: 'text',
    key: 'span:"Players"',
    label: '"Players"',
    box: { x: 10, y: 10, w: 60, h: 20 },
    ...over,
  });
const button = (over: Partial<Item> = {}) =>
  item('bb', {
    kind: 'control',
    key: 'button:"Players"',
    label: '"Players"',
    box: { x: 0, y: 0, w: 200, h: 40 },
    ...over,
  });
const twin = (over: Partial<Item> = {}) =>
  item('bt', {
    kind: 'text',
    key: 'x:"Players"',
    label: '"Players"',
    box: { x: 10, y: 10, w: 60, h: 20 },
    ...over,
  });

describe('matchesMock: a button the mock draws as a control holding two texts', () => {
  it('pairs the button with the control and its words with the mock words', () => {
    expect(run([holder(), word()], [button(), twin()])).toEqual([]);
  });
  it('shows the old pairing when there is no such holder', () => {
    // a holder that is not a control, one that does not hold the text, or whose words lack the text's
    expect(run([holder({ kind: 'text' }), word()], [button(), twin()]).length).toBeGreaterThan(0);
    expect(
      run([holder({ box: { x: 0, y: 0, w: 200, h: 15 } }), word()], [button(), twin()]).length,
    ).toBeGreaterThan(0);
    expect(run([holder({ label: '"Other"' }), word()], [button(), twin()]).length).toBeGreaterThan(
      0,
    );
    expect(run([word()], [button(), twin()]).length).toBeGreaterThan(0);
  });
  it('lets the holder hold the text to half a pixel, and reads its words without quotes or case', () => {
    const both = (box: Item['box']) => run([holder({ box }), word()], [button({ box }), twin()]);
    expect(both({ x: 10.5, y: 10.5, w: 59, h: 19 })).toEqual([]);
    expect(both({ x: 10.6, y: 10.5, w: 59, h: 19 }).length).toBeGreaterThan(0);
    expect(both({ x: 10.5, y: 10.6, w: 59, h: 19 }).length).toBeGreaterThan(0);
    expect(both({ x: 10.5, y: 10.5, w: 58.9, h: 19 }).length).toBeGreaterThan(0);
    expect(both({ x: 10.5, y: 10.5, w: 59, h: 18.9 }).length).toBeGreaterThan(0);
    expect(run([holder({ label: '"PLAYERS any"' }), word()], [button(), twin()])).toEqual([]);
    expect(run([holder(), word({ label: 'Players' })], [button(), twin()])).toEqual([]);
  });
  it('does not take a holder the build already has a pair for, nor the text itself', () => {
    // the mock's holder is paired already with a button of its own name
    const own = button({ id: 'own', key: 'x:"PlayersAny"', label: '"PlayersAny"' });
    expect(run([holder(), word()], [own, button(), twin()]).map((f) => f.drift)).not.toContain(
      'missing',
    );
  });
  it('wants the build twin to be text with the same name, not already paired', () => {
    // a twin that is paired with the mock text is compared with it: moved 6px, it says so
    const moved = { box: { x: 16, y: 10, w: 60, h: 20 } };
    expect(run([holder(), word()], [button(), twin(moved)]).map((f) => f.item)).toEqual(['bt']);
    // no twin, or one of another kind or name, is not compared (the mock text is inside its holder)
    expect(run([holder(), word()], [button()])).toEqual([]);
    expect(
      run([holder(), word()], [button(), twin({ ...moved, key: 'x:"Other"' })]).map((f) => f.item),
    ).not.toContain('bt');
    expect(
      run([holder(), word()], [button(), twin({ ...moved, key: undefined })]).map((f) => f.item),
    ).not.toContain('bt');
    expect(
      run(
        [holder(), word({ key: 'span:"Players"' })],
        [button(), twin({ ...moved, key: 'x:"Playerz"' })],
      ).map((f) => f.item),
    ).not.toContain('bt');
    // the tag before the name does not matter
    expect(
      run([holder(), word()], [button(), twin({ ...moved, key: 'em:"Players"' })]).map(
        (f) => f.item,
      ),
    ).toEqual(['bt']);
  });
  it('only a control paired with a text does this', () => {
    expect(run([holder(), word({ kind: 'control' })], [button(), twin()]).length).toBeGreaterThan(
      0,
    );
    expect(run([holder(), word()], [button({ kind: 'text' }), twin()]).length).toBeGreaterThan(0);
  });
});
