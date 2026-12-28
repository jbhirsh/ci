import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parts } from '../../lib/test-parts.ts';
import { groupOf, importTable, ownSamples, parseLog, parseProfile } from './imports.ts';
import type { LoadLog, Profile } from './imports.ts';

const URLS = [
  '',
  'node:internal/modules/esm/loader',
  'file:///app/api/a.js',
  '/app/node_modules/p/i.js',
  'file:///app/node_modules/a/node_modules/@s/b/i.js',
  'file:///ci/probe/node/load.ts',
  'wasm://wasm/1',
];
const NAMES = ['(garbage collector)', '(program)', '(idle)', '(root)', 'f', ''];
const own = (file: string) => file.startsWith('/ci/');

// A tree of nodes, each under an earlier one, and samples of them.
const profileArb = fc
  .array(fc.tuple(fc.nat(), fc.constantFrom(...NAMES), fc.constantFrom(...URLS)), {
    minLength: 1,
    maxLength: 20,
  })
  .chain((specs) =>
    fc.record({
      nodes: fc.constant(
        specs.map(([p, functionName, url], i) => ({
          id: i + 1,
          functionName,
          url,
          parent: i === 0 ? null : (p % i) + 1,
        })),
      ),
      startTime: fc.integer({ min: 0, max: 1e6 }),
      span: fc.integer({ min: 0, max: 1e5 }),
      samples: fc.array(fc.tuple(fc.integer({ min: 1, max: specs.length }), fc.nat(5000)), {
        maxLength: 60,
      }),
    }),
  )
  .map(({ nodes, startTime, span, samples }): Profile => {
    const deltas = samples.map(([, d]) => d);
    return {
      nodes,
      startTime,
      endTime: startTime + deltas.reduce((a, b) => a + b, 0) + span,
      samples: samples.map(([id]) => id),
      timeDeltas: deltas,
    };
  });
const logArb = (p: Profile) =>
  fc
    .record({
      a: fc.integer({ min: p.startTime - 1000, max: p.endTime + 1000 }),
      b: fc.integer({ min: p.startTime - 1000, max: p.endTime + 1000 }),
      events: fc.array(
        fc.record({
          t: fc.integer({ min: p.startTime - 1000, max: p.endTime + 1000 }),
          kind: fc.constantFrom('resolve' as const, 'load' as const),
          url: fc.constantFrom(...URLS, 'node:fs'),
        }),
        { maxLength: 10 },
      ),
    })
    .map(({ a, b, events }): LoadLog => ({
      before: Math.min(a, b),
      after: Math.max(a, b),
      events,
      bytes: {},
    }));
const runArb = profileArb.chain((profile) => logArb(profile).map((log) => ({ profile, log })));

/** Each sample's time between the marks, counted apart from ownSamples. */
function windowed({ profile, log }: { profile: Profile; log: LoadLog }): number {
  const times: number[] = [];
  let t = profile.startTime;
  for (const d of profile.timeDeltas) times.push((t += d));
  return times.reduce((sum, at, i) => {
    if (at < log.before || at >= log.after) return sum;
    const end = i + 1 < times.length ? times[i + 1] : profile.endTime;
    return sum + Math.max(0, Math.min(end, log.after) - at);
  }, 0);
}

describe('ownSamples and importTable, for any profile and log', () => {
  it('never throw, and the owners plus no one add up to the samples between the marks', async () => {
    await fc.assert(
      fc.property(runArb, (run) => {
        const owners = ownSamples(run.profile, run.log, own);
        const sum = [...owners.values()].reduce((a, b) => a + b, 0);
        expect(sum).toBeCloseTo(windowed(run), 6);
        for (const [file, us] of owners) {
          expect(us).toBeGreaterThanOrEqual(0);
          if (file !== null) expect(own(file)).toBe(false);
        }
        const table = importTable([run], { root: '/app', own });
        const total = table.rows.reduce((a, r) => a + r.ms, table.unowned);
        expect(total).toBeCloseTo(windowed(run) / 1000, 2);
      }),
    );
  });

  it('gives nothing for a cut before the first sample', async () => {
    await fc.assert(
      fc.property(
        profileArb.filter((p) => p.samples.length > 0),
        (profile) => {
          const first = profile.startTime + profile.timeDeltas[0];
          const log = { before: first - 10, after: first, events: [], bytes: {} };
          expect(ownSamples(profile, log, own).size).toBe(0);
        },
      ),
    );
  });
});

