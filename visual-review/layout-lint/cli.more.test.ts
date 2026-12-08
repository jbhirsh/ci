import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PNG } from 'pngjs';
import type { capture } from './capture.ts';
import type { Box, Item, Screen } from './types.ts';

const crops = vi.hoisted(() => ({ faults: [] as string[] }));
vi.mock('./crops.ts', async (orig) => ({
  ...(await orig<typeof import('./crops.ts')>()),
  checkCrops: async () => crops.faults,
}));

import { command, runPage, statesOf } from './cli.ts';

vi.setConfig({ testTimeout: 60_000 });
afterEach(() => {
  vi.restoreAllMocks();
  crops.faults = [];
});

const b = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
const item = (id: string, kind: Item['kind'], box: Box, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind,
  box,
  ...over,
});
const screen = (items: Item[], over: Partial<Screen> = {}): Screen => ({
  width: 400,
  height: 800,
  items,
  ...over,
});
const grab =
  (s: Screen): typeof capture =>
  async () => ({ screen: s, png: Buffer.from('png') });

function write(dir: string, name: string, build: Screen, extra: object = {}) {
  writeFileSync(
    path.join(dir, `${name}-lint.json`),
    JSON.stringify({
      name,
      findings: [],
      checked: 0,
      build,
      buildFile: `${name}-lint-build.png`,
      ...extra,
    }),
  );
}
const dirOf = () => mkdtempSync(path.join(tmpdir(), 'cli-more-'));

describe('statesOf: which pieces lie under the feature', () => {
  const features = [{ name: 'menu', box: b(0, 100, 200, 100) }];
  const piecesAt = (items: Item[]) => {
    const dir = dirOf();
    write(dir, 's', screen(items, { features }));
    return (statesOf(dir).states[0].pieces?.build ?? []).map((p) => p.y);
  };

  it('keeps what sits beside, above or below the region, or only touches its edge', () => {
    expect(
      piecesAt([
        // overlaps the region's columns, and lies wholly below it
        item('below', 'text', b(10, 500, 50, 20)),
        // wholly above it
        item('above', 'text', b(10, 10, 50, 20)),
        // its top edge on the region's bottom edge
        item('touching', 'text', b(10, 200, 50, 20)),
        // its bottom edge on the region's top edge
        item('touchingAbove', 'text', b(10, 80, 50, 20)),
        item('beside', 'text', b(300, 110, 50, 20)),
      ]),
    ).toEqual([500, 10, 200, 80, 110]);
  });

  it('drops a piece mostly hidden by the region, though a piece of it shows', () => {
    expect(
      piecesAt([
        item('hidden', 'text', b(150, 60, 100, 60)),
        item('inside', 'text', b(10, 110, 50, 20)),
      ]),
    ).toEqual([110]);
  });
});

describe('statesOf: the results folder', () => {
  it('lists the states in name order, and reads only the lint results', () => {
    const dir = dirOf();
    const s = screen([item('a', 'text', b(0, 0, 50, 20))]);
    for (const name of ['q', 'b', 'z', 'a', 'm', 'k']) write(dir, name, s);
    writeFileSync(path.join(dir, 'notes.json'), '{}');
    writeFileSync(path.join(dir, 'gate.json'), '{}');
    expect(statesOf(dir).states.map((x) => x.name)).toEqual(['a', 'b', 'k', 'm', 'q', 'z']);
  });

  it('shows a picture only when it is shorter than its screen by more than 2px', () => {
    const dir = dirOf();
    write(dir, 's', screen([item('a', 'text', b(0, 0, 50, 20))]));
    const png = (h: number) => {
      const img = new PNG({ width: 800, height: h });
      writeFileSync(path.join(dir, 's-lint-build.png'), PNG.sync.write(img));
      return statesOf(dir).states[0].build.picture;
    };
    // 800 screen px is 1600 device pixels: a picture of 798 of them is exactly two short
    expect(png(1596)).toBeUndefined();
    expect(png(1595)).toEqual({ width: 400, height: 797.5 });
  });

  it('takes a mock only when its picture is named too', () => {
    const dir = dirOf();
    const s = screen([item('a', 'text', b(0, 0, 50, 20))]);
    write(dir, 's', s, { mock: s });
    const got = statesOf(dir).states[0];
    expect(got.mock).toBeUndefined();
    expect(got.checks?.some((c) => c.label === 'Matches the mock')).toBe(true);
  });

  it("prints each state's findings, its own and those found across screens", () => {
    const dir = dirOf();
    const wide = (w: number) =>
      screen([item('t', 'text', b(0, 0, w, 30), { key: 'shared', label: 't' })]);
    write(dir, 'a', wide(100));
    write(dir, 'b', wide(100));
    write(dir, 'c', wide(160));
    const { lintOutput } = statesOf(dir);
    const [a, , c] = lintOutput.split('\n\n');
    expect(a).toBe('a\nlayout lint: 0 checks, all pass');
    expect(c).toMatch(/^c\nlayout lint: 1 of 0 checks\n✗ alike/);
    expect(c).toContain('wider');
  });
});

describe('runPage: the page' + "'" + 's own crops', () => {
  it('fails on a crop fault, naming it, and does not call the page clean', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const dir = dirOf();
    const s = screen([item('a', 'text', b(0, 0, 50, 20))]);
    write(dir, 's', s);
    writeFileSync(path.join(dir, 's-lint-build.png'), 'png');
    const { stamp } = await import('./gate.ts');
    stamp(dir, ['s']);
    crops.faults = ['the crop of "Menu" cuts through "Sort"'];
    const log = vi.spyOn(console, 'log');
    expect(await runPage(dir, new Map([['kind', 'build']]), grab(s))).toBe(1);
    const wrote = log.mock.calls.map((c) => String(c[0])).find((t) => t.startsWith('wrote '));
    expect(wrote).toMatch(/all pass\ncrop: the crop of "Menu" cuts through "Sort"$/);
    expect(err).toHaveBeenCalledWith(
      'the page itself has findings: fix the generator (page.ts), then make the page again',
    );
  });

  it('prints nothing after the colon for a page with nothing to say', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const dir = dirOf();
    const s = screen([item('a', 'text', b(0, 0, 50, 20))]);
    write(dir, 's', s);
    writeFileSync(path.join(dir, 's-lint-build.png'), 'png');
    const { stamp } = await import('./gate.ts');
    stamp(dir, ['s']);
    expect(await runPage(dir, new Map([['kind', 'build']]), grab(s))).toBe(0);
    const wrote = log.mock.calls.map((c) => String(c[0])).find((t) => t.startsWith('wrote '));
    expect(wrote).not.toMatch(/\n\n/);
  });
});

describe('command: each word is its own command', () => {
  it('says the usage, not another command’s complaint, for a word it does not know', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await command(['bogus', 'dir'], {})).toBe(2);
    expect(await command(['rounds', 'dir'], {})).toBe(2);
    expect(err.mock.calls.map((c) => String(c[0]).slice(0, 6))).toEqual(['usage:', 'usage:']);
  });
});

describe('node cli.ts, as a process', () => {
  const cli = path.join(import.meta.dirname, 'cli.ts');
  it('exits 2 with the usage when it is given nothing to do', () => {
    const r = spawnSync(process.execPath, [cli], { encoding: 'utf8' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('usage: see the header of');
  });
  it('exits 2 with the reason when the command fails', () => {
    const r = spawnSync(process.execPath, [cli, 'coverage', path.join(dirOf(), 'none.json')], {
      encoding: 'utf8',
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('none.json');
  });
});
