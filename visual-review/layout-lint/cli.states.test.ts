import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { statesOf } from './cli.ts';
import type { Box, Item, Screen } from './types.ts';

const item = (id: string, kind: Item['kind'], box: Box, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind,
  box,
  ...over,
});
const b = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });

/** a results directory holding one state, written as `run` would have */
function dirWith(build: Screen, mock?: Screen, png?: { w: number; h: number }): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'states-'));
  writeFileSync(
    path.join(dir, 's-lint.json'),
    JSON.stringify({
      name: 's',
      findings: [],
      checked: 0,
      build,
      mock,
      buildFile: 's-lint-build.png',
      mockFile: mock ? 's-lint-mock.png' : undefined,
    }),
  );
  if (png) {
    const img = new PNG({ width: png.w, height: png.h });
    const data = PNG.sync.write(img);
    writeFileSync(path.join(dir, 's-lint-build.png'), data);
    writeFileSync(path.join(dir, 's-lint-mock.png'), data);
  }
  return dir;
}
const screen = (items: Item[], over: Partial<Screen> = {}): Screen => ({
  width: 400,
  height: 800,
  items,
  ...over,
});

describe('statesOf: the pieces a crop is never cut through', () => {
  const piecesFor = (s: Screen) => statesOf(dirWith(s)).states[0].pieces?.build ?? [];

  it('keeps words, controls, icons and chips; drops images, empty boxes and panels', () => {
    const got = piecesFor(
      screen([
        item('word', 'text', b(1, 1, 50, 20)),
        item('btn', 'control', b(1, 30, 50, 20)),
        item('ico', 'icon', b(1, 60, 20, 20)),
        item('chip', 'box', b(1, 90, 420, 64)),
        item('img', 'image', b(1, 120, 50, 50)),
        item('flat', 'text', b(1, 200, 0, 10)),
        item('thin', 'text', b(1, 220, 10, 0)),
        item('wide', 'box', b(1, 240, 421, 20)),
        item('tall', 'box', b(1, 280, 20, 65)),
      ]),
    );
    expect(got).toEqual([b(1, 1, 50, 20), b(1, 30, 50, 20), b(1, 60, 20, 20), b(1, 90, 420, 64)]);
  });

  it('holds a text cell to 35% of the screen and any other piece to 10%', () => {
    const area = 400 * 800;
    const just = (frac: number, kind: Item['kind']) => {
      const h = Math.floor((frac * area) / 400);
      return piecesFor(screen([item('p', kind, b(0, 0, 400, h))]));
    };
    expect(just(0.349, 'text')).toHaveLength(1);
    expect(just(0.36, 'text')).toHaveLength(0);
    expect(just(0.099, 'control')).toHaveLength(1);
    expect(just(0.11, 'control')).toHaveLength(0);
    // exactly the limit is out
    expect(piecesFor(screen([item('p', 'control', b(0, 0, 400, 80))]))).toHaveLength(0);
  });

  it('rounds each box to a tenth of a pixel', () => {
    expect(piecesFor(screen([item('p', 'text', b(1.26, 2.34, 10.04, 20.06))]))).toEqual([
      b(1.3, 2.3, 10, 20.1),
    ]);
  });

  it('leaves out what lies partly under a feature region, keeping what is the feature', () => {
    const features = [{ name: 'menu', box: b(0, 100, 200, 100) }];
    const got = piecesFor(
      screen(
        [
          item('inside', 'text', b(10, 110, 50, 20)),
          item('beside', 'text', b(300, 110, 50, 20)),
          // a third of it lies under the menu: the page's own, hidden by the menu
          item('behind', 'text', b(150, 60, 100, 60)),
          // just touching the region's edge is no overlap
          item('edge', 'text', b(200, 110, 40, 20)),
        ],
        { features },
      ),
    );
    expect(got.map((p) => p.x)).toEqual([10, 300, 200]);
  });
});

