import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { importOnly } from '../lib/test-script.ts';
import {
  RECORD_VERSION,
  contextHash,
  currentContext,
  main,
  nextRecord,
  parseRecord,
  plan,
  readPlan,
  summaryNote,
} from './carry.ts';

const SHA1 = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);
const SHA256 = 'd'.repeat(64);
/** Strings that look like a commit or patch-id but aren't one, and a list holding one. */
const NOT_IDS: unknown[] = [
  `z${SHA1}`,
  `${SHA1}z`,
  `z${SHA256}`,
  `${SHA256}z`,
  `${SHA256}0`,
  'z'.repeat(64),
  'a',
  [SHA1],
];
const CONTEXT = 'c'.repeat(64);

describe('the record', () => {
  const record = {
    version: RECORD_VERSION,
    context: CONTEXT,
    files: { 'a.ts': { patchId: SHA1, sha: SHA2 } },
  };

  it('round-trips', () => {
    expect(parseRecord(JSON.stringify(record))).toEqual(record);
  });

  it.each([
    ['missing', null],
    ['not JSON', '{"version": 1,'],
    ['an array', '[]'],
    ['another version', JSON.stringify({ ...record, version: 2 })],
    ['a short context', JSON.stringify({ ...record, context: 'abc' })],
    ['files not an object', JSON.stringify({ ...record, files: [] })],
    ['an entry not an object', JSON.stringify({ ...record, files: { 'a.ts': 'x' } })],
    [
      'a patch-id that is not hex',
      JSON.stringify({
        ...record,
        files: { 'a.ts': { patchId: `$(rm -rf /)${SHA1}`, sha: SHA2 } },
      }),
    ],
    ['a sha missing', JSON.stringify({ ...record, files: { 'a.ts': { patchId: SHA1 } } })],
    ['an empty path', JSON.stringify({ ...record, files: { '': { patchId: SHA1, sha: SHA2 } } })],
  ])('is thrown away whole when %s, so everything is read', (_, text) => {
    expect(parseRecord(text)).toBeNull();
    expect(plan({ 'a.ts': SHA1 }, parseRecord(text), CONTEXT).carried).toEqual({});
  });

  describe('with as many entries as a PR can have files', () => {
    const entry = JSON.stringify({ patchId: SHA1, sha: SHA2 });
    // Joined as text: writing so many objects as JSON takes longer than reading them.
    const recordOf = (n: number) =>
      JSON.stringify({ ...record, files: 'FILES' }).replace(
        '"FILES"',
        `{${Array.from({ length: n }, (_, i) => `"f${i}":${entry}`).join(',')}}`,
      );
    it('is kept', () => {
      const kept = parseRecord(recordOf(20000));
      expect(Object.keys(kept?.files ?? {})).toHaveLength(20000);
    });
    it('is thrown away with one more', () => {
      expect(parseRecord(recordOf(20001))).toBeNull();
    });
  });

  it('takes a SHA-256 patch-id and commit as well as a SHA-1 one', () => {
    const both = { ...record, files: { 'a.ts': { patchId: SHA256, sha: SHA256 } } };
    expect(parseRecord(JSON.stringify(both))).toEqual(both);
  });

  it.each(NOT_IDS)('is thrown away for a patch-id or a commit of %j', (bad) => {
    for (const entry of [
      { patchId: bad, sha: SHA2 },
      { patchId: SHA1, sha: bad },
    ]) {
      expect(parseRecord(JSON.stringify({ ...record, files: { 'a.ts': entry } }))).toBeNull();
    }
  });

  it('is thrown away when its files are a number', () => {
    expect(parseRecord(JSON.stringify({ ...record, files: 5 }))).toBeNull();
  });

  it('never throws on any input, and keeps only well-formed records', async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.string(), fc.json()), (text) => {
        const parsed = parseRecord(text);
        expect(!parsed || parsed.version === RECORD_VERSION).toBe(true);
      }),
    );
  });

  it("doesn't let a prototype key stand in for a file", () => {
    const parsed = parseRecord(JSON.stringify(record));
    expect(plan({ toString: SHA1 }, parsed, CONTEXT).carried).toEqual({});
  });
});

describe('plan and nextRecord', () => {
  it('carries a file read under the same context with the same patch-id, keeping when it was read', () => {
    const first = nextRecord(plan({ 'a.ts': SHA1, 'b.ts': SHA2 }, null, CONTEXT), SHA1);
    expect(first.files['a.ts']).toEqual({ patchId: SHA1, sha: SHA1 });
    const second = plan({ 'a.ts': SHA1, 'b.ts': SHA1 }, first, CONTEXT);
    expect(second.carried).toEqual({ 'a.ts': { patchId: SHA1, sha: SHA1 } });
    // The next review reads b.ts at SHA2; a.ts keeps SHA1, when it was read.
    expect(nextRecord(second, SHA2).files).toEqual({
      'a.ts': { patchId: SHA1, sha: SHA1 },
      'b.ts': { patchId: SHA1, sha: SHA2 },
    });
  });

  it('carries nothing under another context', () => {
    const record = nextRecord(plan({ 'a.ts': SHA1 }, null, CONTEXT), SHA1);
    expect(plan({ 'a.ts': SHA1 }, record, 'd'.repeat(64)).carried).toEqual({});
  });

  it('drops a file the PR no longer changes, and one with no patch-id', () => {
    const record = nextRecord(plan({ 'a.ts': SHA1, 'gone.ts': SHA2 }, null, CONTEXT), SHA1);
    const next = nextRecord(plan({ 'a.ts': SHA1, 'mode.sh': null }, record, CONTEXT), SHA2);
    expect(Object.keys(next.files)).toEqual(['a.ts']);
  });
});

