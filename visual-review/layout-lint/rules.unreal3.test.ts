// matchesMock's pairing, ordering and counting, pinned at each edge (mutation testing, ci#250).
// Part of the plain-test set: no browser.

import { describe, expect, it } from 'vitest';
import { matchesMock } from './rules.ts';
import type { Box, Item, Screen } from './types.ts';

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'text',
  box: { x: 0, y: 0, w: 100, h: 20 },
  ...over,
});
const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
const scr = (...items: Item[]): Screen => ({ width: 402, height: 600, items });
const run = (mock: Item[], build: Item[], missing = false) =>
  matchesMock(scr(...mock), scr(...build), missing);
const differs = (fs: ReturnType<typeof run>) => fs.filter((f) => f.drift === 'differs');
const drifts = (fs: ReturnType<typeof run>) => fs.filter((f) => f.drift !== 'differs');

describe('matchesMock: which pair takes the holder, and who is paired twice', () => {
  const holder = item('H', {
    kind: 'control',
    key: 'span:"PlayersAny"',
    label: '"PlayersAny"',
    box: box(0, 10, 200, 40),
  });
  const word = (id: string, x: number) =>
    item(id, { key: 'span:"Players"', label: '"Players"', box: box(x, 15, 50, 20) });
  const button = (id: string, y: number) =>
    item(id, {
      kind: 'control',
      key: 'button:"Players"',
      label: '"Players"',
      box: box(0, y, 200, 40),
    });

  it('gives the holder to the piece highest on the page, and only to one', () => {
    // both words lie in the holder; the build lists the lower button first
    const found = run(
      [holder, word('Ta', 5), word('Tb', 100)],
      [button('Ca', 100), button('Cb', 10)],
    );
    expect(found.map((f) => [f.item, f.other])).toEqual([['Ca', 'Ta']]);
  });

  it('does not give a mock piece that is paired already to a holder', () => {
    const own = item('own', {
      kind: 'control',
      key: 'x:"PlayersAny"',
      label: '"PlayersAny"',
      box: box(0, 10, 200, 40),
    });
    const found = run([holder, word('Ta', 5), word('Tb', 100)], [own, button('Ca', 10)]);
    expect(found.filter((f) => f.item === 'Ca').map((f) => f.other)).toEqual(['Ta']);
  });
});

describe('matchesMock: a button the mock draws as a control holding two texts', () => {
  const holder = (over: Partial<Item> = {}) =>
    item('mc', {
      kind: 'control',
      key: 'span:"PlayersAny"',
      label: '"PlayersAny"',
      box: box(0, 0, 200, 40),
      ...over,
    });
  const word = (id = 'mt', over: Partial<Item> = {}) =>
    item(id, { key: 'span:"Players"', label: '"Players"', box: box(10, 10, 60, 20), ...over });
  const button = (over: Partial<Item> = {}) =>
    item('bb', {
      kind: 'control',
      key: 'button:"Players"',
      label: '"Players"',
      box: box(0, 0, 200, 40),
      ...over,
    });
  const twin = (over: Partial<Item> = {}) =>
    item('bt', { key: 'x:"Players"', label: '"Players"', box: box(10, 10, 60, 20), ...over });
  const moved = { box: box(16, 10, 60, 20) };

  it('compares the twin with the mock text when it is a text of the same name', () => {
    const found = run([holder(), word()], [button(), twin(moved)]);
    expect(differs(found).map((f) => [f.item, f.other])).toEqual([['bt', 'mt']]);
  });

  it('keeps the findings in order of height after the twin joins them', () => {
    const zed = (w: number) => item('Z', { key: 'z#1', label: 'Z', box: box(0, 200, w, 20) });
    const found = run([holder(), word(), zed(100)], [button(), zed(150), twin(moved)]);
    expect(differs(found).map((f) => f.item)).toEqual(['bt', 'Z']);
  });

  it('gives the holder to one pair, never two', () => {
    const upper = item('Cb', {
      kind: 'control',
      key: 'button:"Players"',
      label: '"Players"',
      box: box(0, 0, 200, 40),
    });
    const lower = item('Ca', {
      kind: 'control',
      key: 'button:"Players"',
      label: '"Players"',
      box: box(0, 100, 200, 40),
    });
    const found = run(
      [
        holder(),
        word('Ta', { box: box(5, 15, 50, 20) }),
        word('Tb', { box: box(100, 15, 50, 20) }),
      ],
      [lower, upper],
    );
    expect(found.map((f) => [f.item, f.other])).toEqual([['Ca', 'Ta']]);
  });
});

