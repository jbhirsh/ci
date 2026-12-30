import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { quickPng } from '../../lib/test-pixels.ts';
import { PNG } from 'pngjs';
import { args, runLint, runPage, runRound, sizeOf, statesOf } from './cli.ts';
import { readGate } from './gate.ts';
import type { capture } from './capture.ts';
import { findingsFor, readResult } from './result.ts';
import type { Item, Screen } from './types.ts';

// The page's own crops are measured in a browser. crops.integration.test.ts holds `checkCrops`, on a page
// `pageHtml` made too. cli.more.test.ts holds that runPage reports its faults.
vi.mock('./crops.ts', async (orig) => ({
  ...(await orig<typeof import('./crops.ts')>()),
  checkCrops: () => Promise.resolve([]),
}));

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
  () =>
    Promise.resolve({ screen: s, png: Buffer.from('png') });
const flags = (dir: string, extra: [string, string][] = []) =>
  new Map<string, string>([['name', 'edit'], ['out', dir], ['url', 'u'], ...extra]);

describe('runLint scope', () => {
  it('hands --scope to both captures, a mock taking its own --mock-scope', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cli-'));
    const seen: (string | undefined)[] = [];
    const spy: typeof capture = (_url, _steps, o = {}) => {
      if (o.condition === undefined) seen.push(o.scope);
      return Promise.resolve({ screen: screen([item('a')]), png: Buffer.from('png') });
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
    const code = await runLint(flags(dir, [['mock', 'm']]), (_url, _steps, o = {}) =>
      Promise.resolve({
        screen: o.condition === undefined ? (grabs.shift() as Screen) : screen([]),
        png: Buffer.from('p'),
      }),
    );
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
    await expect(runLint(flags(dir, [['name', '../x']]), grab(screen([])))).rejects.toThrow('a state name is letters');
  });
});

describe('args', () => {
  it('reads a flag with no value, then the next flag', () => {
    const { flags, rest } = args(['page', 'd', '--findings', '--title', 'T', '--watch']);
    expect(rest).toEqual(['page', 'd']);
    expect([...flags]).toEqual([
      ['findings', ''],
      ['title', 'T'],
      ['watch', ''],
    ]);
  });
});

describe('page', () => {
  const clean = [item('a', { kind: 'text' })];

  it('writes index.html, marked with the gate, once the passes are clean', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lint-'));
    await runLint(flags(dir), grab(screen(clean)));
    expect(
      await runPage(
        dir,
        new Map([
          ['title', 'Edit game'],
          ['kind', 'build'],
        ]),
        grab(screen(clean)),
      ),
    ).toBe(0);
    const html = readFileSync(path.join(dir, 'index.html'), 'utf8');
    expect(html).toContain('<title>Edit game</title>');
    expect(html).toContain('edit-lint-build.png');
    expect(html).toContain(`name="layout-lint-review" content="${readGate(dir)?.page}"`);
    expect(html).not.toContain('round 1');
  });

  it('writes a findings page while the build has a finding, never the final review page', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lint-'));
    await runLint(flags(dir), grab(screen(off)));
    const before = readGate(dir);
    expect(await runPage(dir, new Map([['kind', 'build']]), grab(screen(clean)))).toBe(0);
    expect(readFileSync(path.join(dir, 'index.html'), 'utf8')).not.toContain('layout-lint-review');
    expect(readGate(dir)).toEqual(before);
    const { states, lintOutput } = statesOf(dir);
    expect(states[0].rows[0].mark).toBe('fix');
    expect(lintOutput).toContain('edit');
    await expect(runPage(dir, new Map([['kind', 'nope']]))).rejects.toThrow('--kind is one of');
  });

  it('writes a findings page whatever was found, with no marker and no change to the gate', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lint-'));
    await runLint(flags(dir), grab(screen(off)));
    const before = readGate(dir);
    expect(await runPage(dir, new Map([['findings', '']]), grab(screen(clean)))).toBe(0);
    expect(readFileSync(path.join(dir, 'index.html'), 'utf8')).not.toContain('layout-lint-review');
    expect(readGate(dir)).toEqual(before);
  });

  it('still refuses results that changed since they were run', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lint-'));
    await runLint(flags(dir), grab(screen(clean)));
    writeFileSync(path.join(dir, 'edit-lint-build.png'), 'changed');
    expect(await runPage(dir, new Map([['kind', 'build']]), grab(screen(clean)))).toBe(1);
  });

  it('closes a round from the comments, and opens the next one', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lint-'));
    await runLint(flags(dir), grab(screen(clean)));
    await runPage(dir, new Map([['kind', 'build']]), grab(screen(clean)));
    const file = path.join(dir, 'comments.json');
    writeFileSync(
      file,
      JSON.stringify([{ state: 'edit', text: 'a is off', outcome: 'no-rule', note: 'a taste call' }]),
    );
    expect(
      runRound(
        dir,
        new Map([
          ['comments', file],
          ['threads', '1'],
        ]),
      ),
    ).toBe(0);
    expect(readGate(dir)?.round).toBe(2);
    expect(() =>
      runRound(
        dir,
        new Map([
          ['comments', file],
          ['threads', 'x'],
        ]),
      ),
    ).toThrow('a count');
    await runPage(dir, new Map([['kind', 'build']]), grab(screen(clean)));
    const html = readFileSync(path.join(dir, 'index.html'), 'utf8');
    expect(html).not.toContain('round 2');
    expect(html).toContain('Cannot be a rule');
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
    const spy: typeof capture = (_url, _steps, o = {}) => {
      if (o.condition === undefined) seen.push([o.width, o.height]);
      return Promise.resolve({ screen: screen([item('a')]), png: Buffer.from('png') });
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
    await expect(runLint(flags(dir), grab(screen([])))).rejects.toThrow('nothing was measured in the build');
    const mockEmpty: typeof capture = (u) =>
      Promise.resolve({
        screen: screen(u.endsWith('/m') ? [] : [item('a')]),
        png: Buffer.from('png'),
      });
    await expect(runLint(flags(dir, [['mock', 'm']]), mockEmpty)).rejects.toThrow('nothing was measured in the mock');
  });
});

describe('a blank picture', () => {
  it('fails loudly for the build and for the mock, instead of a grey box on the review page', async () => {
    const flat = (() => {
      const img = new PNG({ width: 40, height: 40 });
      for (let i = 0; i < img.data.length; i += 4) img.data.set([28, 28, 30, 255], i);
      return quickPng(img);
    })();
    const dir = mkdtempSync(path.join(tmpdir(), 'cli-'));
    const blankBuild: typeof capture = () => Promise.resolve({ screen: screen([item('a')]), png: flat });
    await expect(runLint(flags(dir), blankBuild)).rejects.toThrow('the build picture is blank');
    const blankMock: typeof capture = (u) =>
      Promise.resolve({
        screen: screen([item('a')]),
        png: u.endsWith('/m') ? flat : Buffer.from('png'),
      });
    await expect(runLint(flags(dir, [['mock', 'm']]), blankMock)).rejects.toThrow('the mock picture is blank');
  });
});
