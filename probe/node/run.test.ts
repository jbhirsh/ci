import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseResults } from '../results.ts';
import { childEnv, importNotes, medianRows, run } from './run.ts';
import type { Measurement } from '../results.ts';

/** Busy work at load, by count rather than time, so a profile has something to own. */
const work = (n: number) =>
  `let x = 0; for (let i = 0; i < ${n}; i++) x = (x * 31 + i) % 1000003; export const w = x;`;

/**
 * An app with a built entry whose handler is `handler` (the body of an
 * async `(req, res)`), loading a package and a file of its own.
 */
function app(handler: string, settings: Record<string, unknown> = {}, top = '', entry?: string) {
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
    'node_modules/slowpkg/package.json':
      '{"name": "slowpkg", "type": "module", "main": "index.js"}',
    'node_modules/slowpkg/index.js': work(3e7),
    'out/own.mjs': work(3e6),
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

/** Runs the driver on `root`: its exit code and results. */
async function probe(root: string, more: Record<string, string> = {}) {
  const file = path.join(root, 'results.json');
  const code = await run({
    root,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, PROBE_RESULTS: file, ...more },
  });
  return { code, results: parseResults(JSON.parse(readFileSync(file, 'utf8'))) };
}

const ANSWER = `res.setHeader('Server-Timing', \`cold, loaded;dur=\${loaded.toFixed(3)}, total;dur=1.5;desc="\${Object.keys(process.env).sort().join(' ')}"\`);
  res.end('ok');`;

