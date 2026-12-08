import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { capture } from './capture.ts';
import { gateOf, writeGate } from './gate.ts';
import { localFile, readManifest, runStates } from './run.ts';

const manifest = (states: unknown[], extra: object = {}) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'run-'));
  const file = path.join(dir, 'states.json');
  writeFileSync(file, JSON.stringify({ out: 'results', states, ...extra }));
  return file;
};
const ok = { name: 'a', url: 'b', mock: 'm', main: 'k' };
const item = (id: string, w: number) => ({
  id,
  label: id,
  kind: 'text',
  key: 'shared',
  box: { x: 0, y: 0, w, h: 30 },
});
/** each state's build is the widths named for it; the mock is the same screen */
const grabWidths = (widths: Record<string, number>) =>
  (async (url: string) => ({
    screen: {
      width: 402,
      height: 300,
      items: [item('t', widths[/\/(\w+)\.html$/.exec(url)?.[1] ?? ''] ?? 100)],
    },
    png: Buffer.from(url),
  })) as unknown as typeof capture;

afterEach(() => vi.restoreAllMocks());

describe('readManifest: what each field must be', () => {
  const refused = (state: object, text: string) =>
    expect(() => readManifest(manifest([{ ...ok, ...state }]))).toThrow(text);

  it('refuses a scope or a mock scope that is not a selector, but takes one that is', () => {
    refused({ scope: '' }, '"scope" and "mockScope" are css selectors, in state "a"');
    refused({ scope: 3 }, 'css selectors');
    refused({ mockScope: '' }, '"scope" and "mockScope" are css selectors, in state "a"');
    refused({ mockScope: 3 }, 'css selectors');
    const m = readManifest(manifest([{ ...ok, scope: '#a', mockScope: '#b' }]));
    expect(m.states[0]).toMatchObject({ scope: '#a', mockScope: '#b' });
  });

  it('refuses steps that are not a list, and a main that is not an address', () => {
    refused({ steps: 'click' }, '"name" and a "url"');
    refused({ mockSteps: {} }, '"name" and a "url"');
    refused({ mainSteps: 'x' }, '"name" and a "url"');
    refused({ main: '' }, '"main" is the address of the app as main has it, in state "a"');
    refused({ main: 3 }, '"main" is the address');
    expect(
      readManifest(manifest([{ ...ok, steps: [], mockSteps: [], mainSteps: [] }])).states,
    ).toHaveLength(1);
  });

  it('refuses a feature list with any selector that is empty, and a main feature too', () => {
    refused({ feature: ['.a', ''] }, '"feature" is a list of css selectors, in state "a"');
    refused({ mainFeature: ['.a', 3] }, '"mainFeature" is a list of css selectors');
    refused({ mainFeature: '.a' }, '"mainFeature" is a list');
  });

  it('refuses a file that is empty, null, has no out, or no states', () => {
    const write = (body: string) => {
      const f = path.join(mkdtempSync(path.join(tmpdir(), 'run-')), 's.json');
      writeFileSync(f, body);
      return f;
    };
    expect(() => readManifest(write('null'))).toThrow('not a states file');
    expect(() => readManifest(write('{"states":[{}]}'))).toThrow('not a states file');
    expect(() => readManifest(write('{"out":"","states":[{}]}'))).toThrow('not a states file');
    expect(() => readManifest(write('{"out":"o","states":{}}'))).toThrow('not a states file');
    expect(() => readManifest(write('{"out":"o","states":[]}'))).toThrow('not a states file');
    expect(() => readManifest(write('{"out":"o","states":[null]}'))).toThrow('"name" and a "url"');
  });

  it('refuses a state with no name or no url, each alone', () => {
    expect(() => readManifest(manifest([{ ...ok, name: '' }]))).toThrow('"name" and a "url"');
    expect(() => readManifest(manifest([{ ...ok, url: '' }]))).toThrow('"name" and a "url"');
  });

  it('refuses a notChecked reason that is empty', () => {
    expect(() => readManifest(manifest([{ name: 'a', url: 'b', notChecked: '' }]))).toThrow(
      'no "mock" and no "notChecked" reason',
    );
  });
});

describe('localFile', () => {
  it('takes only an address that starts with http or https for a server', () => {
    expect(localFile('https://x/y')).toBeUndefined();
    expect(localFile('mocks/http://x')?.endsWith('/mocks/http:/x')).toBe(true);
  });
});

