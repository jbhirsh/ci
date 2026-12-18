import { describe, expect, it } from 'vitest';
import { checkCount, checksOf, findingsOf, mockEdits, STEPS } from './rules.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'box',
  box: { x: 0, y: 0, w: 100, h: 40 },
  ...over,
});
const scr = (items: Item[], over: Partial<Screen> = {}): Screen => ({
  width: 402,
  height: 800,
  items,
  ...over,
});
const counts = (s: Screen, within?: Box, only?: string) =>
  Object.fromEntries(checksOf(s, within, only).map((c) => [c.label, c.n]));
type Box = { x: number; y: number; w: number; h: number };

describe('checksOf', () => {
  const font = { size: 14, weight: 400, family: 'f' };
  const items = [
    item('c1', {
      kind: 'text',
      ink: { x: 0, y: 0, w: 1, h: 1 },
      centres: { x: true, y: true },
      container: 'k',
      font,
      group: 'g',
      stack: 's',
    }),
    item('c2', {
      kind: 'control',
      ink: { x: 0, y: 0, w: 1, h: 1 },
      centres: { x: true, y: true },
      container: 'k',
      font,
      group: 'g',
      stack: 's',
    }),
    item('c3', { kind: 'control', group: 'g', stack: 's' }),
    item('p', { kind: 'box', paint: { bg: 'rgb(1,1,1)', border: '', radius: 4 } }),
    item('q', { kind: 'box' }),
    item('lone', { kind: 'text', group: 'h' }),
  ];
  it('lists each kind of check with how many ran', () => {
    const c = checksOf(scr(items));
    expect(c.map((x) => x.label)).toEqual([
      'Centring',
      'Same size',
      'Alignment',
      'Text sizes',
      'Tap areas',
      'Padding',
      'On screen',
      'Accessibility',
      'Copy',
      'Motion length',
    ]);
    expect(Object.fromEntries(c.map((x) => [x.label, x.n]))).toEqual({
      Centring: 2,
      'Same size': 6,
      Alignment: 6,
      'Text sizes': 2,
      'Tap areas': 2,
      Padding: 1,
      'On screen': 6,
      Accessibility: 0,
      Copy: 2,
      'Motion length': 0,
    });
    for (const x of c) {
      expect(x.steps).toBe(STEPS[x.label]);
      expect(x.what.length).toBeGreaterThan(40);
    }
    expect(c[0].what).toBe(
      'Icons, labels and numbers are measured on their drawn pixels, not their box, and must sit within half a pixel of the middle of their button or row.',
    );
    expect(checkCount(scr(items))).toBe(2 + 6 + 6 + 2 + 2 + 1 + 6 + 2);
    expect(checkCount(scr([]))).toBe(0);
  });
  it('needs ink, centring and a container to count a centring check', () => {
    const base = {
      kind: 'text' as const,
      ink: { x: 0, y: 0, w: 1, h: 1 },
      centres: { x: true, y: true },
      container: 'k',
    };
    expect(counts(scr([item('a', base)])).Centring).toBe(1);
    expect(counts(scr([item('a', { ...base, ink: undefined })])).Centring).toBe(0);
    expect(counts(scr([item('a', { ...base, centres: undefined })])).Centring).toBe(0);
    expect(counts(scr([item('a', { ...base, container: undefined })])).Centring).toBe(0);
  });
  it('counts a family of two for same size no more than a family of three for alignment', () => {
    const g = (n: number, key: 'group' | 'stack') =>
      Array.from({ length: n }, (_, i) => item(`i${i}`, { [key]: 'x' }));
    expect(counts(scr(g(2, 'group')))['Same size']).toBe(0);
    expect(counts(scr(g(3, 'group')))['Same size']).toBe(6);
    expect(counts(scr(g(2, 'stack'))).Alignment).toBe(0);
    expect(counts(scr(g(3, 'stack'))).Alignment).toBe(6);
  });
  it('can be cut to a component, to half a pixel, or to one piece and what it holds', () => {
    const inside = item('in', { kind: 'control', box: { x: 10, y: 10, w: 20, h: 20 } });
    const edge = item('edge', { kind: 'control', box: { x: -0.5, y: -0.5, w: 20, h: 20 } });
    const out = item('out', { kind: 'control', box: { x: 90, y: 0, w: 20, h: 20 } });
    const region = { x: 0, y: 0, w: 100, h: 100 };
    expect(counts(scr([inside, edge, out]), region)['On screen']).toBe(2);
    expect(
      counts(scr([item('e', { box: { x: -0.6, y: 0, w: 5, h: 5 } })]), region)['On screen'],
    ).toBe(0);
    expect(
      counts(scr([item('e', { box: { x: 0, y: -0.6, w: 5, h: 5 } })]), region)['On screen'],
    ).toBe(0);
    expect(
      counts(scr([item('e', { box: { x: 95.5, y: 0, w: 5, h: 5 } })]), region)['On screen'],
    ).toBe(1);
    expect(
      counts(scr([item('e', { box: { x: 95.6, y: 0, w: 5, h: 5 } })]), region)['On screen'],
    ).toBe(0);
    expect(
      counts(scr([item('e', { box: { x: 0, y: 95.6, w: 5, h: 5 } })]), region)['On screen'],
    ).toBe(0);
    expect(
      counts(scr([item('e', { box: { x: 0, y: 95.5, w: 5, h: 5 } })]), region)['On screen'],
    ).toBe(1);
    const parts = [item('x'), item('y', { container: 'x' }), item('z', { container: 'y' })];
    expect(counts(scr(parts), undefined, 'x')['On screen']).toBe(2);
    expect(counts(scr(parts), region, 'z')['On screen']).toBe(1);
  });
});

