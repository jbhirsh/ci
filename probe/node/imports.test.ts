import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fileOf, groupOf, importTable, ownSamples, parseLog, parseProfile } from './imports.ts';
import type { LoadLog, Profile } from './imports.ts';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const own = (file: string) => file.startsWith('/ci/');

/**
 * A profile of one stack per sample, each a list of [functionName, url]
 * from the root down, one sample a ms from t=1000 µs.
 */
function profile(stacks: [string, string][][]): Profile {
  const nodes: Profile['nodes'] = [{ id: 1, functionName: '(root)', url: '', parent: null }];
  const samples = stacks.map((stack) => {
    let parent = 1;
    for (const [functionName, url] of stack) {
      const id = nodes.length + 1;
      nodes.push({ id, functionName, url, parent });
      parent = id;
    }
    return parent;
  });
  return {
    nodes,
    startTime: 0,
    endTime: 1000 + stacks.length * 1000,
    samples,
    timeDeltas: samples.map(() => 1000),
  };
}

describe('the example profile (a real load-only run)', () => {
  const p = parseProfile(fixture('load.cpuprofile')) as Profile;
  const log = parseLog(fixture('load.json')) as LoadLog;

  it('names the package that did the work first, then the app file', () => {
    const table = importTable([{ profile: p, log }], { root: '/app', own });
    expect(table.rows.map((r) => [r.name, r.files, r.bytes])).toEqual([
      ['fake', 1, 65],
      ['out/entry.mjs', 1, 359],
    ]);
    expect(table.rows[0].ms).toBeGreaterThan(table.rows[1].ms);
    expect(table.loadMs).toBeCloseTo((log.after - log.before) / 1000);
    // Every sample between the marks is someone's or no one's, and never more than the import.
    const total = table.rows.reduce((sum, r) => sum + r.ms, table.unowned);
    expect(total).toBeGreaterThan(0.8 * table.loadMs);
    expect(total).toBeLessThanOrEqual(table.loadMs + 0.01);
  });

  it("owns each sample as the frame walk and the hooks say, never the driver's own files", () => {
    const owners = ownSamples(p, log, own);
    expect([...owners.keys()]).toEqual([
      '/app/out/entry.mjs',
      '/app/node_modules/fake/index.js',
      null,
    ]);
    expect(owners.get('/app/out/entry.mjs')).toBeCloseTo(2923.227, 3);
    expect(owners.get('/app/node_modules/fake/index.js')).toBe(25388);
    expect(owners.get(null)).toBe(4383);
    expect(importTable([{ profile: p, log }], { root: '/app', own })).toEqual({
      rows: [
        { name: 'fake', ms: 25.388, files: 1, bytes: 65 },
        { name: 'out/entry.mjs', ms: 2.923, files: 1, bytes: 359 },
      ],
      unowned: 4.383,
      loadMs: 33.242,
    });
  });
});