describe('matchesMock: where a piece is judged from the piece above it', () => {
  // B is 10px higher in the build than in the mock, unless A above it moved by as much
  const bFinding = (build: Box, mock: Box) =>
    run(
      [
        item('A', { key: 'a#1', box: { ...mock, y: 10, h: 20 } }),
        item('B', { key: 'b#1', box: box(100, 40, 100, 20) }),
      ],
      [
        item('A', { key: 'a#1', box: { ...build, y: 0, h: 20 } }),
        item('B', { key: 'b#1', box: box(100, 30, 100, 20) }),
      ],
    ).filter((f) => f.item === 'B').length;
  const over = box(0, 0, 101, 20);
  const touchLeft = box(0, 0, 100, 20);
  const touchRight = box(200, 0, 50, 20);

  it('counts a piece that overlaps B across as above it, and one that only touches it as not', () => {
    expect(bFinding(over, over)).toBe(0);
    expect(bFinding(touchLeft, over)).toBe(1);
    expect(bFinding(touchRight, over)).toBe(1);
    expect(bFinding(box(199, 0, 50, 20), box(199, 0, 50, 20))).toBe(0);
  });

  it('wants the overlap in the mock too', () => {
    expect(bFinding(over, touchLeft)).toBe(1);
    expect(bFinding(over, touchRight)).toBe(1);
  });

  it('does not take a one pixel high piece for the piece above itself', () => {
    const thin = (y: number) => item('X', { key: 'x#1', box: box(0, y, 50, 1) });
    expect(run([thin(30)], [thin(10)]).map((f) => f.title)).toEqual([
      'X sits far higher than in the mock',
    ]);
  });
});

describe('matchesMock: what is painted', () => {
  const font = (over: Partial<NonNullable<Item['font']>> = {}) => ({
    size: 14,
    weight: 400,
    family: 'x',
    ...over,
  });
  const style = (over: Partial<NonNullable<Item['style']>> = {}) => ({
    color: 'rgb(255, 255, 255)',
    bg: '',
    border: '',
    radius: 0,
    ...over,
  });
  const piece = (over: Partial<Item> = {}) =>
    item('P', { key: 'p#1', font: font(), style: style(), ...over });
  const titles = (a: Partial<Item>, b: Partial<Item>) =>
    run([piece(b)], [piece(a)]).map((f) => f.title);

  it('compares letter spacing as a difference, not a sum', () => {
    expect(titles({ font: font({ spacing: 1 }) }, { font: font({ spacing: 1 }) })).toEqual([]);
    expect(titles({ font: font({ spacing: 0.3 }) }, { font: font({ spacing: 0 }) })).toEqual([
      'The letters of P are further apart than in the mock',
    ]);
  });

  it('reads the colour of the words of a control as its text colour', () => {
    const control = { kind: 'control' as const };
    expect(
      titles(
        { ...control, style: style({ color: 'rgb(0, 0, 0)' }) },
        { ...control, style: style() },
      ),
    ).toEqual(["The text colour of P is not the mock's"]);
  });

  it('reads the colour of a text with no font as its text colour', () => {
    expect(
      titles(
        { font: undefined, style: style({ color: 'rgb(0, 0, 0)' }) },
        { font: undefined, style: style() },
      ),
    ).toEqual(["The text colour of P is not the mock's"]);
  });

  it('reads the colour of an icon as the icon colour only, whatever font it carries', () => {
    const icon = { kind: 'icon' as const };
    expect(
      titles({ ...icon, style: style({ color: 'rgb(0, 0, 0)' }) }, { ...icon, style: style() }),
    ).toEqual(["The colour of P is not the mock's"]);
  });

  it('strips a width only from the start of a border', () => {
    expect(
      titles(
        { style: style({ border: ' 1px rgb(255, 0, 0)' }) },
        { style: style({ border: ' 1px rgb(0, 0, 255)' }) },
      ),
    ).toEqual([]);
    expect(
      titles(
        { style: style({ border: '1px rgb(255, 0, 0)' }) },
        { style: style({ border: '1px rgb(0, 0, 255)' }) },
      ),
    ).toEqual(["The border of P is not the mock's"]);
  });

  it('says how a piece that differs several ways looks, for the page', () => {
    const wide = (over: Partial<Item>): Partial<Item> => ({ box: box(0, 0, 200, 30), ...over });
    const look = (a: Partial<Item>, b: Partial<Item> = {}) => {
      const [f] = run([piece(b)], [piece(wide(a))]);
      return f.look;
    };
    expect(look({ font: font({ weight: 600 }) }, { font: font({ weight: 600 }) })).toEqual({
      kind: 'text',
      bold: true,
    });
    expect(look({ font: font({ weight: 700 }) }, { font: font({ weight: 700 }) })).toEqual({
      kind: 'text',
      bold: true,
    });
    expect(look({ font: font({ weight: 599 }) }, { font: font({ weight: 599 }) })).toEqual({
      kind: 'text',
      bold: false,
    });
    expect(look({ font: undefined }, { font: undefined })).toEqual({ kind: 'text', bold: false });
  });
});

