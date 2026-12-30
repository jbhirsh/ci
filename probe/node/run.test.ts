import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { childEnv, importNotes, medianRows, profiledRun, timedRun } from './run.ts';
import type { Measurement } from '../results.ts';
import { ANSWER, app, probe } from './test-run.ts';

describe('run, when measuring breaks', () => {
  it('fails with no entry built, or no settings', async () => {
    const root = app(ANSWER, { entry: 'out/missing.mjs' });
    expect((await probe(root)).results.notes).toEqual([
      "measuring broke: probe-node.entry: out/missing.mjs isn't there: build the app's server code before the probe",
    ]);
    const none = mkdtempSync(path.join(tmpdir(), 'probe-node-none-'));
    expect((await probe(none)).results.notes).toEqual([
      'measuring broke: .github/ci.json has no probe-node key: nothing to probe',
    ]);
  });
});

describe('childEnv', () => {
  it('passes PATH, HOME and the names listed, and says which listed ones are unset', () => {
    expect(childEnv({ PATH: '/bin', HOME: '/h', A: '1', B: '2' }, ['A', 'C'])).toEqual({
      env: { PATH: '/bin', HOME: '/h', A: '1' },
      missing: ['C'],
    });
    expect(childEnv({}, [])).toEqual({ env: {}, missing: [] });
  });
});

describe('medianRows', () => {
  it('gives each phase the median of its runs, and each number the median of those that carry it', () => {
    const row = (phase: string, ms: number, more: Partial<Measurement> = {}): Measurement => ({
      name: 'Games',
      phase,
      start: 'cold',
      ms,
      ...more,
    });
    expect(
      medianRows([
        [row('loaded', 1600), row('field.games', 20, { label: 'Query.games', calls: 1, atMs: 3 })],
        [row('loaded', 1500), row('field.games', 30, { atMs: 5 })],
        [row('loaded', 1700)],
      ]),
    ).toEqual([row('loaded', 1600), row('field.games', 25, { label: 'Query.games', calls: 1, atMs: 4 })]);
  });
});

describe('importNotes', () => {
  it('names the slowest few, with their files and sizes, then what no module owns', () => {
    const rows = [
      { name: 'drizzle-orm', ms: 412, files: 38, bytes: 1.5 * 1024 * 1024 },
      { name: 'api/graphql.js', ms: 12, files: 1, bytes: 4096 },
      { name: 'tiny', ms: 1, files: 1, bytes: 10 },
    ];
    expect(importNotes({ rows, unowned: 80, loadMs: 1820 }, 2)).toEqual([
      'imports: loading the entry took 1.8s under the profiler (the median of 3 load-only runs, which the profiler slows; the cold rows come from the timed runs); the slowest 2:',
      'import: drizzle-orm 412ms (38 files, 1.5 MB)',
      'import: api/graphql.js 12ms (1 file, 4 KB)',
      "import: no module's (garbage collection, the profiler's own, Node before the first hook) 80ms",
    ]);
  });
});

describe('run, on the edges of what it reads and reports', () => {
  it('discards only the first run', async () => {
    let n = 0;
    const timeOne: typeof timedRun = () =>
      Promise.resolve({
        rows: [{ name: 'Games', phase: 'total', start: 'cold', ms: ++n * 100 }],
      });
    const profileOne: typeof profiledRun = () => Promise.resolve({ problem: 'no more' });
    const { results } = await probe(app(ANSWER), {}, { timeOne, profileOne });
    // Runs 2 to 10 are kept: the median of 200..1000 is 600, not 550 (all ten) or 100 (the first).
    expect(results.measurements.map((m) => m.ms)).toEqual([600]);
  });
});

describe('importNotes sizes, at their thresholds', () => {
  it.each([
    [1023, '1023 B'],
    [1024, '1 KB'],
    [1024 * 1024 - 1, '1024 KB'],
    [1024 * 1024, '1.0 MB'],
  ])('writes %d bytes as %s', (bytes, written) => {
    const notes = importNotes({
      rows: [{ name: 'm', ms: 1, files: 2, bytes }],
      unowned: 0,
      loadMs: 5,
    });
    expect(notes[1]).toBe(`import: m 1ms (2 files, ${written})`);
  });
});

describe('medianRows, on labels', () => {
  it('takes the first label there is, from whichever run has it, and none when none has', () => {
    const row = (label?: string): Measurement => ({
      name: 'Games',
      phase: 'f',
      start: 'cold',
      ms: 1,
      ...(label === undefined ? {} : { label }),
    });
    expect(medianRows([[row()], [row('Query.games')]])).toStrictEqual([row('Query.games')]);
    expect(medianRows([[row()], [row()]])).toStrictEqual([row()]);
  });
});
