import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { profiledRun, timedRun } from './run.ts';
import { loadNodeSettings } from '../settings.ts';
import { ANSWER, app, probe } from './test-run.ts';

/** Makes one real run and answers every later call with it, counting the calls. */
function once<A extends unknown[], R>(real: (...args: A) => Promise<R>) {
  let first: Promise<R> | undefined;
  return vi.fn((...args: A) => (first ??= real(...args)));
}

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
});

describe('run, on the edges of what it reads and reports', () => {
  /** The sibling's own, in the load-only runs only: the profiler's flag. */
  const PROFILING = "process.execArgv.some((a) => a.startsWith('--cpu-prof'))";
  // the timed runs before the load-only ones, which these tests are not about
  const timed: typeof timedRun = () =>
    Promise.resolve({ rows: [{ name: 'Games', phase: 'total', start: 'cold', ms: 1 }] });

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