describe('ownSamples', () => {
  const log = (events: LoadLog['events'], before = 0, after = 1e9): LoadLog => ({
    before,
    after,
    events,
    bytes: {},
  });
  const app = 'file:///app/a.js';
  const pkg = 'file:///app/node_modules/p/index.js';

  it('owns a sample by its nearest file frame, past node:, native and the driver’s own', () => {
    const p = profile([
      [
        ['top', app],
        ['load', 'file:///ci/probe/node/load.ts'],
        ['compile', 'node:internal/modules/cjs/loader'],
        ['native', ''],
      ],
      [['f', '/app/node_modules/q/i.js']],
    ]);
    expect(ownSamples(p, log([]), own)).toEqual(
      new Map([
        ['/app/a.js', 1000],
        ['/app/node_modules/q/i.js', 1000],
      ]),
    );
  });

  it("gives the loader's samples to the file whose resolve or load last began", () => {
    const loader: [string, string][] = [['link', 'node:internal/modules/esm/module_job']];
    const p = profile([loader, loader, loader, loader]);
    // Samples at 1000, 2000, 3000, 4000 µs.
    const owners = ownSamples(
      p,
      log([
        { t: 1500, kind: 'resolve', url: app },
        { t: 2500, kind: 'resolve', url: 'node:fs' },
        { t: 2900, kind: 'load', url: pkg },
      ]),
      own,
    );
    expect(owners).toEqual(
      new Map([
        // Before the first hook event: no one's.
        [null, 1000],
        // A builtin's resolve names no file and changes no owner.
        ['/app/a.js', 1000],
        ['/app/node_modules/p/index.js', 2000],
      ]),
    );
  });

  it('reads the hook events in time order, however the log lists them', () => {
    const loader: [string, string][] = [['link', 'node:internal/modules/esm/module_job']];
    const p = profile([loader, loader, loader]);
    // Samples at 1000, 2000, 3000 µs; the log lists the later event first,
    // as a load pushed once its nested work returned would.
    const owners = ownSamples(
      p,
      log([
        { t: 1500, kind: 'load', url: pkg },
        { t: 500, kind: 'resolve', url: app },
      ]),
      own,
    );
    expect(owners).toEqual(
      new Map([
        ['/app/a.js', 1000],
        ['/app/node_modules/p/index.js', 2000],
      ]),
    );
  });

  it('ignores hook events from outside the marks', () => {
    const loader: [string, string][] = [['link', 'node:internal/modules/esm/module_job']];
    const p = profile([loader, loader]);
    // Marks from 1000 to 2500 µs: an event before or after them owns nothing.
    const owners = ownSamples(
      p,
      log(
        [
          { t: 900, kind: 'load', url: app },
          { t: 2600, kind: 'load', url: pkg },
        ],
        1000,
        2500,
      ),
      own,
    );
    expect(owners).toEqual(new Map([[null, 1500]]));
  });

  it('leaves the collector, the program and idle to no module, whatever the hooks say', () => {
    const p = profile([[['(garbage collector)', '']], [['(program)', '']], [['(idle)', '']]]);
    expect(ownSamples(p, log([{ t: 0, kind: 'load', url: app }]), own)).toEqual(
      new Map([[null, 3000]]),
    );
  });

  it('takes an event, and the sample, at exactly the first mark', () => {
    const loader: [string, string][] = [['link', 'node:internal/modules/esm/module_job']];
    const p = profile([loader]);
    expect(ownSamples(p, log([{ t: 1000, kind: 'load', url: app }], 1000, 5000), own)).toEqual(
      new Map([['/app/a.js', 1000]]),
    );
  });

  it('owns a sample by an event at the very moment of the sample', () => {
    const loader: [string, string][] = [['link', 'node:internal/modules/esm/module_job']];
    const p = profile([loader, loader]);
    expect(ownSamples(p, log([{ t: 2000, kind: 'load', url: app }]), own)).toEqual(
      new Map([
        [null, 1000],
        ['/app/a.js', 1000],
      ]),
    );
  });

  it('leaves a frame called (idle) to no one only when it has no file', () => {
    const p = profile([[['(idle)', '/app/a.js']]]);
    expect(ownSamples(p, log([]), own)).toEqual(new Map([['/app/a.js', 1000]]));
  });

  it('gives a sample whose frame or parent is not in the profile to the loader', () => {
    const orphan: Profile = {
      nodes: [{ id: 1, functionName: 'f', url: '', parent: 77 }],
      startTime: 0,
      endTime: 2000,
      samples: [1, 99],
      timeDeltas: [1000, 1000],
    };
    expect(ownSamples(orphan, log([{ t: 0, kind: 'load', url: app }]), own)).toEqual(
      new Map([['/app/a.js', 1000]]),
    );
  });

  it('reads each frame once, however many samples hang from it', () => {
    let reads = 0;
    const shared = {
      id: 2,
      functionName: 'shared',
      get url() {
        reads += 1;
        return 'file:///app/a.js';
      },
      parent: 1,
    };
    const p: Profile = {
      nodes: [
        { id: 1, functionName: '(root)', url: '', parent: null },
        shared,
        { id: 3, functionName: 'x', url: '', parent: 2 },
        { id: 4, functionName: 'y', url: '', parent: 2 },
      ],
      startTime: 0,
      endTime: 5000,
      samples: [3, 4, 3, 4],
      timeDeltas: [1000, 1000, 1000, 1000],
    };
    ownSamples(p, log([]), own);
    expect(reads).toBe(1);
  });

  it('counts only samples between the marks, the last cut at after', () => {
    const p = profile([[['f', app]], [['f', app]], [['f', app]]]);
    // Samples at 1000, 2000, 3000: the first is before, the last cut at 3500.
    expect(ownSamples(p, log([], 1500, 3500), own)).toEqual(new Map([['/app/a.js', 1500]]));
    expect(ownSamples(p, log([], 0, 900), own)).toEqual(new Map());
  });
});