describe('run, end to end, on a fixture entry', () => {
  it('times fresh processes, gives the median cold rows, and names the slowest imports', async () => {
    const root = app(
      `appendFileSync(process.env.PIDS, process.pid + ' ' + req.url + ' ' + req.headers['x-a'] + '\\n');
  ${ANSWER}
  // A lingering handle: the server exits all the same.
  setInterval(() => {}, 1000);`,
      { env: ['PIDS', 'UNSET'] },
    );
    const pids = path.join(root, 'pids.txt');
    writeFileSync(pids, '');
    const { code, results } = await probe(root, {
      PIDS: pids,
      SECRET: 'hunter2',
      NODE_OPTIONS: '--max-old-space-size=1',
      NODE_COMPILE_CACHE: path.join(root, 'cache'),
    });
    expect(code).toBe(0);
    expect(results).toMatchObject({
      driver: 'node',
      target: 'out/entry.mjs',
      environment: 'local',
    });
    // Each run a fresh process, the first discarded: ten requests in ten processes.
    const lines = readFileSync(pids, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(10);
    expect(new Set(lines.map((l) => l.split(' ')[0])).size).toBe(10);
    for (const line of lines)
      expect(line.split(' ').slice(1)).toEqual(['/api/graphql?operationName=Games', '1']);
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
    expect(results.notes).toContain(
      'env: UNSET is listed but not set in this step, so the runs lack it',
    );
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
    // An entry that never finishes loading (the interval only keeps Node from
    // exiting on an empty event loop): however slow the machine, the limit
    // ends it before it listens.
    const hang = 'setInterval(() => {}, 1000);\nawait new Promise(() => {});\n';
    const { code, results } = await probe(app('', { timeout: 0.5 }, '', hang));
    expect(code).toBe(1);
    expect(results.notes).toEqual([
      'measuring broke: Games: the server hung past its hang limit (0.5s), so it was killed, before it listened',
    ]);
  });

  it('ends a run at its exit, even with a grandchild holding its stdout open', async () => {
    // The grandchild inherits the server's stdout and stderr and outlives it:
    // a driver waiting for the pipes to close would wait as long as it lives.
    const hang = `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
writeFileSync('grandchild.pid', String(child.pid));
await new Promise(() => {});
`;
    const root = app('', { timeout: 0.5 }, '', hang);
    try {
      const { code, results } = await probe(root);
      expect(code).toBe(1);
      expect(results.notes[0]).toMatch(/hung past its hang limit \(0\.5s\)/);
      // Still alive once the run ended: the run didn't wait for it.
      const pid = Number(readFileSync(path.join(root, 'grandchild.pid'), 'utf8'));
      expect(process.kill(pid, 0)).toBe(true);
    } finally {
      const pid = Number(readFileSync(path.join(root, 'grandchild.pid'), 'utf8'));
      process.kill(pid, 'SIGKILL');
    }
  });

  it("says what the server printed when it didn't answer 2xx", async () => {
    const { code, results } = await probe(
      app(`console.error('Error: no such table: games'); res.statusCode = 500; ${ANSWER}`),
    );
    expect(code).toBe(1);
    expect(results.notes).toEqual([
      'measuring broke: Games: answered 500: Error: no such table: games',
    ]);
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
    ).toEqual([
      row('loaded', 1600),
      row('field.games', 25, { label: 'Query.games', calls: 1, atMs: 4 }),
    ]);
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

  it('takes a 299 as an answer, discards only the first run, reports to the summary and the log, and leaves out its own hooks', async () => {
    const root = app(
      `appendFileSync(process.env.COUNT, 'x');
  const n = readFileSync(process.env.COUNT, 'utf8').length;
  res.statusCode = 299;
  res.setHeader('Server-Timing', 'cold, total;dur=' + n * 100);
  res.end('ok');`,
      { env: ['COUNT'] },
      "import { readFileSync } from 'node:fs';\nconsole.log('hello before listening');",
    );
    const count = path.join(root, 'count.txt');
    writeFileSync(count, '');
    const summaryFile = path.join(root, 'summary.md');
    vi.stubEnv('GITHUB_STEP_SUMMARY', summaryFile);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { code, results } = await probe(root, { COUNT: count });
      expect(code).toBe(0);
      expect(error).not.toHaveBeenCalled();
      // Runs 2 to 10 are kept: the median of 200..1000 is 600, not 550 (all ten) or 100 (the first).
      expect(results.measurements.find((m) => m.phase === 'total')?.ms).toBe(600);
      expect(readFileSync(summaryFile, 'utf8')).toContain('### Performance probe, node');
      const imports = results.notes.filter((n) => n.startsWith('import: '));
      expect(imports.length).toBeGreaterThan(0);
      for (const note of imports) expect(note).not.toMatch(/load\.ts|server\.ts|probe\/node/);
    } finally {
      error.mockRestore();
      vi.unstubAllEnvs();
    }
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
      app(
        `console.error('boom\\n    at somewhere (x.js:1:1)\\nNode.js v99'); res.statusCode = 500; ${ANSWER}`,
      ),
    );
    expect(results.notes).toEqual(['measuring broke: Games: answered 500: boom']);
  });

  it('says a request failed when the server drops it, and the server problem when it died', async () => {
    const dropped = await probe(app('req.socket.destroy();'));
    expect(dropped.results.notes).toEqual([
      'measuring broke: Games: the request failed: socket hang up',
    ]);
    const late = await probe(app(`${ANSWER}\n  throw new Error('late');`));
    expect(late.results.notes).toHaveLength(1);
    expect(late.results.notes[0]).toMatch(
      /^measuring broke: Games: the server exited with code 1: Error: late$/,
    );
  });

  it('stops at the first load-only run that fails, and says why', async () => {
    const { code, results } = await probe(
      app(ANSWER, {}, `if (${PROFILING}) throw new Error('profiled only');`),
    );
    expect(code).toBe(1);
    const broke = results.notes.filter((n) => n.startsWith('measuring broke: '));
    expect(broke).toHaveLength(1);
    expect(broke[0]).toMatch(
      /^measuring broke: a load-only run exited with code 1: .*profiled only/,
    );
    expect(results.notes.some((n) => n.startsWith('import: '))).toBe(false);
  });

  it('says so when a load-only run leaves no profile or log', async () => {
    const { code, results } = await probe(
      app(ANSWER, {}, `if (${PROFILING}) process.reallyExit(0);`),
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
