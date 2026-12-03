import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { args, runLint, runPage, sizeOf, statesOf } from './cli.ts';
import type { capture } from './capture.ts';
import { findingsFor, readResult } from './result.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'box',
  box: { x: 0, y: 0, w: 10, h: 10 },
  ...over,
});
const off: Item[] = [
  item('row', { box: { x: 0, y: 0, w: 100, h: 80 } }),
  item('icon', {
    kind: 'icon',
    container: 'row',
    centres: { x: false, y: true },
    box: { x: 0, y: 30, w: 20, h: 20 },
    ink: { x: 0, y: 28, w: 16, h: 20 },
  }),
];
const screen = (items: Item[]): Screen => ({ width: 402, height: 300, items });
const grab =
  (s: Screen): typeof capture =>
  async () => ({ screen: s, png: Buffer.from('png') });
const flags = (dir: string, extra: [string, string][] = []) =>
  new Map<string, string>([['name', 'edit'], ['out', dir], ['url', 'u'], ...extra]);

describe('runLint scope', () => {
  it('hands --scope to both captures, a mock taking its own --mock-scope', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cli-'));
    const seen: (string | undefined)[] = [];
    const spy: typeof capture = async (...a) => {
      seen.push(a[5]);
      return { screen: screen([item('a')]), png: Buffer.from('png') };
    };
    await runLint(
      flags(dir, [
        ['mock', 'm'],
        ['scope', '#a'],
        ['mock-scope', '#b'],
      ]),
      spy,
    );
    await runLint(
      flags(dir, [
        ['mock', 'm'],
        ['scope', '#a'],
      ]),
      spy,
    );
    expect(seen).toEqual(['#a', '#b', '#a', '#a']);
  });
});

describe('args', () => {
  it('splits flags from words', () => {
    const a = args(['lint', '--url', 'x', '--name', 'n']);
    expect(a.rest).toEqual(['lint']);
    expect(a.flags.get('url')).toBe('x');
  });
});

describe('runLint', () => {
  it('writes the result and the picture, and fails on a finding nobody marked', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lint-'));
    expect(await runLint(flags(dir), grab(screen(off)))).toBe(1);
    const r = readResult(path.join(dir, 'edit-lint.json'));
    expect(findingsFor(r).map((f) => f.rule)).toEqual(['centred']);
    expect(readFileSync(path.join(dir, 'edit-lint-build.png')).toString()).toBe('png');
  });

  it('passes a marked exception', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lint-'));
    const marked = screen([off[0], { ...off[1], ok: [{ rule: 'centred', reason: 'optical' }] }]);
    expect(await runLint(flags(dir), grab(marked))).toBe(0);
  });

  it('also runs the build against the mock when it has one', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lint-'));
    const mock = screen([item('a', { key: 'k', box: { x: 0, y: 0, w: 10, h: 10 } })]);
    const build = screen([item('a', { key: 'k', box: { x: 0, y: 0, w: 30, h: 10 } })]);
    const grabs = [build, mock];
    const code = await runLint(flags(dir, [['mock', 'm']]), async () => ({
      screen: grabs.shift() as Screen,
      png: Buffer.from('p'),
    }));
    expect(code).toBe(1);
    expect(findingsFor(readResult(path.join(dir, 'edit-lint.json')))[0].rule).toBe('matches-mock');
    expect(readFileSync(path.join(dir, 'edit-lint-mock.png')).length).toBe(1);
  });

  it('refuses sizes that are not numbers', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lint-'));
    await expect(runLint(flags(dir, [['scale', '12,abc']]), grab(screen([])))).rejects.toThrow(
      '--scale is sizes in px',
    );
  });

  it('refuses a missing flag and a bad name', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lint-'));
    await expect(
      runLint(
        new Map([
          ['name', 'a'],
          ['out', dir],
        ]),
        grab(screen([])),
      ),
    ).rejects.toThrow('--url is needed');
    await expect(runLint(flags(dir, [['name', '../x']]), grab(screen([])))).rejects.toThrow(
      '--name is letters',
    );
  });
});

describe('page', () => {
  it('writes index.html from the results beside it', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lint-'));
    await runLint(flags(dir), grab(screen(off)));
    expect(runPage(dir, new Map([['title', 'Edit game']]))).toBe(0);
    const html = readFileSync(path.join(dir, 'index.html'), 'utf8');
    expect(html).toContain('<title>Edit game</title>');
    expect(html).toContain('edit-lint-build.png');
    const { states, lintOutput } = statesOf(dir);
    expect(states[0].rows[0].mark).toBe('fix');
    expect(lintOutput).toContain('edit');
  });

  it('says to run the lint first when there is nothing, and rejects a stray file', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lint-'));
    expect(() => statesOf(dir)).toThrow('run the lint first');
    writeFileSync(path.join(dir, 'x-lint.json'), '{"name":3}');
    expect(() => statesOf(dir)).toThrow('is not a layout lint result');
  });
});

describe('screen size', () => {
  it('hands --width and --height to the build, and the mock its own or the same', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cli-'));
    const seen: unknown[][] = [];
    const spy: typeof capture = async (...a) => {
      seen.push([a[2], a[3]]);
      return { screen: screen([item('a')]), png: Buffer.from('png') };
    };
    await runLint(
      flags(dir, [
        ['mock', 'm'],
        ['width', '1470'],
        ['height', '956'],
        ['mock-height', '900'],
      ]),
      spy,
    );
    expect(seen).toEqual([
      [1470, 956],
      [1470, 900],
    ]);
  });
  it('is the phone when no size is given, and refuses a size that is no size', () => {
    expect(sizeOf(new Map(), 'width')).toBeUndefined();
    expect(sizeOf(new Map([['width', '402']]), 'width')).toBe(402);
    for (const bad of ['', 'x', '50', '5000', '400.5'])
      expect(() => sizeOf(new Map([['width', bad]]), 'width')).toThrow('--width is a size');
  });
});

describe('an empty measurement', () => {
  it('fails loudly, for the build and for the mock, instead of passing with no checks', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cli-'));
    await expect(runLint(flags(dir), grab(screen([])))).rejects.toThrow(
      'nothing was measured in the build',
    );
    const mockEmpty: typeof capture = async (u) => ({
      screen: screen(u === 'm' ? [] : [item('a')]),
      png: Buffer.from('png'),
    });
    await expect(runLint(flags(dir, [['mock', 'm']]), mockEmpty)).rejects.toThrow(
      'nothing was measured in the mock',
    );
  });
});