describe('statesOf: the checks of a state', () => {
  const build = screen([
    item('a', 'text', b(0, 0, 50, 20), { key: 'a' }),
    item('c', 'control', b(0, 30, 50, 50), { key: 'c' }),
  ]);
  const mock = screen([item('a', 'text', b(0, 0, 50, 20), { key: 'a' })]);
  const n = (checks: { label: string; n: number }[] | undefined, label: string) =>
    checks?.find((c) => c.label === label)?.n;

  it('adds the build and the mock together, and counts four matches for each mock item', () => {
    const solo = statesOf(dirWith(build)).states[0];
    const both = statesOf(dirWith(build, mock)).states[0];
    expect(n(solo.checks, 'Matches the mock')).toBeUndefined();
    expect(n(both.checks, 'Matches the mock')).toBe(4);
    const labels = both.checks?.map((c) => c.label) ?? [];
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels.at(-1)).toBe('Matches the mock');
    expect(both.checks?.find((c) => c.label === 'Matches the mock')?.steps.length).toBeGreaterThan(
      0,
    );
    expect(n(both.checks, 'On screen')).toBe(3);
    expect(n(solo.checks, 'On screen')).toBe(2);
  });

  it('counts a component the same way: its own checks, and four matches for each item on screen', () => {
    const both = statesOf(dirWith(build, mock)).states[0];
    const solo = statesOf(dirWith(build)).states[0];
    const inBox = both.checksIn?.(b(0, 0, 60, 90));
    expect(n(inBox, 'On screen')).toBe(2);
    expect(n(inBox, 'Matches the mock')).toBe(8);
    expect(n(both.checksIn?.(b(0, 0, 60, 25)), 'Matches the mock')).toBe(4);
    expect(n(both.checksIn?.(b(0, 0, 60, 90), 'a'), 'Matches the mock')).toBe(
      (n(both.checksIn?.(b(0, 0, 60, 90), 'a'), 'On screen') ?? 0) * 4,
    );
    expect(n(solo.checksIn?.(b(0, 0, 60, 90)), 'Matches the mock')).toBeUndefined();
  });

  it('reads a component by its item when one is named, not by the box', () => {
    const s = statesOf(dirWith(build, mock)).states[0];
    expect(n(s.checksIn?.(b(500, 500, 1, 1), 'c'), 'On screen')).toBe(1);
    expect(n(s.checksIn?.(b(0, 0, 60, 90)), 'On screen')).toBe(2);
  });
});

describe('statesOf: the pictures', () => {
  it('names the real size of a picture shorter than its screen, in CSS pixels', () => {
    const s = screen([item('a', 'text', b(0, 0, 50, 20))]);
    const got = statesOf(dirWith(s, s, { w: 800, h: 1000 })).states[0];
    expect(got.build.picture).toEqual({ width: 400, height: 500 });
    expect(got.mock?.picture).toEqual({ width: 400, height: 500 });
  });

  it('says nothing of a picture within 2px of the screen, or taller', () => {
    const s = screen([item('a', 'text', b(0, 0, 50, 20))]);
    const same = statesOf(dirWith(s, s, { w: 800, h: 1600 })).states[0];
    expect(same.build.picture).toBeUndefined();
    const near = statesOf(dirWith(s, s, { w: 800, h: 1597 })).states[0];
    expect(near.build.picture).toBeUndefined();
    const short = statesOf(dirWith(s, s, { w: 800, h: 1595 })).states[0];
    expect(short.build.picture).toEqual({ width: 400, height: 797.5 });
    const tall = statesOf(dirWith(s, s, { w: 800, h: 2000 })).states[0];
    expect(tall.build.picture).toBeUndefined();
  });

  it('says nothing when the picture is missing or the screen has no width', () => {
    const s = screen([item('a', 'text', b(0, 0, 50, 20))]);
    expect(statesOf(dirWith(s, s)).states[0].build.picture).toBeUndefined();
    const flat = { ...s, width: 0 };
    expect(
      statesOf(dirWith(flat, flat, { w: 800, h: 100 })).states[0].build.picture,
    ).toBeUndefined();
  });

  it('carries the screen size and the feature regions of each side, and each item container', () => {
    const features = [{ name: 'menu', box: b(0, 0, 10, 10) }];
    const build = screen(
      [
        item('row', 'box', b(0, 0, 100, 40)),
        item('t', 'text', b(0, 0, 50, 20), { container: 'row' }),
      ],
      { features },
    );
    const mock = screen([item('row', 'box', b(0, 0, 100, 40))], { width: 300, height: 600 });
    const s = statesOf(dirWith(build, mock)).states[0];
    expect(s.build).toMatchObject({ file: 's-lint-build.png', width: 400, height: 800 });
    expect(s.mock).toMatchObject({ file: 's-lint-mock.png', width: 300, height: 600 });
    expect(s.features).toEqual({ mock: undefined, build: features });
    expect(s.containerOf?.('t')).toBe('row');
    expect(s.containerOf?.('row')).toBeUndefined();
    expect(s.pieces?.mock).toHaveLength(1);
    expect(statesOf(dirWith(build)).states[0].pieces?.mock).toBeUndefined();
  });
});
