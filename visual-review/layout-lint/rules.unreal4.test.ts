// mockEdits: which of main's pieces the mock may be missing, and which it may have added, pinned at
// each edge (mutation testing, ci#250). Part of the plain-test set: no browser.

import { describe, expect, it } from 'vitest';
import { mockEdits } from './rules.ts';
import type { Box, Item, Screen } from './types.ts';

const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
const piece = (id: string, b: Box, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  key: `${id}#1`,
  kind: 'text',
  box: b,
  font: { size: 14, weight: 400, family: 'SF' },
  style: { color: 'rgb(255, 255, 255)', bg: 'rgba(0, 0, 0, 0)', border: '', radius: 0 },
  ...over,
});
const region = (b: Box) => ({ name: 'feature', box: b });
const screen = (items: Item[], features?: { name: string; box: Box }[]): Screen => ({
  width: 402,
  height: 600,
  items,
  features,
});
/** What the mock lacks (or has more of) outside its feature, by item and drift. */
const edits = (
  mock: Item[],
  main: Item[],
  features: Box[],
  extra: { build?: Box[]; mainRegions?: Box[] } = {},
) =>
  mockEdits(
    screen(mock, features.map(region)),
    screen(main, extra.mainRegions?.map(region)),
    extra.build ? screen([], extra.build.map(region)) : undefined,
  ).map((f) => [f.item, f.drift]);

// the feature fills the left of the screen, from 200 down to 500; the pieces beside it are x=250
const left = box(0, 200, 200, 300);
const inside = (id = 'F') => piece(id, box(10, 220, 80, 200));
const beside = (id: string, y: number) => piece(id, box(250, y, 80, 20));

describe('mockEdits: the frame the mock shows', () => {
  it('does not call a piece below the frame removed, and does a piece up to its foot', () => {
    // the frame ends where the mock's last piece does (420)
    const main = [inside(), beside('A', 419), beside('B', 420)];
    expect(edits([inside()], main, [left])).toEqual([['A', 'missing']]);
    // a piece that starts further down than the mock's lowest piece starts is below it too
    const small = piece('F', box(10, 380, 80, 40));
    const lower = [small, beside('A', 405), beside('B', 420)];
    expect(edits([small], lower, [box(0, 300, 200, 100)])).toEqual([['A', 'missing']]);
  });
});

describe('mockEdits: how far down main is compared', () => {
  const shown = (y: number) => beside('S', y);

  it('compares a piece up to ten pixels below the last piece the mock shows', () => {
    const main = [shown(290), inside(), beside('P', 300), beside('Q', 301)];
    expect(edits([shown(290), inside()], main, [left])).toEqual([['P', 'missing']]);
  });

  it('compares everything when the mock shows no piece of main outside its feature', () => {
    expect(edits([inside()], [inside(), beside('X', 350)], [left])).toEqual([['X', 'missing']]);
  });

  it('compares what lies above the feature, but not what lies beside it level with its top', () => {
    const main = [shown(10), inside(), beside('A', 190), beside('B', 200), beside('C', 250)];
    expect(edits([shown(10), inside()], main, [left])).toEqual([['A', 'missing']]);
  });

  it('takes the top of the feature from its highest region, the build or the mock', () => {
    const main = [shown(10), inside(), beside('C', 250)];
    expect(edits([shown(10), inside()], main, [left], { build: [box(0, 400, 100, 50)] })).toEqual(
      [],
    );
  });

  it('starts from the first piece when the last it shows is at the top of the screen', () => {
    const top = piece('S', box(250, 0, 80, 20));
    const feature = box(0, 5, 100, 10);
    const main = [top, piece('F', box(10, 8, 20, 4)), beside('U', 11)];
    expect(edits([top, piece('F', box(10, 8, 20, 4))], main, [feature])).toEqual([]);
  });

  it('does not count a piece main has but the mock lacks as one the mock shows', () => {
    const main = [shown(10), inside(), beside('U', 300)];
    expect(edits([shown(10), inside()], main, [left])).toEqual([]);
  });

  it("keeps a piece main has outside the compared range as main's own", () => {
    // the mock's X is main's too, but lies below where main is compared
    const main = [shown(10), inside(), beside('X', 350)];
    expect(edits([shown(10), inside(), beside('X', 350)], main, [left])).toEqual([]);
  });
});

