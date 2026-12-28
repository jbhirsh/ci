import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { median } from '../results.ts';
import { childEnv, medianRows } from './run.ts';
import type { Measurement } from '../results.ts';

const NAME = fc.constantFrom('PATH', 'HOME', 'DEV_DB_PATH', 'SECRET', 'A', 'B');

describe('childEnv, for any environment and names', () => {
  it('passes exactly PATH, HOME and the listed names that are set, as they are', async () => {
    await fc.assert(
      fc.property(fc.dictionary(NAME, fc.string()), fc.array(NAME), (env: Record<string, string>, names) => {
        const { env: out, missing } = childEnv(env, names);
        const allowed = new Set(['PATH', 'HOME', ...names]);
        for (const [name, value] of Object.entries(out)) {
          expect(allowed.has(name)).toBe(true);
          expect(value).toBe(env[name]);
        }
        for (const name of allowed) if (name in env) expect(out[name]).toBe(env[name]);
        for (const name of missing) {
          expect(names).toContain(name);
          expect(name in env).toBe(false);
        }
      }),
    );
  });
});

const ms = fc.double({ min: 0, max: 1e6, noNaN: true, noDefaultInfinity: true });
const row = fc.record(
  {
    name: fc.constantFrom('Games', 'Session'),
    phase: fc.constantFrom('loaded', 'total', 'field.games'),
    start: fc.constant('cold' as const),
    ms,
    calls: fc.nat(50),
    atMs: ms,
  },
  { requiredKeys: ['name', 'phase', 'start', 'ms'] },
);

describe('medianRows, for any runs', () => {
  it('gives one row per request and phase, its ms the median of theirs, in range', async () => {
    await fc.assert(
      fc.property(fc.array(fc.array(row, { maxLength: 6 }), { maxLength: 9 }), (runs) => {
        const rows = medianRows(runs);
        const all = runs.flat();
        const keys = rows.map((r) => `${r.name} ${r.phase}`);
        expect(new Set(keys).size).toBe(keys.length);
        expect(new Set(all.map((r) => `${r.name} ${r.phase}`)).size).toBe(rows.length);
        for (const r of rows) {
          const mine = all.filter((m: Measurement) => m.name === r.name && m.phase === r.phase);
          expect(r.ms).toBe(median(mine.map((m) => m.ms)));
          expect(r.ms).toBeGreaterThanOrEqual(Math.min(...mine.map((m) => m.ms)));
          expect(r.ms).toBeLessThanOrEqual(Math.max(...mine.map((m) => m.ms)));
          if (mine.some((m) => m.calls !== undefined)) expect(r.calls).toBeDefined();
          else expect(r.calls).toBeUndefined();
        }
      }),
    );
  });
});
