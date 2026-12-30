import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { command } from './cli.ts';
import type { Seams } from './cli.ts';
import type { capture } from './capture.ts';
import { readGate } from './gate.ts';
import { hashOf, stampOf } from './stamps.ts';
import type { Item, Screen } from './types.ts';

// The page's own crops are measured in a browser. crops.integration.test.ts holds `checkCrops`, on a page
// `pageHtml` made too. cli.more.test.ts holds that runPage reports its faults.
vi.mock('./crops.ts', async (orig) => ({
  ...(await orig<typeof import('./crops.ts')>()),
  checkCrops: () => Promise.resolve([]),
}));

afterEach(() => vi.restoreAllMocks());

const item = (id: string): Item => ({
  id,
  label: id,
  kind: 'text',
  key: id,
  box: { x: 0, y: 0, w: 100, h: 30 },
});
const screen = (items: Item[]): Screen => ({ width: 402, height: 300, items });
const grabOf =
  (items: Item[] = [item('a')]): typeof capture =>
  () =>
    Promise.resolve({ screen: screen(items), png: Buffer.from('png') });

function manifest(extra: object = {}, states: unknown[] = [{ name: 'a', url: 'b', notChecked: 'no mock' }]) {
  const dir = mkdtempSync(path.join(tmpdir(), 'cmd-'));
  const file = path.join(dir, 'states.json');
  writeFileSync(file, JSON.stringify({ out: 'results', states, ...extra }));
  return { file, out: path.join(dir, 'results'), dir };
}

/** the seams, with what each was called with */
function seams(over: Partial<Seams> = {}) {
  const calls = { coverage: [] as unknown[][], watch: [] as unknown[][], snap: [] as unknown[][] };
  const s: Seams = {
    grab: grabOf(),
    coverage: (...a) => Promise.resolve((calls.coverage.push(a), 0)),
    watch: (...a) => void calls.watch.push(a),
    snap: (...a) => Promise.resolve((calls.snap.push(a), '<html>x</html>')),
    ...over,
  };
  return { s, calls };
}
const quiet = () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  return { log, err };
};

describe('command: run', () => {
  it('runs every state, then judges the new html once, handing the manifest its reasons', async () => {
    quiet();
    const { file } = manifest({ coverageNotShown: { 'Menu: Open': 'no screen shows it' } });
    const { s, calls } = seams();
    expect(await command(['run', file], s)).toBe(0);
    expect(calls.coverage).toHaveLength(1);
    expect(calls.coverage[0][1]).toEqual({ 'Menu: Open': 'no screen shows it' });
    expect((calls.coverage[0][0] as { states: unknown[] }).states).toHaveLength(1);
  });

  it('fails when either the states or the coverage failed', async () => {
    quiet();
    const { file } = manifest();
    expect(await command(['run', file], seams({ coverage: () => Promise.resolve(1) }).s)).toBe(1);
    // a state with a finding nobody marked: an icon off centre
    const off: Item[] = [
      { ...item('row'), kind: 'box', box: { x: 0, y: 0, w: 100, h: 80 } },
      {
        ...item('icon'),
        kind: 'icon',
        container: 'row',
        centres: { x: false, y: true },
        box: { x: 0, y: 30, w: 20, h: 20 },
        ink: { x: 0, y: 28, w: 16, h: 20 },
      },
    ];
    expect(await command(['run', file], seams({ grab: grabOf(off) }).s)).toBe(1);
  });

  it('runs the states named alone, and leaves the coverage to a full run', async () => {
    quiet();
    const { file } = manifest({}, [
      { name: 'a', url: 'b', notChecked: 'x' },
      { name: 'b', url: 'b', notChecked: 'x' },
    ]);
    const { s, calls } = seams();
    expect(await command(['run', file, '--only', 'b'], s)).toBe(0);
    expect(calls.coverage).toEqual([]);
    expect(await command(['run', file, '--only', 'nope'], s)).toBe(2);
  });

  it('takes an empty --only for every state, and judges the coverage', async () => {
    quiet();
    const { file } = manifest();
    const { s, calls } = seams();
    expect(await command(['run', file, '--only', ''], s)).toBe(0);
    expect(calls.coverage).toHaveLength(1);
  });

  it('watches instead, when asked, and leaves the process running with no coverage', async () => {
    quiet();
    const { file } = manifest();
    const { s, calls } = seams();
    expect(await command(['run', file, '--watch'], s)).toBeUndefined();
    expect(calls.coverage).toEqual([]);
    expect(calls.watch).toHaveLength(1);
    expect(calls.watch[0][1]).toBe(s.grab);
    calls.watch.length = 0;
    await command(['run', file], s);
    expect(calls.watch).toEqual([]);
  });

  it('needs the states file', async () => {
    const { err } = quiet();
    expect(await command(['run'], seams().s)).toBe(2);
    expect(err).toHaveBeenCalledWith(expect.stringContaining('usage: see the header of'));
  });
});