describe('mockEdits: a piece hidden under a new one', () => {
  const header = piece('H', box(250, 100, 80, 20));
  const covers = (over: Box, extra: Partial<Item> = {}) => piece('N', over, extra);

  it('is not removed when a new piece of the feature lies over it', () => {
    const sheet = covers(box(250, 100, 80, 20));
    expect(edits([inside(), sheet], [inside(), header], [box(200, 90, 200, 300)])).toEqual([]);
  });

  it('is removed when what lies over it is a piece main has too', () => {
    const other = piece('T', box(250, 100, 80, 20));
    expect(edits([other], [other, header], [left])).toEqual([['H', 'missing']]);
  });

  it('is removed when what lies over it is in the feature and main has it too', () => {
    const pairedIn = piece('G', box(10, 250, 100, 100));
    const under = piece('H', box(10, 310, 100, 20));
    expect(edits([pairedIn], [pairedIn, under], [box(0, 200, 200, 100)])).toEqual([
      ['H', 'missing'],
    ]);
  });

  it('is removed when what lies over it is new but outside the feature', () => {
    const stray = covers(box(250, 100, 80, 20));
    expect(edits([inside(), stray], [inside(), header], [left])).toEqual([
      ['H', 'missing'],
      ['N', 'extra'],
    ]);
  });
});

describe("mockEdits: which pieces are the mock's to keep as main has them", () => {
  it('does not take a piece in the feature for one outside it because another outside has its name', () => {
    const outsidePiece = piece('A', box(250, 100, 80, 20), { key: 'a:"A"', label: 'X' });
    const insidePiece = piece('B', box(10, 250, 80, 20), { key: 'b:"A"', label: 'X' });
    expect(edits([outsidePiece, insidePiece], [outsidePiece], [left])).toEqual([]);
  });

  it('does not judge a piece of main that the feature covers, whatever regions it names', () => {
    const covered = piece('R', box(10, 230, 80, 20));
    expect(
      edits([inside()], [inside(), covered], [box(300, 200, 50, 50)], { mainRegions: [left] }),
    ).toEqual([]);
  });

  it('does not judge a piece of main whose pair in the mock lies in the feature', () => {
    // main has the row above the feature, the feature pushed it down into it
    const row = piece('R', box(250, 100, 80, 20));
    const pushed = piece('R', box(10, 250, 80, 20));
    expect(edits([pushed], [row], [left])).toEqual([]);
  });
});

describe('mockEdits: where the mock moved a piece main has', () => {
  it("keeps as main's own a piece of main the mock moved into the frame", () => {
    // main has X below the frame, the mock higher up: it is main's, not an extra one
    const found = edits([inside(), beside('X', 100)], [inside(), beside('X', 500)], [left]);
    expect(found).toEqual([]);
  });

  it('does not judge a piece the mock moved outside the feature', () => {
    expect(edits([inside(), beside('X', 120)], [inside(), beside('X', 100)], [left])).toEqual([]);
  });
});

describe('mockEdits: a piece covered by exactly a tenth', () => {
  it('is hidden by a new piece that covers a tenth of it', () => {
    const header = piece('H', box(250, 100, 80, 20));
    const sheet = (h: number) => piece('N', box(250, 100, 80, h));
    const region = [box(250, 90, 80, 12)];
    expect(edits([inside(), sheet(2)], [inside(), header], region)).toEqual([]);
    expect(edits([inside(), sheet(1.9)], [inside(), header], region)).toEqual([['H', 'missing']]);
  });
});

describe('mockEdits: what a finding carries', () => {
  it('says where a missing piece was in main, and nothing of the kind for a piece that differs', () => {
    const main = [piece('T', box(250, 10, 80, 20)), piece('M', box(250, 50, 80, 20))];
    const mock = [
      inside(),
      piece('T', box(250, 10, 80, 20), { font: { size: 18, weight: 400, family: 'SF' } }),
    ];
    const found = mockEdits(screen(mock, [region(left)]), screen(main));
    expect(found.map((f) => [f.item, f.drift])).toEqual([
      ['T', 'differs'],
      ['M', 'missing'],
    ]);
    expect(found[0]).not.toHaveProperty('at');
    expect(found[1].at).toEqual(box(250, 50, 80, 20));
  });
});
