import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RoundComment } from './gate.ts';
import { gateOf, markPublished, problems, readGate, stamp, startRound, writeGate } from './gate.ts';
import { lintState } from './state.ts';
import type { capture } from './capture.ts';
import type { Item } from './types.ts';

const item = (over: Partial<Item> = {}): Item =>
  ({
    id: 'a',
    key: 'a',
    label: 'a',
    kind: 'control',
    box: { x: 0, y: 0, w: 100, h: 50 },
    ...over,
  }) as Item;
const grab = (build: Item[], mock: Item[]) =>
  (async (url: string, ...rest: unknown[]) => ({
    // the harder conditions measure a screen that breaks nothing: the slips here are the plain state's
    screen: {
      width: 402,
      height: 300,
      items: rest[8] !== undefined ? [] : url.endsWith('/mock') ? mock : build,
    },
    png: Buffer.from(url),
  })) as unknown as typeof capture;
const dir = () => mkdtempSync(path.join(tmpdir(), 'gate-m-'));
// a control that runs off the screen's right edge: one finding that fails
const bad = () => item({ box: { x: 380, y: 0, w: 100, h: 50 } });

async function state(build: Item[], mock: Item[], drift = true) {
  const out = dir();
  await lintState(
    { name: 's', out, url: 'build', mock: 'mock', main: 'main', drift },
    grab(build, mock),
  );
  return { out, g: stamp(out) };
}

describe('problems by page kind', () => {
  it('counts a slip in the build for a build or screens page only', async () => {
    const { out, g } = await state([bad()], [item()]);
    expect(problems(out, g, 'mock')).toEqual([]);
    expect(problems(out, g, 'build')).toEqual(['s: 1 unresolved in the build']);
    expect(problems(out, g, 'screens')).toEqual([
      's: 1 unresolved in the build',
      's: 1 unresolved drift from the mock',
    ]);
  });
  it('counts a slip in the mock for a mock or screens page only', async () => {
    const { out, g } = await state([item()], [bad()]);
    expect(problems(out, g, 'mock')).toEqual(['s: 1 unresolved in the mock']);
    expect(problems(out, g, 'build')).toEqual([]);
    expect(problems(out, g, 'screens')).toEqual([
      's: 1 unresolved in the mock',
      's: 1 unresolved drift from the mock',
    ]);
  });
  it('counts both sides, each by itself', async () => {
    const { out, g } = await state([bad()], [bad()]);
    expect(problems(out, g, 'screens')).toEqual([
      's: 1 unresolved in the mock',
      's: 1 unresolved in the build',
    ]);
  });
  it('counts a missing item as drift, and not as a slip of the build', async () => {
    const { out, g } = await state(
      [item(), item({ id: 'z', key: 'z', box: { x: 0, y: 60, w: 100, h: 50 } })],
      [item()],
    );
    expect(problems(out, g, 'screens')).toEqual(['s: 1 unresolved drift from the mock']);
  });
  it('leaves open findings out when asked, keeping only what makes results untrustworthy', async () => {
    const { out, g } = await state([bad()], [bad()]);
    expect(problems(out, g, 'screens', false)).toEqual([]);
  });
  it('says drift was not measured for a result run without it, on a screens page', async () => {
    const { out, g } = await state([item()], [item()], false);
    expect(problems(out, g, 'screens')).toEqual([
      "s: drift (missing and extra items) wasn't measured: use run",
    ]);
    expect(problems(out, g, 'mock')).toEqual([]);
    expect(problems(out, g, 'build')).toEqual([]);
  });
  it('asks for a mock on a mock or screens page, not a build page', async () => {
    const out = dir();
    await lintState({ name: 's', out, url: 'build' }, grab([item()], []));
    const g = stamp(out);
    const why = 's: no mock was measured and none is marked not checked';
    expect(problems(out, g, 'mock')).toEqual([why]);
    expect(problems(out, g, 'screens')).toEqual([why]);
    expect(problems(out, g, 'build')).toEqual([]);
    g.notChecked.s = 'no source';
    expect(problems(out, g, 'screens')).toEqual([]);
  });
  it('asks for main on a mock or screens page, not a build page', async () => {
    const out = dir();
    await lintState(
      { name: 's', out, url: 'build', mock: 'mock', drift: true },
      grab([item()], [item()]),
    );
    const g = stamp(out);
    const why = (n: string) =>
      `${n}: main was not captured, so the mock was not held to it outside the feature: use run with "main" set`;
    expect(problems(out, g, 'mock')).toEqual([why('s')]);
    expect(problems(out, g, 'screens')).toEqual([why('s')]);
    expect(problems(out, g, 'build')).toEqual([]);
  });
  it('reports a state whose result file is not one, and goes on to the next', async () => {
    const { out, g } = await state([item()], [item()]);
    writeFileSync(path.join(out, 'zz-lint.json'), '{}');
    const found = problems(out, g, 'build');
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('zz: ');
    expect(found[0]).toContain('is not a layout lint result');
  });
  it('reads only the lint results of a folder, and stamps each with 16 digits', async () => {
    const { out, g } = await state([item()], [item()]);
    writeFileSync(path.join(out, 'notes.txt'), 'x');
    writeFileSync(path.join(out, 'other.json'), '{}');
    expect(problems(out, g, 'build')).toEqual([]);
    expect(Object.keys(stamp(out).stamps)).toEqual(['s']);
    expect(g.stamps.s).toMatch(/^[0-9a-f]{16}$/);
  });
  it('flags a state stamped never, and one changed since', async () => {
    const { out } = await state([item()], [item()]);
    const g = gateOf(out);
    g.stamps = {};
    expect(problems(out, g, 'build')).toEqual(['s: changed since it was last run, run it again']);
  });
});