describe('importTable', () => {
  it('takes each group’s median over the runs, counting a run without it as 0', () => {
    const run = (url: string, n: number) => ({
      profile: profile(Array.from({ length: n }, () => [['f', url]] as [string, string][])),
      log: {
        before: 0,
        after: 1e9,
        events: [{ t: 0, kind: 'load' as const, url }],
        bytes: { [url]: 2048 },
      },
    });
    const a = 'file:///app/node_modules/@s/a/x.js';
    const table = importTable([run(a, 3), run(a, 5), run('file:///app/b.js', 4)], {
      root: '/app',
      own,
    });
    expect(table.rows).toEqual([
      { name: '@s/a', ms: 3, files: 1, bytes: 2048 },
      { name: 'b.js', ms: 0, files: 0, bytes: 0 },
    ]);
    expect(importTable([], { root: '/app', own })).toEqual({ rows: [], unowned: 0, loadMs: 0 });
  });
});

describe('importTable, on files a run only resolved', () => {
  it('counts the files a run loaded, not those it only resolved', () => {
    const url = 'file:///app/node_modules/p/i.js';
    const other = 'file:///app/node_modules/q/j.js';
    const table = importTable(
      [
        {
          profile: profile([[['f', url]], [['g', other]]]),
          log: {
            before: 0,
            after: 1e9,
            events: [
              { t: 0, kind: 'resolve', url: other },
              { t: 0, kind: 'load', url },
            ],
            bytes: { [url]: 10, [other]: 7 },
          },
        },
      ],
      { root: '/app', own },
    );
    expect(table.rows).toEqual([
      { name: 'p', ms: 1, files: 1, bytes: 10 },
      { name: 'q', ms: 1, files: 0, bytes: 0 },
    ]);
  });
});

describe('groupOf and fileOf', () => {
  it('names the innermost package, a scoped one whole, and an app file from the checkout', () => {
    expect(groupOf('/app/node_modules/a/node_modules/b/i.js', '/app')).toBe('b');
    expect(groupOf('/app/node_modules/@scope/pkg/dist/i.js', '/app')).toBe('@scope/pkg');
    expect(groupOf('/app/api/graphql.js', '/app')).toBe('api/graphql.js');
    expect(groupOf('/elsewhere/x.js', '/app')).toBe('/elsewhere/x.js');
    expect(groupOf('/app/node_modules', '/app')).toBe('node_modules');
    expect(groupOf('/app/node_modules/@scope', '/app')).toBe('@scope');
    expect(groupOf('node_modules/p/i.js', '/app')).toBe('p');
  });

  it('reads a file URL or an absolute path, and nothing else', () => {
    expect(fileOf('file:///app/a.js')).toBe('/app/a.js');
    expect(fileOf('/app/a.js')).toBe('/app/a.js');
    expect(fileOf('node:fs')).toBeNull();
    expect(fileOf('')).toBeNull();
    expect(fileOf('wasm://wasm/1')).toBeNull();
    expect(fileOf('file://host/a.js')).toBeNull();
  });
});

describe('ownSamples, on a deep profile', () => {
  it('walks a chain 20,000 frames deep without running out of stack', () => {
    // Deep recursion in the profiled code makes a deep tree; a walk up it
    // that recursed once a level overflowed at about 7,500.
    const depth = 20_000;
    const nodes = Array.from({ length: depth }, (_, i) => ({
      id: i + 1,
      callFrame: { functionName: 'f', url: i === 0 ? 'file:///app/out/entry.mjs' : '' },
      children: i + 1 < depth ? [i + 2] : [],
    }));
    const profile = parseProfile({
      nodes,
      startTime: 0,
      endTime: 10,
      samples: [depth],
      timeDeltas: [1],
    });
    const log = parseLog({ before: 0, after: 10, events: [] });
    expect(profile).not.toBeNull();
    // Its one sample is owned by the root's file, 20,000 frames up.
    expect(ownSamples(profile!, log!, () => false)).toEqual(new Map([['/app/out/entry.mjs', 9]]));
  });
});

