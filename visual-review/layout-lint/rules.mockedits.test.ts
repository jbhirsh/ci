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
    it('does not flag one below the last piece the mock shows: the mock is a frame of main', () => {
      expect(mockEdits(mock(), withMain(item('Below', 10, 560)))).toEqual([]);
    });
  });
});