describe('groupOf, for any nesting of node_modules', () => {
  it('names the innermost package', async () => {
    const name = fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/);
    const pkg = fc.oneof(
      name,
      fc.tuple(name, name).map(([s, n]) => `@${s}/${n}`),
    );
    await fc.assert(
      fc.property(fc.array(pkg, { minLength: 1, maxLength: 4 }), name, (chain, file) => {
        const p = `/app/${chain.map((c) => `node_modules/${c}`).join('/')}/${file}.js`;
        expect(groupOf(p, '/app')).toBe(chain[chain.length - 1]);
      }),
    );
  });
});

describe('parseProfile and parseLog, for any JSON', () => {
  it.each(parts(6))('never throw (part %i)', async () => {
    const shaped = fc.record(
      {
        nodes: fc.array(fc.oneof(fc.jsonValue(), fc.record({ id: fc.nat(5), children: fc.array(fc.nat(5)) }))),
        startTime: fc.oneof(fc.double(), fc.jsonValue()),
        endTime: fc.oneof(fc.double(), fc.jsonValue()),
        samples: fc.oneof(fc.array(fc.nat(5)), fc.jsonValue()),
        timeDeltas: fc.oneof(fc.array(fc.double()), fc.jsonValue()),
        before: fc.oneof(fc.double(), fc.jsonValue()),
        after: fc.oneof(fc.double(), fc.jsonValue()),
        events: fc.oneof(fc.array(fc.jsonValue()), fc.jsonValue()),
        bytes: fc.jsonValue(),
      },
      { requiredKeys: [] },
    );
    // Valid top fields, so the per-node checks are reached.
    const nodesOnly = fc.array(fc.nat(5), { maxLength: 10 }).chain((samples) =>
      fc.record({
        nodes: fc.array(
          fc.oneof(
            fc.jsonValue(),
            fc.record(
              {
                id: fc.oneof(fc.nat(5), fc.jsonValue()),
                callFrame: fc.oneof(fc.record({ functionName: fc.jsonValue(), url: fc.jsonValue() }), fc.jsonValue()),
                children: fc.oneof(fc.array(fc.oneof(fc.nat(5), fc.jsonValue())), fc.jsonValue()),
              },
              { requiredKeys: [] },
            ),
          ),
        ),
        startTime: fc.constant(0),
        endTime: fc.constant(100),
        samples: fc.constant(samples),
        timeDeltas: fc.constant(samples.map(() => 1)),
        before: fc.constant(0),
        after: fc.constant(100),
      }),
    );
    let reached = 0;
    await fc.assert(
      fc.property(nodesOnly, (value) => {
        const profile = parseProfile(value);
        if (profile) {
          reached += 1;
          for (const n of profile.nodes) {
            expect(typeof n.functionName).toBe('string');
            expect(typeof n.url).toBe('string');
          }
          ownSamples(profile, parseLog(value) as LoadLog, own);
        }
      }),
      {
        numRuns: 50,
        // One parsing profile, so inner checks run: random
        // nodes rarely line up with samples.
        examples: [
          [
            {
              nodes: [],
              startTime: 0,
              endTime: 100,
              samples: [],
              timeDeltas: [],
              before: 0,
              after: 100,
            },
          ],
        ],
      },
    );
    expect(reached).toBeGreaterThan(0);
    await fc.assert(
      fc.property(fc.oneof(fc.jsonValue(), shaped), (value) => {
        const profile = parseProfile(value);
        const log = parseLog(value);
        if (profile && log) ownSamples(profile, log, own);
      }),
      { numRuns: 50 },
    );
  });
});