describe('command: coverage', () => {
  it('judges the new html with the manifest, and returns its answer', async () => {
    quiet();
    const { file } = manifest({ coverageNotShown: { 'A: b': 'why not' } });
    const { s, calls } = seams({ coverage: () => Promise.resolve(1) });
    expect(await command(['coverage', file], s)).toBe(1);
    const again = seams();
    expect(await command(['coverage', file], again.s)).toBe(0);
    expect(again.calls.coverage[0][1]).toEqual({ 'A: b': 'why not' });
    expect(calls.coverage).toEqual([]);
  });

  it('needs the states file', async () => {
    quiet();
    const { s, calls } = seams();
    expect(await command(['coverage'], s)).toBe(2);
    expect(calls.coverage).toEqual([]);
  });
});

describe('command: snapshot', () => {
  it("freezes main's page into the file, at the phone's size unless told", async () => {
    const { log } = quiet();
    const dir = mkdtempSync(path.join(tmpdir(), 'snap-'));
    const out = path.join(dir, 'mock.html');
    const { s, calls } = seams();
    expect(await command(['snapshot', '--url', 'http://x/app', '--out', out], s)).toBe(0);
    expect(calls.snap[0]).toEqual(['http://x/app', [], 402, 874]);
    expect(readFileSync(out, 'utf8')).toBe('<html>x</html>');
    expect(log).toHaveBeenCalledWith(`wrote ${out} (14 bytes): edit only the feature in it`);
  });

  it('takes its own size and steps, and a local file as the address', async () => {
    quiet();
    const dir = mkdtempSync(path.join(tmpdir(), 'snap-'));
    const steps = path.join(dir, 'steps.json');
    writeFileSync(steps, JSON.stringify([{ click: '#a' }]));
    const { s, calls } = seams();
    await command(
      [
        'snapshot',
        '--url',
        'page.html',
        '--out',
        path.join(dir, 'm.html'),
        '--steps',
        steps,
        '--width',
        '1470',
        '--height',
        '956',
      ],
      s,
    );
    expect(calls.snap[0]).toEqual([expect.stringMatching(/^file:\/\/\/.*\/page\.html$/), [{ click: '#a' }], 1470, 956]);
  });

  it('needs both the address and the file', async () => {
    const { err } = quiet();
    const { s, calls } = seams();
    expect(await command(['snapshot', '--url', 'http://x'], s)).toBe(2);
    expect(err).toHaveBeenLastCalledWith('snapshot needs --url <main app> and --out <file.html>');
    expect(await command(['snapshot', '--out', 'x.html'], s)).toBe(2);
    expect(await command(['snapshot'], s)).toBe(2);
    expect(calls.snap).toEqual([]);
  });
});

describe('command: lint, page and round', () => {
  it('lints one state with the browser it is given, and says what is missing', async () => {
    const { err } = quiet();
    const dir = mkdtempSync(path.join(tmpdir(), 'cmd-'));
    const { s } = seams();
    expect(await command(['lint', '--url', 'u', '--name', 'edit', '--out', dir], s)).toBe(0);
    expect(readFileSync(path.join(dir, 'edit-lint.json'), 'utf8')).toContain('"name": "edit"');
    expect(await command(['lint', '--name', 'edit', '--out', dir], s)).toBe(2);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining('--url is needed'));
  });

  it('writes the page for a results folder, and needs the folder', async () => {
    const { err } = quiet();
    const dir = mkdtempSync(path.join(tmpdir(), 'cmd-'));
    const { s } = seams();
    await command(['lint', '--url', 'u', '--name', 'edit', '--out', dir], s);
    expect(await command(['page', dir, '--kind', 'build'], s)).toBe(0);
    expect(readFileSync(path.join(dir, 'index.html'), 'utf8')).toContain('<title>');
    expect(await command(['page'], s)).toBe(2);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining('usage: see the header of'));
  });

  it('closes a round, and needs the folder', async () => {
    const { err } = quiet();
    const dir = mkdtempSync(path.join(tmpdir(), 'cmd-'));
    const { s } = seams();
    await command(['lint', '--url', 'u', '--name', 'edit', '--out', dir], s);
    await command(['page', dir, '--kind', 'build'], s);
    const comments = path.join(dir, 'comments.json');
    writeFileSync(comments, '[]');
    expect(await command(['round', dir, '--comments', comments, '--threads', '0'], s)).toBe(0);
    expect(readGate(dir)?.round).toBe(2);
    expect(await command(['round'], s)).toBe(2);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining('usage: see the header of'));
  });

  it('says the usage for no command or one it does not know, and the reason for a failure', async () => {
    const { err } = quiet();
    const { s } = seams();
    expect(await command([], s)).toBe(2);
    expect(await command(['bogus', 'x'], s)).toBe(2);
    expect(err).toHaveBeenCalledTimes(2);
    expect(String(err.mock.calls[0][0])).toMatch(/^usage: see the header of .*cli\.ts$/);
    expect(await command(['run', '/no/such/states.json'], s)).toBe(2);
    expect(String(err.mock.calls[2][0])).toContain('no such file');
  });
});