describe('matchesMock: what is missing and what is extra', () => {
  const titles = (mock: Item[], build: Item[]) => run(mock, build, true).map((f) => f.title);

  it('counts a named piece by its name, not its words', () => {
    const named = (key: string) => item('S', { explicit: true, key, label: 'Save' });
    expect(titles([named('a#1')], [named('b#1')])).toEqual(
      ['b is in the build but not in the mock', 'a is in the mock but missing from the build']
        .sort()
        .reverse()
        .reverse(),
    );
  });

  it('names a piece without the number at the end of its key, and only there', () => {
    const named = (key: string) => item('S', { explicit: true, key, label: 'Save' });
    expect(titles([named('a#12')], [])).toEqual(['a is in the mock but missing from the build']);
    expect(titles([named('a#1x#2')], [])).toEqual([
      'a#1x is in the mock but missing from the build',
    ]);
  });

  it('does not take a text with "the" inside its words for the page plumbing', () => {
    const door = item('door', { label: '"Open the door"' });
    expect(titles([door], [])).toEqual([
      '"Open the door" is in the mock but missing from the build',
    ]);
    const plumbing = item('flex', { label: 'the inline-flex' });
    expect(titles([plumbing], [])).toEqual([]);
  });

  describe('a piece inside one that has its pair', () => {
    const big = (id: string, b: Box, over: Partial<Item> = {}) =>
      item(id, { key: 'p#1', label: 'P', box: b, ...over });
    const inner = (b: Box) => item('inner', { label: 'Inner', box: b });
    const extras = (mock: Item[], build: Item[]) =>
      run(mock, build, true)
        .filter((f) => f.drift !== 'differs')
        .map((f) => f.title);

    it('is compared with it, to half a pixel at each edge', () => {
      const frame = box(0, 0, 100, 100);
      const under = (b: Box) => extras([big('m', frame), inner(b)], [big('b', frame)]);
      expect(under(box(10, 10, 20, 20))).toEqual([]);
      expect(under(box(-0.5, 10, 20, 20))).toEqual([]);
      expect(under(box(10, -0.5, 20, 20))).toEqual([]);
      expect(under(box(80.5, 10, 20, 20))).toEqual([]);
      expect(under(box(10, 80.5, 20, 20))).toEqual([]);
      expect(under(box(-0.6, 10, 20, 20))).toEqual([
        'Inner is in the mock but missing from the build',
      ]);
      expect(under(box(10, -0.6, 20, 20))).toEqual([
        'Inner is in the mock but missing from the build',
      ]);
      expect(under(box(80.6, 10, 20, 20))).toEqual([
        'Inner is in the mock but missing from the build',
      ]);
      expect(under(box(10, 80.6, 20, 20))).toEqual([
        'Inner is in the mock but missing from the build',
      ]);
    });

    it('is not compared when the piece round it is only in the other screen', () => {
      // the mock's piece covers where the build's extra one lies; the build's own pair is elsewhere
      const found = extras(
        [big('m', box(0, 0, 200, 100))],
        [big('b', box(500, 500, 10, 10)), inner(box(10, 10, 50, 20))],
      );
      expect(found).toEqual(['Inner is in the build but not in the mock']);
    });

    it('is not compared when the piece round it is a component of the page', () => {
      const component = (id: string) => big(id, box(0, 0, 100, 100), { key: 'the component X' });
      expect(extras([component('m'), inner(box(10, 10, 20, 20))], [component('b')])).toEqual([
        'Inner is in the mock but missing from the build',
      ]);
    });

    it('reads a holder with no key as a piece round it, not a component', () => {
      const holder = item('H', {
        kind: 'control',
        label: '"PlayersAny"',
        box: box(0, 0, 200, 40),
      });
      const word = item('mt', {
        key: 'span:"Players"',
        label: '"Players"',
        box: box(10, 10, 60, 20),
      });
      const button = item('bb', {
        kind: 'control',
        key: 'button:"Players"',
        label: '"Players"',
        box: box(0, 0, 200, 40),
      });
      const zed = item('zed', { label: 'Zed', box: box(10, 300, 30, 20) });
      expect(extras([holder, word, zed], [button])).toEqual([
        'Zed is in the mock but missing from the build',
      ]);
    });
  });

  describe('a control that holds other things', () => {
    const control = item('K', { kind: 'control', label: 'Sort', box: box(0, 0, 100, 40) });
    const part = (id: string, b: Box) => item(id, { label: id, box: b });
    const first = part('one', box(10, 10, 20, 20));
    const missing = (...parts: Item[]) =>
      titles([control, ...parts], []).filter((t) => t.startsWith('Sort'));
    const named = ['Sort is in the mock but missing from the build'];

    it('is named by its parts when two are inside it, to half a pixel at each edge', () => {
      expect(missing(first, part('two', box(40, 10, 20, 20)))).toEqual([]);
      expect(missing(first, part('two', box(-0.5, 10, 20, 20)))).toEqual([]);
      expect(missing(first, part('two', box(10, -0.5, 20, 20)))).toEqual([]);
      expect(missing(first, part('two', box(80.5, 10, 20, 20)))).toEqual([]);
      expect(missing(first, part('two', box(10, 20.5, 20, 20)))).toEqual([]);
    });

    it('is counted itself when one of the two is outside it, on any side', () => {
      expect(missing(first, part('two', box(-0.6, 10, 20, 20)))).toEqual(named);
      expect(missing(first, part('two', box(10, -0.6, 20, 20)))).toEqual(named);
      expect(missing(first, part('two', box(80.6, 10, 20, 20)))).toEqual(named);
      expect(missing(first, part('two', box(10, 20.6, 20, 20)))).toEqual(named);
      expect(missing(first, part('two', box(-20, 10, 20, 20)))).toEqual(named);
      expect(missing(first, part('two', box(10, -20, 20, 20)))).toEqual(named);
      expect(missing(first, part('two', box(90, 10, 20, 20)))).toEqual(named);
      expect(missing(first, part('two', box(10, 30, 20, 20)))).toEqual(named);
    });

    it('is named by its parts only when it is a control', () => {
      const text = item('K', { label: 'Sort', box: box(0, 0, 100, 40) });
      expect(
        titles([text, first, part('two', box(40, 10, 20, 20))], []).filter((t) =>
          t.startsWith('Sort'),
        ),
      ).toEqual(named);
    });

    it('is counted itself with one part, or none', () => {
      expect(missing(first)).toEqual(named);
      expect(missing()).toEqual(named);
    });
  });
});

