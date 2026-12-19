// Rules that only a plain unit test (no browser) checks: what `padded` counts as a card's contents,
// what the component-name rule does with a screen that does not say how many it has, and the
// module's top-level definitions (its small helpers and tables), which Stryker runs only while the
// module loads: each test loads a fresh copy of the module, so the mutant is live while it asserts.

import { describe, expect, it, vi } from 'vitest';
import { lint, padded, touchesFeature } from './rules.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'box',
  box: { x: 0, y: 0, w: 100, h: 40 },
  ...over,
});
const screen = (items: Item[], over: Partial<Screen> = {}): Screen => ({
  width: 402,
  height: 800,
  items,
  ...over,
});
const fresh = async () => {
  vi.resetModules();
  return import('./rules.ts');
};

describe('padded: what counts as the contents of a card', () => {
  const card = item('card', {
    paint: { bg: 'rgb(255, 0, 0)', border: '', radius: 8 },
    box: { x: 0, y: 0, w: 200, h: 100 },
  });
  const words = item('words', {
    kind: 'text',
    container: 'card',
    box: { x: 20, y: 20, w: 100, h: 60 },
  });

  it('is quiet for a card whose words sit well inside it', () => {
    expect(padded(screen([card, words]))).toEqual([]);
  });

  it('counts a control that is its own container, but not a text that is its own container', () => {
    const edge = { x: 2, y: 30, w: 20, h: 10 };
    const text = item('lone', { kind: 'text', container: 'lone', box: edge });
    expect(padded(screen([card, words, text]))).toEqual([]);
    const control = item('lone', { kind: 'control', container: 'lone', box: edge });
    const found = padded(screen([card, words, control]));
    expect(found.map((f) => [f.item, f.title])).toEqual([
      ['card', 'card has no room on its left side'],
    ]);
  });

  it('does not count a control that sits in another container as the card contents', () => {
    const edge = { x: 2, y: 30, w: 20, h: 10 };
    const stray = item('stray', { kind: 'control', container: 'elsewhere', box: edge });
    expect(padded(screen([card, words, stray]))).toEqual([]);
  });
});

describe('the component-name rule needs the screen to say how many components it has', () => {
  const unnamed = item('menu item', { kind: 'text', unnamed: 'menu|x' });

  it('names an unnamed menu when the screen counts its components', () => {
    const found = lint(screen([unnamed], { tops: 1 }));
    expect(found.map((f) => f.title)).toEqual(['menu item is in a menu with no name']);
  });

  it('says nothing when the screen does not count them', () => {
    expect(lint(screen([unnamed]))).toEqual([]);
  });
});

describe('touchesFeature: a piece with no width touches nothing', () => {
  const s = screen([], { features: [{ name: 'menu', box: { x: 0, y: 0, w: 100, h: 100 } }] });

  it('is not in a region it only lies along', () => {
    expect(touchesFeature(s, item('line', { box: { x: 10, y: 10, w: 0, h: 20 } }))).toBe(false);
    expect(touchesFeature(s, item('rule', { box: { x: 10, y: 10, w: 20, h: 0 } }))).toBe(false);
    expect(touchesFeature(s, item('in', { box: { x: 10, y: 10, w: 20, h: 20 } }))).toBe(true);
    // clear of the region on both axes: both overlaps are negative, whose product is not an overlap
    expect(touchesFeature(s, item('far', { box: { x: 300, y: 300, w: 20, h: 20 } }))).toBe(false);
    expect(touchesFeature(s, item('beside', { box: { x: 300, y: 10, w: 20, h: 20 } }))).toBe(false);
    expect(touchesFeature(s, item('below', { box: { x: 10, y: 300, w: 20, h: 20 } }))).toBe(false);
  });
});