describe('check-page', () => {
  const planFile = () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'plan-'));
    const file = path.join(dir, 'plan.html');
    writeFileSync(file, '<p>plan</p>');
    return file;
  };
  it('records a clean page so the hook lets exactly its bytes through, and a page with findings not', async () => {
    process.env.LAYOUT_LINT_STAMPS = mkdtempSync(path.join(tmpdir(), 'stamps-'));
    const { log, err } = quiet();
    const clean = planFile();
    expect(await command(['check-page', clean], seams({ grab: grabOf() }).s)).toBe(0);
    expect(stampOf(hashOf(readFileSync(clean)))).toEqual({ clean: true });
    expect(log.mock.calls.map(String)).toEqual([
      expect.stringMatching(/^The page was linted at 402px and 1470px:\n./),
      'clean: publish this file unchanged (any edit needs another check-page)',
    ]);
    expect(err).not.toHaveBeenCalled();
    log.mockClear();
    const off: Item[] = [
      { ...item('row'), kind: 'box', box: { x: 0, y: 0, w: 100, h: 80 } },
      {
        ...item('icon'),
        kind: 'icon',
        container: 'row',
        centres: { x: false, y: true },
        box: { x: 0, y: 30, w: 20, h: 20 },
        ink: { x: 0, y: 28, w: 16, h: 20 },
      },
    ];
    const bad = planFile();
    writeFileSync(bad, '<p>plan with a problem</p>');
    expect(await command(['check-page', bad], seams({ grab: grabOf(off) }).s)).toBe(1);
    expect(stampOf(hashOf(readFileSync(bad)))).toEqual({ clean: false });
    expect(log).toHaveBeenCalledTimes(1);
    expect(err.mock.calls).toEqual([
      ['the page has findings: fix them, run check-page again, then publish this file unchanged'],
    ]);
  });
});

describe('command: run --views', () => {
  const states = [
    { name: 'phone-a', url: 'b', width: 402, notChecked: 'x' },
    { name: 'phone-default', url: 'b', notChecked: 'x' },
    { name: 'desk-a', url: 'b', width: 1470, notChecked: 'x' },
    { name: 'tablet-edge', url: 'b', width: 768, notChecked: 'x' },
    { name: 'desk-edge', url: 'b', width: 769, notChecked: 'x' },
  ];
  const ran = async (...flags: string[]) => {
    quiet();
    const { file, out } = manifest({}, states);
    const code = await command(['run', file, ...flags], seams().s);
    return {
      code,
      done: readdirSync(out)
        .filter((f) => f.endsWith('-lint.json'))
        .sort(),
    };
  };
  it('runs the phone screens first, and the desktop ones on their own, with no coverage pass', async () => {
    const phone = await ran('--views', 'phone');
    expect(phone.done).toEqual(['phone-a-lint.json', 'phone-default-lint.json', 'tablet-edge-lint.json']);
    const desk = await ran('--views', 'desktop');
    expect(desk.done).toEqual(['desk-a-lint.json', 'desk-edge-lint.json']);
    const { s, calls } = seams();
    const { file } = manifest({}, states);
    await command(['run', file, '--views', 'phone'], s);
    expect(calls.coverage).toHaveLength(0);
  });
  it('narrows to the states named, and refuses a view that is not one or has no state', async () => {
    expect((await ran('--views', 'phone', '--only', 'phone-a,desk-a')).done).toEqual(['phone-a-lint.json']);
    quiet();
    const { file } = manifest({}, states);
    expect(await command(['run', file, '--views', 'tablet'], seams().s)).toBe(2);
    expect(await command(['run', file, '--views', 'phone', '--only', 'desk-a'], seams().s)).toBe(2);
    const only = manifest({}, [states[2]]);
    expect(await command(['run', only.file, '--views', 'phone'], seams().s)).toBe(2);
  });
});