describe('matchesMock: icons are counted by the control they sit in', () => {
  const ctl = (id: string, b: Box, key: string, over: Partial<Item> = {}) =>
    item(id, { kind: 'control', key, label: id, box: b, ...over });
  const icon = (id: string, b: Box) => item(id, { kind: 'icon', label: 'the icon', box: b });
  const gone = (mock: Item[], build: Item[]) => drifts(run(mock, build, true)).map((f) => f.item);
  const frame = box(0, 0, 200, 100);
  // the build's icon is in the lower half, so the two are never taken for one icon
  const far = icon('bi', box(150, 70, 16, 16));

  it('finds the control round an icon to half a pixel at each edge', () => {
    const at = (b: Box) =>
      gone([ctl('m', frame, 'k:"K"'), icon('mi', b)], [ctl('b', frame, 'k:"K"'), far]);
    expect(at(box(-0.5, 0, 16, 16))).toEqual([]);
    expect(at(box(20, -0.5, 16, 16))).toEqual([]);
    expect(at(box(184.5, 0, 16, 16))).toEqual([]);
    expect(at(box(20, 0, 16, 16))).toEqual([]);
    const lower = icon('bi', box(150, 0, 16, 16));
    const atLow = (b: Box) =>
      gone([ctl('m', frame, 'k:"K"'), icon('mi', b)], [ctl('b', frame, 'k:"K"'), lower]);
    expect(atLow(box(20, 84.5, 16, 16))).toEqual([]);
  });

  it('does not find a control an icon lies a little outside, on any side', () => {
    const out = (b: Box) =>
      gone([ctl('m', frame, 'k:"K"'), icon('mi', b)], [ctl('b', frame, 'k:"K"'), far]);
    expect(out(box(-0.6, 0, 16, 16))).toEqual(['mi', 'bi']);
    expect(out(box(20, -0.6, 16, 16))).toEqual(['mi', 'bi']);
    expect(out(box(184.6, 0, 16, 16))).toEqual(['mi', 'bi']);
    const lower = icon('bi', box(150, 0, 16, 16));
    expect(
      gone(
        [ctl('m', frame, 'k:"K"'), icon('mi', box(20, 84.6, 16, 16))],
        [ctl('b', frame, 'k:"K"'), lower],
      ),
    ).toEqual(['mi', 'bi']);
  });

  it('puts an icon with the smallest control round it, whatever order they come in', () => {
    // the mock has the icon in the inner control only; the build has it in both
    const inner = (id: string, y: number) => ctl(id, box(0, y, 100, 50), 'n#1');
    const outer = (id: string, y: number) => ctl(id, box(0, y, 300, 200), 'o#1');
    const mockIcon = icon('mi', box(10, 110, 16, 16));
    const buildIcon = icon('bi', box(10, 10, 16, 16));
    // the inner one first, both starting at the same height
    expect(
      gone(
        [inner('mn', 100), outer('mo', 300), mockIcon],
        [inner('bn', 0), outer('bo', 0), buildIcon],
      ),
    ).toEqual([]);
    // the outer one first
    expect(
      gone(
        [inner('mn', 110), outer('mo', 300), mockIcon],
        [outer('bo', 0), inner('bn', 5), buildIcon],
      ),
    ).toEqual([]);
    // two of one size: the first one
    const same = (id: string, y: number, key: string) => ctl(id, box(0, y, 100, 50), key);
    expect(
      gone(
        [same('mn', 100, 'n#1'), same('mo', 300, 'o#1'), mockIcon],
        [same('bn', 0, 'n#1'), same('bo', 0, 'o#1'), buildIcon],
      ),
    ).toEqual([]);
  });

  it('puts an icon with a control that is not an icon', () => {
    // the mock's icon lies in a paired icon and the control; the build's only in the control
    const pair = (id: string, b: Box) =>
      item(id, { kind: 'icon', key: 'ic#1', label: 'ring', box: b });
    expect(
      gone(
        [ctl('m', frame, 'k:"K"'), pair('mp', box(5, 5, 20, 20)), icon('mi', box(10, 10, 4, 4))],
        [ctl('b', frame, 'k:"K"'), pair('bp', box(150, 5, 20, 20)), icon('bi', box(100, 70, 4, 4))],
      ),
    ).toEqual([]);
  });

  it('takes two icons on one line for one, by their middle', () => {
    const outer = (id: string, y: number) => ctl(id, box(0, y, 200, 100), 'k:"K"');
    // the mock's icon is beside bare words, the build's inside its control
    const mock = (h: number, y: number) => [outer('m', 300), icon('mi', box(150, y, 16, h))];
    const build = (h: number, y: number) => [outer('b', 0), icon('bi', box(150, y, 16, h))];
    expect(gone(mock(16, 0), build(40, 0))).toEqual([]);
    expect(gone(mock(16, 0), build(40, 30))).toEqual(['mi', 'bi']);
  });
});