describe('the module as it loads', () => {
  const row = item('row', { box: { x: 100, y: 50, w: 200, h: 100 } });

  it('measures the ink against the middle of its box, in words and in numbers', async () => {
    const { centred } = await fresh();
    const ink = { x: 210, y: 90, w: 10, h: 4 };
    const mark = item('icon', {
      kind: 'icon',
      container: 'row',
      centres: { x: true, y: true },
      box: ink,
      ink,
    });
    const [f] = centred(screen([row, mark]));
    expect(f.title).toBe('icon sits far too high and far too far right in row');
    expect(f.measured).toBe(
      'ink centre is 15px across and -8px down from the middle of row (limit 0.5px)',
    );
  });

  it('words how far a side has room, and where a content sticks out', async () => {
    const { roomText, roomShort } = await fresh();
    expect(roomText(1.234, 'top', 5.678, 'r')).toBe(
      '1.23px on the top side against 5.68px on the other (r)',
    );
    expect(roomText(-9, 'top', 29, 'r')).toBe(
      'the content sticks out 9px above the box (the other side has 29px of room; r)',
    );
    expect(roomText(-9, 'bottom', 2, 'r')).toContain('9px below the box');
    expect(roomText(-9, 'left', 2, 'r')).toContain('9px past the box on the left');
    expect(roomText(-9, 'right', 2, 'r')).toContain('9px past the box on the right');
    expect(roomText(-9, 'middle', 2, 'r')).toContain('9px past the middle of the box');
    expect(roomShort(4, 'top', 20)).toBe('4px of room on the top, 20px on the bottom');
    expect(roomShort(4, 'bottom', 20)).toBe('4px of room on the bottom, 20px on the top');
    expect(roomShort(4, 'left', 20)).toBe('4px of room on the left, 20px on the right');
    expect(roomShort(4, 'right', 20)).toBe('4px of room on the right, 20px on the left');
    expect(roomShort(4, 'middle', 20)).toBe('4px of room on the middle, 20px on the other');
    expect(roomShort(-9, 'top', 29)).toBe(
      'sticks out 9px above the box (29px of room on the bottom)',
    );
  });

  it('drops the tag a mock gave an item from its key', async () => {
    const { pairKey } = await fresh();
    expect(pairKey('button:"Save"')).toBe('"Save"');
    expect(pairKey('"Save"')).toBe('"Save"');
  });

  it('names the check of every rule, and the steps of every check', async () => {
    const { CHECK_OF, STEPS } = await fresh();
    expect(Object.keys(CHECK_OF)).toHaveLength(37);
    expect(CHECK_OF.centred).toBe('Centring');
    expect(Object.fromEntries(Object.entries(STEPS).map(([k, v]) => [k, v.length]))).toEqual({
      Centring: 3,
      'Same size': 3,
      Alignment: 3,
      'Text sizes': 3,
      'Tap areas': 3,
      Padding: 3,
      Readable: 3,
      'On screen': 2,
      'Text size and zoom': 3,
      Accessibility: 3,
      Copy: 3,
      Spacing: 3,
      'Motion length': 3,
      'Matches the mock': 4,
    });
  });

  it('counts the checks a screen ran', async () => {
    const { checkCount, checksOf } = await fresh();
    const painted = item('card', { paint: { bg: 'rgb(1, 2, 3)', border: '', radius: 4 } });
    expect(checkCount(screen([painted]))).toBe(2);
    expect(checksOf(screen([painted]))[0].steps).toHaveLength(3);
  });

  it('says a mock edit the way the page reads: main is the reference, the mock the piece under test', async () => {
    const { mockEdits } = await fresh();
    const piece = (id: string, y: number): Item => ({
      id,
      label: id,
      key: `${id}#1`,
      kind: 'text',
      box: { x: 10, y, w: 80, h: 20 },
      font: { size: 14, weight: 400, family: 'SF' },
      style: { color: 'rgb(255, 255, 255)', bg: 'rgba(0, 0, 0, 0)', border: '', radius: 8 },
    });
    const features = [{ name: 'menu', box: { x: 0, y: 300, w: 402, h: 200 } }];
    const base = (title: Item): Screen => ({
      width: 402,
      height: 600,
      features,
      items: [title, piece('Menu', 320)],
    });
    const main = { ...base(piece('Title', 10)), features: undefined };
    const mock = base(piece('Title', 10));
    mock.items[0] = { ...mock.items[0], font: { size: 16, weight: 400, family: 'SF' } };
    const [f] = mockEdits(mock, main);
    expect(f.title).toBe(
      'The text of Title is a bit bigger than in main (outside the feature, where the mock must be main as it is)',
    );
    expect(f.measured).toBe('16px, mock 14px');
    // the sentence read the other way round: the mock is the build, main the mock
    const missing = base(piece('Title', 10));
    missing.items = missing.items.filter((i) => i.id !== 'Title');
    expect(mockEdits(missing, main)[0].title).toBe(
      'Title is in main but missing from the mock (outside the feature, where the mock must be main as it is)',
    );
  });
});
