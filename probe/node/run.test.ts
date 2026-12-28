import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseResults } from '../results.ts';
import { childEnv, importNotes, medianRows, profiledRun, run, timedRun } from './run.ts';
import { loadNodeSettings } from '../settings.ts';
import type { Measurement } from '../results.ts';

/** Busy work at load, by count rather than time, so a profile has something to own. */
const work = (n: number) => `let x = 0; for (let i = 0; i < ${n}; i++) x = (x * 31 + i) % 1000003; export const w = x;`;

/**
 * A built app with async `(req, res)` `handler` body, loading a package and own file. `busy` is how
 * long they work at load, which only a test of a profile's rows needs.
 */
function app(handler: string, settings: Record<string, unknown> = {}, top = '', entry?: string, busy = 1) {
  const root = mkdtempSync(path.join(tmpdir(), 'probe-node-app-'));
  const files: Record<string, string> = {
    '.github/ci.json': JSON.stringify({
      'probe-node': {
        entry: 'out/entry.mjs',
        request: {
          name: 'Games',
          path: '/api/graphql?operationName=Games',
          headers: { 'x-a': '1' },
        },
        timeout: 30,
        ...settings,
      },
    }),
    'node_modules/slowpkg/package.json': '{"name": "slowpkg", "type": "module", "main": "index.js"}',
    'node_modules/slowpkg/index.js': work(busy * 5e4),
    'out/own.mjs': work(busy * 7e3),
    'out/entry.mjs':
      entry ??
      `import 'slowpkg';
import './own.mjs';
import { appendFileSync } from 'node:fs';
${top}
const loaded = performance.now();
export default async function handler(req, res) {
${handler}
}
`,
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}

/** Makes one real run and answers every later call with it, counting the calls. */
function once<A extends unknown[], R>(real: (...args: A) => Promise<R>) {
  let first: Promise<R> | undefined;
  return vi.fn((...args: A) => (first ??= real(...args)));
}

/** Runs the driver on `root`: its exit code and results. */
async function probe(root: string, more: Record<string, string> = {}, runs: Parameters<typeof run>[0] = {}) {
  const file = path.join(root, 'results.json');
  const code = await run({
    ...runs,
    root,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, PROBE_RESULTS: file, ...more },
  });
  return { code, results: parseResults(JSON.parse(readFileSync(file, 'utf8'))) };
}

const ANSWER = `res.setHeader('Server-Timing', \`cold, loaded;dur=\${loaded.toFixed(3)}, total;dur=1.5;desc="\${Object.keys(process.env).sort().join(' ')}"\`);
  res.end('ok');`;