describe('parseProfile and parseLog', () => {
  it('refuse what isn’t a profile or a log', () => {
    const good = {
      nodes: [{ id: 1, callFrame: {} }],
      startTime: 0,
      endTime: 1,
      samples: [1],
      timeDeltas: [1],
    };
    expect(parseProfile(good)?.nodes).toEqual([{ id: 1, functionName: '', url: '', parent: null }]);
    expect(parseProfile(null)).toBeNull();
    expect(parseProfile({ ...good, startTime: 'x' })).toBeNull();
    expect(parseProfile({ ...good, samples: 'x' })).toBeNull();
    expect(parseProfile({ ...good, samples: [2] })).toBeNull();
    expect(parseProfile({ ...good, timeDeltas: [] })).toBeNull();
    expect(parseProfile({ ...good, nodes: [{ id: 'a' }] })).toBeNull();
    // A tree's parent links never loop: a node its own child, two each other's, or three round.
    expect(parseProfile({ ...good, nodes: [{ id: 1, children: [1] }] })).toBeNull();
    expect(
      parseProfile({
        ...good,
        nodes: [
          { id: 1, children: [2] },
          { id: 2, children: [3] },
          { id: 3, children: [1] },
        ],
      }),
    ).toBeNull();
    expect(
      parseProfile({
        ...good,
        nodes: [
          { id: 1, children: [2] },
          { id: 2, children: [1] },
        ],
      }),
    ).toBeNull();
    expect(
      parseProfile({ ...good, nodes: [{ id: 1, children: [2] }, { id: 2 }] })?.nodes[1].parent,
    ).toBe(1);
    expect(parseLog({ before: 1, after: 2 })).toEqual({
      before: 1,
      after: 2,
      events: [],
      bytes: {},
    });
    expect(
      parseLog({
        before: 1,
        after: 2,
        events: [
          { t: 1, kind: 'load', url: 'u' },
          { t: 1, kind: 'resolve', url: 'v' },
          { t: 1, kind: 'run', url: 'u' },
          { t: 1, kind: 'load', url: 5 },
          3,
        ],
        bytes: { u: 3, v: -1, w: 'x', z: 0 },
      }),
    ).toEqual({
      before: 1,
      after: 2,
      events: [
        { t: 1, kind: 'load', url: 'u' },
        { t: 1, kind: 'resolve', url: 'v' },
      ],
      bytes: { u: 3, z: 0 },
    });
    expect(parseLog({ before: 1 })).toBeNull();
  });

  it('skips an event that is null or has no time, and a sample that is no node', () => {
    expect(
      parseLog({
        before: 1,
        after: 2,
        events: [null, 'x', { kind: 'load', url: 'u' }, { t: 'x', kind: 'load', url: 'u' }],
      })?.events,
    ).toEqual([]);
    const nodes = [{ id: 1, callFrame: { functionName: 'f', url: 'u' } }];
    const base = { nodes, startTime: 0, endTime: 1 };
    expect(parseProfile({ ...base, samples: [1], timeDeltas: [1] })?.nodes).toEqual([
      { id: 1, functionName: 'f', url: 'u', parent: null },
    ]);
    expect(parseProfile({ ...base, samples: [1, 9], timeDeltas: [1, 1] })).toBeNull();
    expect(parseProfile({ ...base, samples: [9, 1], timeDeltas: [1, 1] })).toBeNull();
  });

  it('takes no number that is not finite, or a delta list with one that is not', () => {
    const nodes = [{ id: 1, callFrame: {} }];
    const base = { nodes, startTime: 0, endTime: 1, samples: [1, 1], timeDeltas: [1, 1] };
    expect(parseProfile(base)).not.toBeNull();
    expect(parseProfile({ ...base, startTime: Number.NaN })).toBeNull();
    expect(parseProfile({ ...base, endTime: Number.POSITIVE_INFINITY })).toBeNull();
    expect(parseProfile({ ...base, timeDeltas: [1, 'x'] })).toBeNull();
    expect(parseProfile({ ...base, timeDeltas: [1, Number.NaN] })).toBeNull();
    expect(parseLog({ before: Number.NaN, after: 2 })).toBeNull();
    expect(parseLog({ before: 1, after: Number.NEGATIVE_INFINITY })).toBeNull();
  });
});
