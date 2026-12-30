import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runLint, runPage, runRound, sizeOf } from './cli.ts';
import type { capture } from './capture.ts';
import { readGate } from './gate.ts';
import { readResult } from './result.ts';
import type { Item, Screen } from './types.ts';

// The page's own crops are measured in a browser. crops.integration.test.ts holds `checkCrops`, on a page
// `pageHtml` made too. cli.more.test.ts holds that runPage reports its faults.
vi.mock('./crops.ts', async (orig) => ({
  ...(await orig<typeof import('./crops.ts')>()),
  checkCrops: () => Promise.resolve([]),
}));

afterEach(() => vi.restoreAllMocks());

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'text',
  box: { x: 0, y: 0, w: 100, h: 30 },
  ...over,
});
const off: Item[] = [
  item('row', { kind: 'box', box: { x: 0, y: 0, w: 100, h: 80 } }),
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
const dirOf = () => mkdtempSync(path.join(tmpdir(), 'cli-page-'));

describe('sizeOf: the sizes a screen may be', () => {
  it('takes 100 and 4000, and refuses a pixel outside them', () => {
    const size = (v: string) => sizeOf(new Map([['width', v]]), 'width');
    expect(size('100')).toBe(100);
    expect(size('4000')).toBe(4000);
    expect(() => size('99')).toThrow('--width is a size in px between 100 and 4000');
    expect(() => size('4001')).toThrow('--width is a size');
  });
});

describe('runLint: its flags', () => {
  it('records the text sizes it was given, and refuses one that is not a number', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const dir = dirOf();
    await runLint(flags(dir, [['scale', '12,14,16']]), grab(screen([item('a')])));
    expect(readResult(path.join(dir, 'edit-lint.json')).scale).toEqual([12, 14, 16]);
    await expect(runLint(flags(dir, [['scale', '12,x']]), grab(screen([item('a')])))).rejects.toThrow(
      '--scale is sizes in px',
    );
    await expect(runLint(flags(dir, [['scale', 'Infinity']]), grab(screen([item('a')])))).rejects.toThrow(
      '--scale is sizes in px',
    );
  });

  it('reaches the page through the steps of each side, and prints what it found', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const dir = dirOf();
    const steps = (name: string, s: unknown[]) => {
      const f = path.join(dir, `${name}.json`);
      writeFileSync(f, JSON.stringify(s));
      return f;
    };
    const seen: Record<string, unknown> = {};
    const spy: typeof capture = (url, st) => {
      seen[url] = st;
      return Promise.resolve({ screen: screen([item('a', { key: 'a' })]), png: Buffer.from('png') });
    };
    const build = new Map(
      flags(dir, [
        ['mock', 'http://m/'],
        ['steps', steps('b', [{ click: '#b' }])],
        ['mock-steps', steps('m', [{ click: '#m' }])],
      ]),
    );
    build.set('url', 'http://b/');
    await runLint(build, spy);
    expect(seen).toEqual({ 'http://b/': [{ click: '#b' }], 'http://m/': [{ click: '#m' }] });
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).not.toBe('');
  });
});