describe('run, end to end, on a fixture entry', () => {
  it.each([
    ['timed', timedRun],
    ['load-only', profiledRun],
  ])('loads the entry once a %s run, in a process of its own', async (_, one) => {
    const root = app(ANSWER, { env: ['PIDS'] }, "appendFileSync(process.env.PIDS, process.pid + '\\n');");
    const env = { PATH: process.env.PATH, PIDS: path.join(root, 'pids.txt') };
    const entry = path.join(root, 'out/entry.mjs');
    const settings = loadNodeSettings(root)!;
    await Promise.all([one(entry, settings, { root, env }), one(entry, settings, { root, env })]);
    const pids = readFileSync(env.PIDS, 'utf8').trim().split('\n');
    expect(pids).toHaveLength(2);
    expect(new Set([...pids, String(process.pid)]).size).toBe(3);
  });

  it('times ten runs, gives the median cold rows, and names the slowest imports', async () => {
    const root = app(
      `appendFileSync(process.env.PIDS, process.pid + ' ' + req.url + ' ' + req.headers['x-a'] + '\\n');
  ${ANSWER}
  // A lingering handle: the server exits all the same.
  setInterval(() => {}, 1000);`,
      { env: ['PIDS', 'UNSET'] },
      '',
      undefined,
      100,
    );
    const pids = path.join(root, 'pids.txt');
    writeFileSync(pids, '');
    const timeOne = once(timedRun);
    const profileOne = once(profiledRun);
    const { code, results } = await probe(
      root,
      {
        PIDS: pids,
        SECRET: 'hunter2',
        NODE_OPTIONS: '--max-old-space-size=1',
        NODE_COMPILE_CACHE: path.join(root, 'cache'),
      },
      { timeOne, profileOne },
    );
    expect(code).toBe(0);
    expect(results).toMatchObject({
      driver: 'node',
      target: 'out/entry.mjs',
      environment: 'local',
    });
    expect(timeOne).toHaveBeenCalledTimes(10);
    expect(profileOne).toHaveBeenCalledTimes(3);
    const lines = readFileSync(pids, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    for (const line of lines) expect(line.split(' ').slice(1)).toEqual(['/api/graphql?operationName=Games', '1']);
    // The child saw only PATH, HOME and the names listed.
    expect(results.measurements.map((m) => [m.phase, m.start, m.label])).toEqual([
      ['loaded', 'cold', undefined],
      ['total', 'cold', 'HOME PATH PIDS'],
    ]);
    expect(results.measurements[0].ms).toBeGreaterThan(0);
    expect(results.measurements[1].ms).toBe(1.5);
    expect(results.notes[0]).toBe(
      'cold: the median of 9 fresh processes, each serving one Games request, after 1 discarded',
    );
    expect(results.notes).toContain('env: UNSET is listed but not set in this step, so the runs lack it');
    const imports = results.notes.filter((n) => n.startsWith('import: '));
    expect(imports[0]).toMatch(/^import: slowpkg \S+ \(1 file, \d+ B\)$/);
    expect(imports.some((n) => n.startsWith('import: out/own.mjs '))).toBe(true);
    expect(imports.at(-1)).toMatch(/^import: no module's /);
    // No compile cache was written, as the child never saw NODE_COMPILE_CACHE.
    expect(() => readFileSync(path.join(root, 'cache'))).toThrow();
  });
});

describe('run, when measuring breaks', () => {
  it.each([
    ['an answer that is not 2xx', `res.statusCode = 500; ${ANSWER}`, 'Games: answered 500'],
    ['no Server-Timing', `res.end('ok');`, 'Games: its response has no Server-Timing header'],
    [
      'no entry with a dur',
      `res.setHeader('Server-Timing', 'cold'); res.end();`,
      'Games: its Server-Timing has no entry with a dur',
    ],
    [
      'no cold flag',
      `res.setHeader('Server-Timing', 'total;dur=1'); res.end();`,
      'Games: its Server-Timing carries no cold flag (cold), though each run is a fresh process',
    ],
  ])('fails on %s, naming it, and writes the results all the same', async (_, handler, problem) => {
    const { code, results } = await probe(app(handler));
    expect(code).toBe(1);
    expect(results.measurements).toEqual([]);
    expect(results.notes).toEqual([`measuring broke: ${problem}`]);
  });

  it('fails when the entry throws as it loads, saying what it printed', async () => {
    const { code, results } = await probe(app(ANSWER, {}, "throw new Error('no database');"));
    expect(code).toBe(1);
    expect(results.notes[0]).toMatch(
      /^measuring broke: Games: the server exited with code 1: .*Error: no database.*, before it listened$/,
    );
  });

  it('kills a run that hangs past its limit', async () => {
    // An entry that never finishes loading (the interval keeps Node
    // alive): the limit ends it before it listens.
    const hang = 'setInterval(() => {}, 1000);\nawait new Promise(() => {});\n';
    const { code, results } = await probe(app('', { timeout: 0.2 }, '', hang));
    expect(code).toBe(1);
    expect(results.notes).toEqual([
      'measuring broke: Games: the server hung past its hang limit (0.2s), so it was killed, before it listened',
    ]);
  });

  it('ends a run at its exit, even with a grandchild holding its stdout open', async () => {
    // The grandchild holds stdout/stderr past the server; waiting on pipe close would hang with it.
    const hold = `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
writeFileSync('grandchild.pid', String(child.pid));`;
    const root = app(ANSWER, {}, hold);
    let pid: number | undefined;
    try {
      const settings = loadNodeSettings(root)!;
      const env = { PATH: process.env.PATH };
      const outcome = await timedRun(path.join(root, 'out/entry.mjs'), settings, { root, env });
      pid = Number(readFileSync(path.join(root, 'grandchild.pid'), 'utf8'));
      expect(outcome).toHaveProperty('rows');
      // Still alive once the run ended: the run didn't wait for it.
      expect(process.kill(pid, 0)).toBe(true);
    } finally {
      if (pid !== undefined) process.kill(pid, 'SIGKILL');
    }
  });

  it("says what the server printed when it didn't answer 2xx", async () => {
    const { code, results } = await probe(
      app(`console.error('Error: no such table: games'); res.statusCode = 500; ${ANSWER}`),
    );
    expect(code).toBe(1);
    expect(results.notes).toEqual(['measuring broke: Games: answered 500: Error: no such table: games']);
  });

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
  /** The sibling's own, in the load-only runs only: the profiler's flag. */
  const PROFILING = "process.execArgv.some((a) => a.startsWith('--cpu-prof'))";
  // the timed runs before the load-only ones, which these tests are not about
  const timed: typeof timedRun = async () => ({ rows: [{ name: 'Games', phase: 'total', start: 'cold', ms: 1 }] });

  it('takes a 299 as an answer, past what the entry prints before it listens', async () => {
    const root = app(
      "res.statusCode = 299;\n  res.setHeader('Server-Timing', 'cold, total;dur=1');\n  res.end('ok');",
      {},
      "console.log('hello before listening');",
    );
    const outcome = await timedRun(path.join(root, 'out/entry.mjs'), loadNodeSettings(root)!, {
      root,
      env: { PATH: process.env.PATH },
    });
    expect(outcome).toMatchObject({ rows: [{ phase: 'total', ms: 1 }] });
  });

  it('reports to the summary and the log, and leaves out its own hooks', async () => {
    const root = app(ANSWER, {}, "console.log('hello before listening');", undefined, 100);
    const summaryFile = path.join(root, 'summary.md');
    vi.stubEnv('GITHUB_STEP_SUMMARY', summaryFile);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { code, results } = await probe(root, {}, { timeOne: timed, profileOne: once(profiledRun) });
      expect(code).toBe(0);
      expect(error).not.toHaveBeenCalled();
      expect(readFileSync(summaryFile, 'utf8')).toContain('### Performance probe, node');
      const imports = results.notes.filter((n) => n.startsWith('import: '));
      expect(imports.length).toBeGreaterThan(0);
      for (const note of imports) expect(note).not.toMatch(/load\.ts|server\.ts|probe\/node/);
    } finally {
      error.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('discards only the first run', async () => {
    let n = 0;
    const timeOne: typeof timedRun = async () => ({
      rows: [{ name: 'Games', phase: 'total', start: 'cold', ms: ++n * 100 }],
    });
    const profileOne: typeof profiledRun = async () => ({ problem: 'no more' });
    const { results } = await probe(app(ANSWER), {}, { timeOne, profileOne });
    // Runs 2 to 10 are kept: the median of 200..1000 is 600, not 550 (all ten) or 100 (the first).
    expect(results.measurements.map((m) => m.ms)).toEqual([600]);
  });

  it('says what an error annotation names, to the log', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { code } = await probe(app(`res.statusCode = 300; ${ANSWER}`));
      expect(code).toBe(1);
      expect(error).toHaveBeenCalledTimes(1);
      expect(error).toHaveBeenCalledWith('::error title=Performance probe::Games: answered 300');
    } finally {
      error.mockRestore();
    }
  });

  it("gives the server's last lines without its stack frames or Node's version line", async () => {
    const { results } = await probe(
      app(`console.error('boom\\n    at somewhere (x.js:1:1)\\nNode.js v99'); res.statusCode = 500; ${ANSWER}`),
    );
    expect(results.notes).toEqual(['measuring broke: Games: answered 500: boom']);
  });

  it('says a request failed when the server drops it', async () => {
    const dropped = await probe(app('req.socket.destroy();'));
    expect(dropped.results.notes).toEqual(['measuring broke: Games: the request failed: socket hang up']);
  });

  it("gives the server's problem when it died after answering", async () => {
    const late = await probe(app(`${ANSWER}\n  throw new Error('late');`));
    expect(late.results.notes).toHaveLength(1);
    expect(late.results.notes[0]).toMatch(/^measuring broke: Games: the server exited with code 1: Error: late$/);
  });

  it('stops at the first load-only run that fails, and says why', async () => {
    const { code, results } = await probe(
      app(ANSWER, {}, `if (${PROFILING}) throw new Error('profiled only');`),
      {},
      { timeOne: timed },
    );
    expect(code).toBe(1);
    const broke = results.notes.filter((n) => n.startsWith('measuring broke: '));
    expect(broke).toHaveLength(1);
    expect(broke[0]).toMatch(/^measuring broke: a load-only run exited with code 1: .*profiled only/);
    expect(results.notes.some((n) => n.startsWith('import: '))).toBe(false);
  });

  it('says so when a load-only run leaves no profile or log', async () => {
    const { code, results } = await probe(
      app(ANSWER, {}, `if (${PROFILING}) process.reallyExit(0);`),
      {},
      { timeOne: timed },
    );
    expect(code).toBe(1);
    expect(results.notes.filter((n) => n.startsWith('measuring broke: '))).toEqual([
      'measuring broke: a load-only run left no profile or log to read',
    ]);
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