describe('the context', () => {
  it('changes only with the base branch, voiding every carry-over', () => {
    const before = contextHash({ base: 'main' });
    expect(before).toMatch(/^[0-9a-f]{64}$/);
    expect(currentContext({ base: 'main' })).toBe(before);
    const after = contextHash({ base: 'develop' });
    expect(after).not.toBe(before);
    const record = nextRecord(plan({ 'a.ts': SHA1 }, null, before), SHA1);
    expect(plan({ 'a.ts': SHA1 }, record, after).carried).toEqual({});
  });
});

describe('readPlan', () => {
  it('reads back a plan, and nothing from a missing or malformed one', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'plan-'));
    const file = path.join(dir, 'plan.json');
    const p = plan({ 'a.ts': SHA1, 'b.ts': null }, null, CONTEXT);
    writeFileSync(file, JSON.stringify(p));
    expect(readPlan(file)).toEqual(p);
    expect(readPlan(undefined)).toBeNull();
    expect(readPlan(path.join(dir, 'none.json'))).toBeNull();
    writeFileSync(file, JSON.stringify({ ...p, patchIds: { 'a.ts': 'not hex' } }));
    expect(readPlan(file)).toBeNull();
    for (const patchIds of [{ 'a.ts': SHA1, 'b.ts': 'not hex' }, { 'a.ts': 123 }, []]) {
      writeFileSync(file, JSON.stringify({ ...p, patchIds }));
      expect(readPlan(file)).toBeNull();
    }
    writeFileSync(file, JSON.stringify({ ...p, carried: [] }));
    expect(readPlan(file)).toBeNull();
    writeFileSync(file, '[]');
    expect(readPlan(file)).toBeNull();
  });
});

describe('summaryNote', () => {
  it('names each carried file and the commit it was read at', () => {
    const p = plan({ 'a.ts': SHA1, 'b.ts': SHA2 }, null, CONTEXT);
    expect(summaryNote(p)).toBe('Claude Review: all 2 changed file(s) to be read.');
    const carried = { ...p, carried: { 'a.ts': { patchId: SHA1, sha: SHA2 } } };
    expect(summaryNote(carried)).toBe(
      [
        'Claude Review: 1 of 2 changed file(s) carried over from earlier reviews (same patch-id), 1 to read:',
        '',
        '- `a.ts`, read at bbbbbbb',
      ].join('\n'),
    );
    expect(summaryNote(carried, 4)).toContain('1 to read (and 4 deleted, which a listing of the diff covers):');
  });
});

describe('main', () => {
  it('saves the record into folders it makes, at a SHA-256 head too', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'carry-'));
    const env = {
      RECORD: path.join(dir, 'r', 's', 'record.json'),
      PLAN: path.join(dir, 'plan.json'),
      HEAD_SHA: SHA256,
    };
    writeFileSync(env.PLAN, JSON.stringify(plan({ 'a.ts': SHA1 }, null, CONTEXT)));
    expect(main('save', env, dir)).toEqual({ note: '', carried: [], removed: [] });
    expect(parseRecord(readFileSync(env.RECORD, 'utf8'))?.files).toEqual({
      'a.ts': { patchId: SHA1, sha: SHA256 },
    });
  });

  it('refuses to save without a plan or a head commit, and an unknown command', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'carry-'));
    const env = { RECORD: path.join(dir, 'record.json'), PLAN: path.join(dir, 'plan.json') };
    expect(() => main('save', { ...env, HEAD_SHA: SHA1 }, dir)).toThrow('no plan to save');
    writeFileSync(env.PLAN, JSON.stringify(plan({}, null, CONTEXT)));
    for (const head of ['HEAD', ...NOT_IDS.filter((id) => typeof id === 'string')]) {
      expect(() => main('save', { ...env, HEAD_SHA: head }, dir)).toThrow('no plan to save');
    }
    expect(existsSync(env.RECORD)).toBe(false);
    expect(() => main('push', env, dir)).toThrow('usage');
    expect(() => main('plan', {}, dir)).toThrow('RECORD and PLAN must be set');
    expect(() => main('plan', { RECORD: env.RECORD }, dir)).toThrow('RECORD and PLAN must be set');
    expect(() => main('plan', { PLAN: env.PLAN }, dir)).toThrow('RECORD and PLAN must be set');
  });
});

describe('the command line', () => {
  // Run in process, so Stryker sees its lines run (lib/test-script.ts).
  const script = path.join(import.meta.dirname, 'carry.ts');

  it('runs no command line when imported', async () => {
    expect(await importOnly(script)).toBe(undefined);
  });
});