describe('readGate shapes', () => {
  const ok = () => ({ page: 'p', kind: 'screens', round: 1, published: 0, stamps: {}, rounds: [] });
  const read = (v: unknown) => {
    const out = dir();
    writeFileSync(path.join(out, 'gate.json'), JSON.stringify(v));
    return readGate(out);
  };
  it('reads a whole gate, adding the empty notChecked', () => {
    expect(read(ok())).toEqual({ ...ok(), notChecked: {} });
    expect(read({ ...ok(), notChecked: { s: 'why' } })?.notChecked).toEqual({ s: 'why' });
    expect(read({ ...ok(), kind: 'mock' })?.kind).toBe('mock');
    expect(read({ ...ok(), kind: 'build' })?.kind).toBe('build');
  });
  it('refuses each part that is missing or of the wrong type', () => {
    expect(read(null)).toBeNull();
    expect(read({ ...ok(), page: undefined })).toBeNull();
    expect(read({ ...ok(), page: 3 })).toBeNull();
    expect(read({ ...ok(), round: 1.5 })).toBeNull();
    expect(read({ ...ok(), round: '1' })).toBeNull();
    expect(read({ ...ok(), published: undefined })).toBeNull();
    expect(read({ ...ok(), published: 0.5 })).toBeNull();
    expect(read({ ...ok(), stamps: undefined })).toBeNull();
    expect(read({ ...ok(), stamps: 'x' })).toBeNull();
    expect(read({ ...ok(), kind: 'nope' })).toBeNull();
    expect(read({ ...ok(), kind: undefined })).toBeNull();
    expect(read({ ...ok(), rounds: 'x' })).toBeNull();
    expect(read({ ...ok(), rounds: undefined })).toBeNull();
  });
  it('is nothing for a file that is not JSON', () => {
    const out = dir();
    writeFileSync(path.join(out, 'gate.json'), '{');
    expect(readGate(out)).toBeNull();
  });
});

describe('startRound in detail', () => {
  const good: RoundComment = {
    state: 's',
    text: 'off centre',
    outcome: 'rule-bug',
    note: 'centred',
  };
  const open = async () => (await state([item()], [item()])).out;
  const fails = async (list: unknown[], threads = 1) => {
    const out = await open();
    try {
      startRound(out, list as RoundComment[], threads);
    } catch (e) {
      return (e as Error).message;
    }
    return 'ok';
  };
  it('needs a comment for every thread, and allows more', async () => {
    expect(await fails([good], 2)).toBe(
      'the page has 2 comment threads and the list has 1: classify every one',
    );
    expect(await fails([good], 1)).toBe('ok');
    expect(await fails([good, good], 1)).toBe('ok');
    expect(await fails([], 0)).toBe('ok');
    expect(await fails('x' as unknown as unknown[], 1)).toBe(
      'the page has 1 comment threads and the list has 0: classify every one',
    );
  });
  it('numbers the comment that is wrong from 1', async () => {
    expect(await fails([{ ...good, text: '' }])).toBe('comment 1: needs its text');
    expect(await fails([good, { ...good, text: '' }], 2)).toBe('comment 2: needs its text');
    expect(await fails([good, good, { ...good, state: 'zz' }], 3)).toBe(
      'comment 3: "zz" is not a state of this page',
    );
  });
  it('wants words in the text', async () => {
    expect(await fails([null])).toBe('comment 1: needs its text');
    expect(await fails([{ ...good, text: 5 }])).toBe('comment 1: needs its text');
    expect(await fails([{ ...good, text: '   ' }])).toBe('comment 1: needs its text');
    expect(await fails([{ ...good, text: undefined }])).toBe('comment 1: needs its text');
  });
  it('names the outcomes allowed', async () => {
    expect(await fails([{ ...good, outcome: 'x' }])).toBe(
      'comment 1: outcome is one of rule-bug, new-rule, no-rule',
    );
    expect(await fails([{ ...good, outcome: 'no-rule' }])).toBe('ok');
  });
  it('wants a rule for a new rule, and a note for any other outcome', async () => {
    const nr = { ...good, outcome: 'new-rule', note: undefined };
    expect(await fails([{ ...nr, rule: '  ' }])).toBe(
      'comment 1: a new-rule comment says what the rule would measure',
    );
    expect(await fails([nr])).toBe(
      'comment 1: a new-rule comment says what the rule would measure',
    );
    expect(await fails([{ ...nr, rule: 'measure x' }])).toBe('ok');
    expect(await fails([{ ...good, note: '  ' }])).toBe(
      'comment 1: say in a note which rule should have caught it, or why none can',
    );
    expect(await fails([{ ...good, note: undefined }])).toContain('say in a note');
    expect(await fails([{ ...good, outcome: 'no-rule', note: ' ' }])).toContain('say in a note');
  });
  it('closes the round it was in and opens the next', async () => {
    const out = await open();
    const g = startRound(out, [good], 1);
    expect(g.rounds).toEqual([{ n: 1, threads: 1, comments: [good] }]);
    expect(g.round).toBe(2);
    expect(readGate(out)?.round).toBe(2);
  });
  it('is marked published in the round that is open', async () => {
    const out = await open();
    const g = startRound(out, [good], 1);
    markPublished(out, g);
    expect(readGate(out)?.published).toBe(2);
    writeGate(out, { ...g, published: 0 });
    expect(readGate(out)?.published).toBe(0);
  });
});