describe('findingsOf and mockEdits', () => {
  const t = (id: string, key: string, y: number, over: Partial<Item> = {}) =>
    item(id, {
      kind: 'text',
      key: `k:"${key}"`,
      label: key,
      box: { x: 10, y, w: 100, h: 20 },
      ...over,
    });
  const feature = { name: 'f', box: { x: 0, y: 200, w: 300, h: 50 } };
  const f1 = (id: string, y = 205) => t(id, 'New', y);

  it('has no edits without a region for the feature', () => {
    expect(mockEdits(scr([t('m', 'A', 0)]), scr([t('a', 'A', 0), t('b', 'B', 30)]))).toEqual([]);
    expect(
      mockEdits(scr([t('m', 'A', 0)], { features: [] }), scr([t('a', 'A', 0), t('b', 'B', 30)])),
    ).toEqual([]);
  });
  it('says a piece the mock took out, the way round the page reads it', () => {
    const mock = scr([t('m', 'A', 0), f1('mf')], { features: [feature] });
    const main = scr([t('a', 'A', 0), t('b', 'B', 30)]);
    const [f] = mockEdits(mock, main);
    expect(f.rule).toBe('mock-edit');
    expect(f.side).toBe('mock');
    expect(f.title).toBe(
      'B is in main but missing from the mock (outside the feature, where the mock must be main as it is)',
    );
    expect(f.measured).toBe('main has 1, the mock 0; the first missing one is at 10,30 in main');
    expect(f.drift).toBe('missing');
    expect(f.at).toEqual({ x: 10, y: 30, w: 100, h: 20 });
  });
  it('says a piece the mock added outside the feature, and one it moved or restyled', () => {
    const main = scr([t('a', 'A', 0)]);
    const added = mockEdits(
      scr([t('m', 'A', 0), t('x', 'Extra', 30), f1('mf')], { features: [feature] }),
      main,
    );
    expect(added.map((f) => f.title)).toEqual([
      'Extra is in the mock but not in main (outside the feature, where the mock must be main as it is)',
    ]);
    expect(added[0].measured).toBe('the mock has 1, main 0; the first extra one is at 10,30');
    expect(added[0].at).toBeUndefined();
    const bold = mockEdits(
      scr([t('m', 'A', 0, { font: { size: 14, weight: 700, family: 'f' } }), f1('mf')], {
        features: [feature],
      }),
      scr([t('a', 'A', 0, { font: { size: 14, weight: 400, family: 'f' } })]),
    );
    expect(bold[0].title).toBe(
      'The text of A is bolder than in main (outside the feature, where the mock must be main as it is)',
    );
    expect(bold[0].measured).toBe('weight 700, mock 400');
    // a place that only moved is the feature's reflow: not compared
    expect(
      mockEdits(scr([t('m', 'A', 12), f1('mf')], { features: [feature] }), scr([t('a', 'A', 0)])),
    ).toEqual([]);
  });
  it('leaves what main shows below the mock frame, and what lies in the feature', () => {
    const mock = scr([t('m', 'A', 0), f1('mf')], { features: [feature] });
    expect(mockEdits(mock, scr([t('a', 'A', 0), t('b', 'B', 260)]))).toEqual([]);
    expect(mockEdits(mock, scr([t('a', 'A', 0), t('b', 'B', 210)]))).toEqual([]);
    // what the main feature regions cover is the feature's
    const main = scr([t('a', 'A', 0), t('b', 'B', 30)], {
      features: [{ name: 'm', box: { x: 0, y: 25, w: 300, h: 30 } }],
    });
    expect(mockEdits(mock, main)).toEqual([]);
  });
  it('lists the lint of each screen, the mock marked, then the match, then the edits', () => {
    const build = scr([t('b', 'A', 0, { box: { x: 400, y: 0, w: 100, h: 20 } })]);
    const mock = scr([t('m', 'A', 0, { box: { x: 400, y: 0, w: 100, h: 20 } })]);
    const f = findingsOf(build, mock);
    expect(f.map((x) => [x.rule, x.side])).toEqual([
      ['on-screen', undefined],
      ['on-screen', 'mock'],
    ]);
    expect(findingsOf(build).map((x) => x.rule)).toEqual(['on-screen']);
    // a desktop width: the phone gutter is not what these screens are about
    const wide = (items: Item[], over: Partial<Screen> = {}) => scr(items, { width: 600, ...over });
    const drifted = findingsOf(
      wide([t('b', 'A', 0)]),
      wide([t('m', 'A', 0), t('x', 'Gone', 40)]),
      undefined,
      true,
    );
    expect(drifted.map((x) => x.title)).toEqual(['Gone is in the mock but missing from the build']);
    expect(
      findingsOf(wide([t('b', 'A', 0)]), wide([t('m', 'A', 0), t('x', 'Gone', 40)])).map(
        (x) => x.title,
      ),
    ).toEqual([]);
    const edits = findingsOf(
      wide([t('b', 'A', 0), f1('bf')]),
      wide([t('m', 'A', 0), f1('mf')], { features: [feature] }),
      undefined,
      false,
      wide([t('a', 'A', 0), t('c', 'C', 30)]),
    );
    expect(edits.map((x) => x.rule)).toEqual(['mock-edit']);
  });
});
