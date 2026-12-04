// mockEdits: the mock is main with only the feature changed, so outside the feature's regions it must be main as it is.
import { describe, expect, it } from 'vitest';
import { findingsOf, mockEdits } from './rules.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, x: number, y: number, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  key: `${id}#1`,
  kind: 'text',
  box: { x, y, w: 80, h: 20 },
  font: { size: 14, weight: 400, family: 'SF' },
  style: { color: 'rgb(255, 255, 255)', bg: 'rgba(0, 0, 0, 0)', border: '', radius: 8 },
  ...over,
});
/** A screen with the feature in its lower half: the title sits above it, the menu in it. */
const screen = (title: Partial<Item> = {}, menu: Partial<Item> = {}): Screen => ({
  width: 402,
  height: 600,
  features: [{ name: 'menu', box: { x: 0, y: 300, w: 402, h: 200 } }],
  items: [item('Title', 10, 10, title), item('Menu', 10, 320, menu)],
});

describe('mockEdits', () => {
  it('passes a mock that is main outside the feature, whatever it changes inside it', () => {
    expect(mockEdits(screen(), screen({}, { box: { x: 40, y: 340, w: 120, h: 30 } }))).toEqual([]);
  });

  it('does not judge a piece outside the feature moved or resized: the feature reflows what lies round it', () => {
    const main = { ...screen(), features: undefined };
    expect(mockEdits(screen({ box: { x: 10, y: 24, w: 90, h: 40 } }), main)).toEqual([]);
  });

  it('flags a piece outside the feature whose text size the mock changed', () => {
    const main = { ...screen(), features: undefined };
    const found = mockEdits(screen({ font: { size: 16, weight: 400, family: 'SF' } }), main);
    expect(found.map((f) => f.rule)).toEqual(['mock-edit']);
  });

  it('flags a piece the mock added outside the feature, and not one it removed inside it', () => {
    const main = { ...screen(), features: undefined };
    const mock = screen();
    mock.items.push(item('Extra', 10, 100));
    expect(mockEdits(mock, main).map((f) => f.item)).toEqual(['Extra']);
    const inside = screen();
    inside.items = inside.items.filter((i) => i.id !== 'Menu');
    expect(mockEdits(inside, main)).toEqual([]);
  });

  it('flags a piece main has outside the feature that the mock removed, and says it is main that has it', () => {
    const main = { ...screen(), features: undefined };
    const mock = screen();
    mock.items = mock.items.filter((i) => i.id !== 'Title');
    const f = mockEdits(mock, main);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ rule: 'mock-edit', drift: 'missing' });
    expect(f[0].title).toMatch(/main.*missing from the mock/);
  });

  it('does not call a piece removed when a new piece of the feature covers a tenth of it, but does when it covers less', () => {
    const base = { ...screen(), features: undefined };
    base.items.push(item('Header', 10, 540), item('Footer', 10, 580));
    // an open menu (not in main) that reaches 3.5px into the 20px header: it is hidden by it, not removed
    const covered = screen();
    covered.items = covered.items.filter((i) => i.id !== 'Menu');
    covered.items.push(
      item('Sheet', 0, 320, { box: { x: 0, y: 320, w: 402, h: 223.5 } }),
      item('Footer', 10, 580),
    );
    expect(mockEdits(covered, base)).toEqual([]);
    // the same menu 1px into it covers a twentieth, so the header is missing from the mock
    const barely = screen();
    barely.items = barely.items.filter((i) => i.id !== 'Menu');
    barely.items.push(
      item('Sheet', 0, 320, { box: { x: 0, y: 320, w: 402, h: 221 } }),
      item('Footer', 10, 580),
    );
    expect(mockEdits(barely, base).map((f) => [f.item, f.drift])).toEqual([['Header', 'missing']]);
  });

  it('holds a row main names as its feature region to main when the mock keeps it outside its own region', () => {
    // main's region is the whole row (the feature edits one cell of it); the mock's is the cell alone
    const row = (extra: Partial<Item> = {}) => item('Name', 10, 120, extra);
    const main: Screen = {
      ...screen(),
      features: [{ name: 'row', box: { x: 0, y: 100, w: 402, h: 60 } }],
      items: [row()],
    };
    const keeps: Screen = { ...screen(), items: [row({ box: { x: 10, y: 520, w: 80, h: 20 } })] };
    // a name main's row region covers, kept by the mock: neither extra nor missing
    expect(mockEdits(keeps, main)).toEqual([]);
    // the same name with a text size the mock changed is flagged, the row region notwithstanding
    const edited: Screen = {
      ...screen(),
      items: [
        row({
          box: { x: 10, y: 520, w: 80, h: 20 },
          font: { size: 18, weight: 400, family: 'SF' },
        }),
      ],
    };
    expect(mockEdits(edited, main).map((f) => f.rule)).toEqual(['mock-edit']);
  });

  it('does not call a row main has outside the feature removed when the feature pushed it into its region', () => {
    const main = { ...screen(), features: undefined, items: [item('Azul', 10, 120)] };
    const pushed: Screen = { ...screen(), items: [item('Azul', 10, 340)] };
    expect(mockEdits(pushed, main)).toEqual([]);
    // the row gone from the mock altogether is still missing
    const gone: Screen = { ...screen(), items: [item('Other', 10, 560)] };
    expect(mockEdits(gone, main).map((f) => f.drift)).toContain('missing');
  });

  it('counts a tile the frame cuts off as inside the region it hangs from, and one mostly on screen below it as outside', () => {
    const main = {
      ...screen(),
      features: undefined,
      items: [
        item('Chip', 10, 20, {
          style: { color: 'rgb(255, 255, 255)', bg: 'rgb(36, 36, 40)', border: '', radius: 20 },
        }),
      ],
    };
    const square = { color: 'rgb(255, 255, 255)', bg: 'rgb(42, 42, 46)', border: '', radius: 8 };
    // the region ends at the frame (600); the tile starts 10px above it and runs 40px past it
    const cut: Screen = {
      ...screen(),
      features: [{ name: 'cell', box: { x: 0, y: 500, w: 402, h: 100 } }],
      items: [item('Chip', 10, 590, { box: { x: 10, y: 590, w: 80, h: 50 }, style: square })],
    };
    expect(mockEdits(cut, main)).toEqual([]);
    // the same tile 40px above the frame's edge, half out of the region: it is the page's, and its corners differ
    const onScreen: Screen = {
      ...screen(),
      features: [{ name: 'cell', box: { x: 0, y: 500, w: 402, h: 50 } }],
      items: [item('Chip', 10, 540, { box: { x: 10, y: 540, w: 80, h: 50 }, style: square })],
    };
    expect(mockEdits(onScreen, main).map((f) => f.rule)).toEqual(['mock-edit']);
  });

  it('words the finding about the mock and main, never the build', () => {
    const main = { ...screen(), features: undefined };
    const mock = screen();
    mock.items.push(item('Extra', 10, 100));
    const f = mockEdits(mock, main)[0];
    expect(f.title).toMatch(/Extra/);
    expect(f.title + f.measured).not.toMatch(/\bthe build\b/);
  });

  it('judges nothing when the mock marks no feature (the whole page is then the feature)', () => {
    const mock = { ...screen({ box: { x: 10, y: 24, w: 80, h: 20 } }), features: undefined };
    expect(mockEdits(mock, { ...screen(), features: undefined })).toEqual([]);
  });

  it("is part of a state's findings only when main was captured", () => {
    const main = { ...screen(), features: undefined };
    const mock = screen({ font: { size: 16, weight: 400, family: 'SF' } });
    const without = findingsOf(screen(), mock, undefined, true);
    const withMain = findingsOf(screen(), mock, undefined, true, main);
    expect(withMain.filter((f) => f.rule === 'mock-edit')).toHaveLength(1);
    expect(without.filter((f) => f.rule === 'mock-edit')).toHaveLength(0);
  });

  describe("main's own pieces the mock does not show", () => {
    const mock = () => screen();
    const withMain = (extra: Item, regions?: Screen['features']): Screen => ({
      ...screen(),
      features: regions,
      items: [...screen().items, extra],
    });
    it('flags a piece of main outside the feature that the mock lacks', () => {
      const found = mockEdits(mock(), withMain(item('Bar', 10, 100)));
      expect(found.map((f) => f.rule)).toEqual(['mock-edit']);
    });
    it("does not flag one inside main's own feature region (the bar the feature redraws)", () => {
      const regions = [{ name: 'bar', box: { x: 0, y: 90, w: 402, h: 40 } }];
      expect(mockEdits(mock(), withMain(item('Bar', 10, 100), regions))).toEqual([]);
    });
    it('does not flag one the mock hides under the feature (inside its regions)', () => {
      expect(mockEdits(mock(), withMain(item('Behind', 10, 330)))).toEqual([]);
    });
    it('still flags one above the feature after the last piece the mock shows', () => {
      const m = screen();
      m.items = [m.items[1]];
      const found = mockEdits(m, withMain(item('Bar', 10, 100)));
      expect(found.map((f) => f.item)).toContain('Bar');
    });
    it('does not flag one below the last piece the mock shows: the mock is a frame of main', () => {
      expect(mockEdits(mock(), withMain(item('Below', 10, 560)))).toEqual([]);
    });
  });
});