describe('runPage: what it says, and what it refuses', () => {
  it('names the open findings it is writing a findings page for', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const dir = dirOf();
    await runLint(flags(dir), grab(screen(off)));
    expect(await runPage(dir, new Map([['kind', 'build']]), grab(screen([item('a')])))).toBe(0);
    const said = log.mock.calls.map((c) => String(c[0]));
    expect(said.some((t) => t.startsWith('findings are still open, so this is a findings page'))).toBe(true);
    expect(said.find((t) => t.startsWith('findings are still open'))).toMatch(/\n {2}\S/);
  });

  it('says nothing of open findings on a page asked for as a findings page', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const dir = dirOf();
    await runLint(flags(dir), grab(screen(off)));
    await runPage(dir, new Map([['findings', '']]), grab(screen([item('a')])));
    expect(log.mock.calls.map((c) => String(c[0])).some((t) => t.startsWith('findings are still open'))).toBe(false);
  });

  it('says what the page was linted at, and publishes only once, with its pictures', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const dir = dirOf();
    await runLint(flags(dir), grab(screen([item('a')])));
    expect(await runPage(dir, new Map([['kind', 'build']]), grab(screen([item('a')])))).toBe(0);
    const said = log.mock.calls.map((c) => String(c[0]));
    expect(said.find((t) => t.startsWith('wrote '))).toMatch(
      /^wrote .*index\.html \(1 states, round 1\)\. The page was linted at 402px and 1470px:\n/,
    );
    expect(said).toContain(
      'publish it once, with its pictures. The account is capped at 200 artifact publishes a day.',
    );
    log.mockClear();
    await runPage(
      dir,
      new Map([
        ['kind', 'build'],
        ['views', 'phone'],
      ]),
      grab(screen([item('a')])),
    );
    expect(log.mock.calls.map((c) => String(c[0])).find((t) => t.startsWith('wrote '))).toContain('linted at 402px:');
  });

  it('does not write the page, and says what is stale, when a result changed since it ran', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const dir = dirOf();
    await runLint(flags(dir), grab(screen([item('a')])));
    writeFileSync(path.join(dir, 'edit-lint-build.png'), 'changed');
    expect(await runPage(dir, new Map([['kind', 'build']]), grab(screen([item('a')])))).toBe(1);
    expect(String(err.mock.calls[0][0])).toMatch(
      /^no page yet: the results are not usable \(fix them, run again\):\n {2}\S/,
    );
    // a findings page is still written from stale results: the owner reads it before any fix
    expect(await runPage(dir, new Map([['findings', '']]), grab(screen([item('a')])))).toBe(0);
  });

  it('refuses a page while the new html is not shown by a state, unless it is a findings page', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const dir = dirOf();
    await runLint(flags(dir), grab(screen([item('a')])));
    writeFileSync(
      path.join(dir, 'coverage.json'),
      JSON.stringify({ failures: ['"Menu" is new in the build'], checked: 1 }),
    );
    expect(await runPage(dir, new Map([['kind', 'build']]), grab(screen([item('a')])))).toBe(1);
    expect(String(err.mock.calls[0][0])).toBe(
      'no page yet: the feature adds html no state shows (cli.ts coverage, then add states):\n  "Menu" is new in the build',
    );
    expect(await runPage(dir, new Map([['findings', '']]), grab(screen([item('a')])))).toBe(0);
  });

  it('fails when the page itself has findings, and does not stamp it clean', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const dir = dirOf();
    await runLint(flags(dir), grab(screen([item('a')])));
    // the page's own lint measures the page: hand it a page with an icon off centre
    expect(await runPage(dir, new Map([['kind', 'build']]), grab(screen(off)))).toBe(1);
    expect(err).toHaveBeenCalledWith(
      'the page itself has findings: fix the generator (page.ts), then make the page again',
    );
    expect(readGate(dir)?.pageClean).toBe(false);
  });
});

describe('runRound: the count of threads', () => {
  it('takes none, and refuses a negative count or a half one', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const dir = dirOf();
    const file = path.join(dir, 'c.json');
    writeFileSync(file, '[]');
    const round = (threads: string) =>
      runRound(
        dir,
        new Map([
          ['comments', file],
          ['threads', threads],
        ]),
      );
    expect(() => round('-1')).toThrow('--threads is a count');
    expect(() => round('1.5')).toThrow('--threads is a count');
    expect(() => round('x')).toThrow('--threads is a count');
  });
  it('says which round is open', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const dir = dirOf();
    await runLint(flags(dir), grab(screen([item('a')])));
    await runPage(dir, new Map([['kind', 'build']]), grab(screen([item('a')])));
    const file = path.join(dir, 'c.json');
    writeFileSync(file, '[]');
    log.mockClear();
    expect(
      runRound(
        dir,
        new Map([
          ['comments', file],
          ['threads', '0'],
        ]),
      ),
    ).toBe(0);
    expect(log).toHaveBeenCalledWith('round 2 is open: fix everything, run again, make the page, publish once');
    expect(readFileSync(path.join(dir, 'gate.json'), 'utf8')).toContain('"round": 2');
  });
});