describe('runStates', () => {
  it('runs only the states named, and names every unknown one', async () => {
    const m = readManifest(manifest([ok, { ...ok, name: 'b' }]));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const seen: string[] = [];
    const grab = (async (url: string) => {
      seen.push(url);
      return {
        screen: { width: 402, height: 300, items: [item('t', 100)] },
        png: Buffer.from('p'),
      };
    }) as unknown as typeof capture;
    expect(await runStates(m, ['b'], grab)).toBe(0);
    expect(log.mock.calls.map((c) => String(c[0]).split('\n')[0])).toEqual(['b']);
    expect(Object.keys(gateOf(m.out).stamps)).toEqual(['b']);
    await expect(runStates(m, ['a', 'x', 'y'], grab)).rejects.toThrow('no such state: x, y');
    // every state when none is named
    log.mockClear();
    await runStates(m, [], grab);
    expect(log.mock.calls.map((c) => String(c[0]).split('\n')[0])).toEqual(['a', 'b']);
  });

  it('prints what each state found, after its name', async () => {
    const m = readManifest(manifest([ok]));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await runStates(m, [], grabWidths({}));
    expect(String(log.mock.calls[0][0])).toMatch(/^a\n.+/s);
  });

  it('records a reason only for a state with no mock, and forgets an old one', async () => {
    const m = readManifest(
      manifest([
        { ...ok, notChecked: 'has a mock after all' },
        { name: 'b', url: 'b/x', notChecked: 'no source' },
        { ...ok, name: 'c' },
      ]),
    );
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    mkdirSync(m.out, { recursive: true });
    const g = gateOf(m.out);
    g.notChecked = { a: 'old', c: 'old', b: 'older' };
    writeGate(m.out, g);
    await runStates(m, [], grabWidths({}));
    expect(gateOf(m.out).notChecked).toEqual({ b: 'no source' });
    expect(Object.keys(gateOf(m.out).notChecked)).toEqual(['b']);
  });

  it('never leaves a rejection unhandled when several states fail at once', async () => {
    const m = readManifest(manifest([ok, { ...ok, name: 'b' }, { ...ok, name: 'c' }]));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const grab = (async () => {
      throw new Error('browser died');
    }) as unknown as typeof capture;
    await expect(runStates(m, [], grab)).rejects.toThrow('browser died');
    // let the other rejections settle before the test ends: an unhandled one fails the run
    await new Promise((r) => setTimeout(r, 0));
  });

  it('judges the same component across screens once all are measured', async () => {
    const m = readManifest(
      manifest([
        { ...ok, name: 'a', url: 'a.html', mock: 'a.html' },
        { ...ok, name: 'b', url: 'b.html', mock: 'b.html' },
        { ...ok, name: 'c', url: 'c.html', mock: 'c.html' },
      ]),
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(await runStates(m, [], grabWidths({ a: 100, b: 100, c: 100 }))).toBe(0);
    expect(log.mock.calls.some((c) => String(c[0]).includes('across screens'))).toBe(false);
    log.mockClear();
    expect(await runStates(m, [], grabWidths({ a: 100, b: 100, c: 160 }))).toBe(1);
    const across = log.mock.calls
      .map((c) => String(c[0]))
      .filter((t) => t.startsWith('across screens, '));
    expect(across).toHaveLength(1);
    expect(across[0]).toMatch(/^across screens, c\n/);
    expect(across[0]).toContain('wider');
  });

  it('prints what differs across screens but passes it when each is a marked exception', async () => {
    const m = readManifest(
      manifest([
        { ...ok, name: 'a', url: 'a.html', mock: 'a.html' },
        { ...ok, name: 'b', url: 'b.html', mock: 'b.html' },
        { ...ok, name: 'c', url: 'c.html', mock: 'c.html' },
      ]),
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const base = grabWidths({ a: 100, b: 100, c: 160 });
    const marked = (async (url: string, ...rest: unknown[]) => {
      const got = await (
        base as unknown as (u: string, ...r: unknown[]) => Promise<{ screen: { items: object[] } }>
      )(url, ...rest);
      got.screen.items = got.screen.items.map((i) => ({
        ...i,
        ok: [{ rule: 'alike', reason: 'this one is wider on purpose' }],
      }));
      return got;
    }) as unknown as typeof capture;
    expect(await runStates(m, [], marked)).toBe(0);
    expect(log.mock.calls.some((c) => String(c[0]).startsWith('across screens, c'))).toBe(true);
  });
});
