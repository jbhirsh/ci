// Node driver (ci#191): times built server cold starts in fresh processes, naming slow imports.
// probe/node/action.yml runs it from the app's checkout, after the app built its entry:
//
//   APP_ROOT=../BoardGames node probe/node/run.ts
//
// It reads `probe-node` settings (../settings.ts). It exits 1 only when measuring broke, never for a
// slow number.

import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { summary } from '../../lib/actions.ts';
import { appRoot, SETTINGS_FILE } from '../../lib/app.ts';
import { median, timingRows, writeResults } from '../results.ts';
import { hasEntry, parseServerTiming } from '../server-timing.ts';
import { loadNodeSettings, NODE_KEY } from '../settings.ts';
import { ms, table } from '../table.ts';
import { commandData } from '../web/run.ts';
import { importTable, parseLog, parseProfile } from './imports.ts';
import { LISTENING } from './server.ts';

import type { ImportTable, LoadLog, Profile } from './imports.ts';
import type { Readable } from 'node:stream';
import type { Measurement, Results } from '../results.ts';
import type { NodeSettings } from '../settings.ts';
import { must } from '../../lib/must.ts';

type Env = Record<string, string | undefined>;

/** The timed runs, after the discarded one. */
const RUNS = 9;
/** The profiled load-only runs. */
const PROFILED = 3;
/** How many imports the notes name. */
const TOP = 10;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, 'server.ts');
const LOAD = path.join(HERE, 'load.ts');

/**
 * The child's environment: PATH, HOME and the `names` `env` sets; `missing` are those it doesn't.
 */
export function childEnv(env: Env, names: string[]): { env: Env; missing: string[] } {
  // Nothing else from the job, so no secret or real database reaches it. Settings refuse
  // NODE_COMPILE_CACHE and NODE_OPTIONS.
  const out: Env = {};
  const missing: string[] = [];
  for (const name of ['PATH', 'HOME', ...names]) {
    const value = env[name];
    if (value !== undefined) out[name] = value;
    else if (names.includes(name)) missing.push(name);
  }
  return { env: out, missing };
}

/** The optional numbers a row may carry, each the median of the runs that have it. */
const NUMBERS = ['calls', 'slowestMs', 'atMs', 'spanMs'] as const;

/**
 * A row per request and phase, in first-seen order: medians of ms and of each optional number.
 */
export function medianRows(runs: Measurement[][]): Measurement[] {
  const groups = new Map<string, Measurement[]>();
  for (const row of runs.flat()) {
    const key = JSON.stringify([row.name, row.phase, row.start]);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()].map((group) => {
    const [first] = group;
    const out: Measurement = {
      name: must(first).name,
      phase: must(first).phase,
      start: must(first).start,
      ms: median(group.map((m) => m.ms)),
    };
    const label = group.find((m) => m.label !== undefined)?.label;
    if (label !== undefined) out.label = label;
    for (const key of NUMBERS) {
      const values = group.flatMap((m) => (m[key] === undefined ? [] : [m[key]]));
      if (values.length) out[key] = median(values);
    }
    return out;
  });
}

/** A size as the notes give it. */
const size = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : bytes >= 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${bytes} B`;

/** The import table as the results' notes: the slowest `top`, then what no module owns. */
export function importNotes(imports: ImportTable, top: number = TOP): string[] {
  return [
    `imports: loading the entry took ${ms(imports.loadMs)} under the profiler (the median of ${PROFILED} load-only runs, which the profiler slows; the cold rows come from the timed runs); the slowest ${Math.min(top, imports.rows.length)}:`,
    ...imports.rows
      .slice(0, top)
      .map(
        (row) =>
          `import: ${row.name} ${ms(row.ms)} (${row.files} file${row.files === 1 ? '' : 's'}, ${size(row.bytes)})`,
      ),
    `import: no module's (garbage collection, the profiler's own, Node before the first hook) ${ms(imports.unowned)}`,
  ];
}

/** A child process of this driver, with its hang limit. */
interface Child {
  /** its exit, or the hang limit's end */
  exited: Promise<{ code: number | null; hung: boolean }>;
  /** its stderr's last lines, for a problem, once it has exited */
  stderr: () => string;
  /** the port its listening line names, or null when it exits first */
  port: Promise<number | null>;
}

/**
 * Starts a child ending at exit, not pipe close (grandchildren delay it). Listening-line stdout is
 * destroyed; stderr is filed.
 */
function start(args: string[], cwd: string, env: Env, limitMs: number): Child {
  const dir = mkdtempSync(path.join(tmpdir(), 'probe-node-run-'));
  const errFile = path.join(dir, 'stderr.txt');
  const errFd = openSync(errFile, 'w');
  // `timeout` is only a hang limit: a run ends with the process's exit.
  const child = spawn(process.execPath, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', errFd],
    timeout: limitMs,
    killSignal: 'SIGKILL',
  });
  closeSync(errFd);
  // A pipe, as stdio says.
  const stdout = child.stdout as Readable;
  let err = '';
  // Read as it comes, so a chatty app can't fill the pipe.
  let out = '';
  stdout.setEncoding('utf8');
  const port = new Promise<number | null>((resolve) => {
    stdout.on('data', (chunk: string) => {
      out += chunk;
      const lines = out.split('\n');
      out = lines.pop() ?? '';
      const line = lines.find((l) => l.startsWith(LISTENING));
      if (line !== undefined) resolve(Number(line.slice(LISTENING.length)));
    });
    child.on('exit', () => resolve(null));
  });
  const exited = new Promise<{ code: number | null; hung: boolean }>((resolve) => {
    child.on('exit', (code, signal) => {
      err = readFileSync(errFile, 'utf8');
      rmSync(dir, { recursive: true, force: true });
      stdout.destroy();
      resolve({ code, hung: signal === 'SIGKILL' });
    });
  });
  return {
    exited,
    stderr: () =>
      err
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('at ') && !l.startsWith('Node.js v'))
        .slice(-3)
        .join(' / '),
    port,
  };
}

/** Sends the request; its status and Server-Timing once its body has ended. */
function send(port: number, settings: NodeSettings): Promise<{ status: number; timing: string | undefined }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: settings.request.path,
        method: 'GET',
        headers: { ...settings.request.headers, connection: 'close' },
        agent: false,
      },
      (res) => {
        res.resume();
        res.on('end', () => {
          const header = res.headers['server-timing'];
          resolve({
            status: res.statusCode ?? 0,
            timing: Array.isArray(header) ? header.join(', ') : header,
          });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end();
  });
}

/** What ended a child too soon, or null when it exited cleanly. */
function ended(child: Child, { code, hung }: { code: number | null; hung: boolean }, limit: number) {
  if (hung) return `hung past its hang limit (${limit}s), so it was killed`;
  if (code !== 0) {
    const said = child.stderr();
    return `exited with code ${code}${said ? `: ${said}` : ''}`;
  }
  return null;
}

/** One timed run: its rows, or the problem that broke it. */
export async function timedRun(
  entry: string,
  settings: NodeSettings,
  { root, env }: { root: string; env: Env },
): Promise<{ rows: Measurement[] } | { problem: string }> {
  const name = settings.request.name;
  const child = start([SERVER, pathToFileURL(entry).href], root, env, settings.timeout * 1000);
  const port = await child.port;
  if (port === null) {
    const why = ended(child, await child.exited, settings.timeout);
    return { problem: `${name}: the server ${why ?? 'exited'}, before it listened` };
  }
  let answer: { status: number; timing: string | undefined };
  try {
    answer = await send(port, settings);
  } catch (error) {
    const why = ended(child, await child.exited, settings.timeout);
    return {
      problem: why
        ? `${name}: the server ${why}`
        : `${name}: the request failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const why = ended(child, await child.exited, settings.timeout);
  if (answer.status < 200 || answer.status > 299) {
    const said = child.stderr();
    return { problem: `${name}: answered ${answer.status}${said ? `: ${said}` : ''}` };
  }
  if (why) return { problem: `${name}: the server ${why}` };
  const entries = parseServerTiming(answer.timing ?? '');
  const timed = entries.filter((e) => e.dur !== undefined);
  if (timed.length === 0) {
    return {
      problem:
        answer.timing === undefined
          ? `${name}: its response has no Server-Timing header`
          : `${name}: its Server-Timing has no entry with a dur`,
    };
  }
  if (!hasEntry(entries, settings.cold)) {
    return {
      problem: `${name}: its Server-Timing carries no cold flag (${settings.cold}), though each run is a fresh process`,
    };
  }
  return { rows: timingRows(name, timed, 'cold') };
}

/** One load-only run under the profiler: its profile and log, or the problem. */
export async function profiledRun(
  entry: string,
  settings: NodeSettings,
  { root, env }: { root: string; env: Env },
): Promise<{ profile: Profile; log: LoadLog } | { problem: string }> {
  const dir = mkdtempSync(path.join(tmpdir(), 'probe-node-prof-'));
  try {
    const logFile = path.join(dir, 'load.json');
    const child = start(
      ['--cpu-prof', `--cpu-prof-dir=${dir}`, LOAD, pathToFileURL(entry).href, logFile],
      root,
      env,
      settings.timeout * 1000,
    );
    const why = ended(child, await child.exited, settings.timeout);
    if (why) return { problem: `a load-only run ${why}` };
    const file = readdirSync(dir).find((f) => f.endsWith('.cpuprofile'));
    const read = (f: string) => {
      try {
        return JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as unknown;
      } catch {
        return null;
      }
    };
    const profile = file ? parseProfile(read(file)) : null;
    const log = parseLog(read('load.json'));
    if (!profile || !log) return { problem: 'a load-only run left no profile or log to read' };
    return { profile, log };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** What `run` reads. Tests also stand in for its two kinds of run, as each real one is a process. */
interface Options {
  env?: Env;
  root?: string;
  timeOne?: typeof timedRun;
  profileOne?: typeof profiledRun;
}

type Measuring = {
  entry: string;
  settings: NonNullable<ReturnType<typeof loadNodeSettings>>;
  context: { root: string; env: ReturnType<typeof childEnv>['env'] };
  results: Results;
  problems: string[];
  timeOne: typeof timedRun;
  profileOne: typeof profiledRun;
};

/** Times the runs, then profiles them for the import notes, stopping at the first problem. */
async function measure({ entry, settings, context, results, problems, timeOne, profileOne }: Measuring) {
  // A call, so the check isn't narrowed away: each step below can add a problem.
  const sound = () => problems.length === 0;
  const runs: Measurement[][] = [];
  // RUNS + 1 timed runs, the first discarded (cold disk cache). Profiled runs only give import
  // notes: the profiler adds about 17% to loading (on BoardGames). The `timeout` setting is only
  // a hang limit.
  for (let i = 0; i <= RUNS && sound(); i++) {
    const outcome = await timeOne(entry, settings, context);
    if ('problem' in outcome) problems.push(outcome.problem);
    else if (i > 0) runs.push(outcome.rows);
  }
  if (!sound()) return;
  results.measurements = medianRows(runs);
  results.notes.unshift(
    `cold: the median of ${RUNS} fresh processes, each serving one ${settings.request.name} request, after 1 discarded`,
  );
  const profiled: { profile: Profile; log: LoadLog }[] = [];
  for (let i = 0; i < PROFILED && sound(); i++) {
    const outcome = await profileOne(entry, settings, context);
    if ('problem' in outcome) problems.push(outcome.problem);
    else profiled.push(outcome);
  }
  if (!sound()) return;
  const own = (f: string) => path.dirname(f) === HERE;
  results.notes.push(...importNotes(importTable(profiled, { root: context.root, own })));
}

/**
 * Times the entry, profiles its loading, writes the results file and the
 * summary's table, and returns the exit code.
 */
export async function run({
  env = process.env,
  root = appRoot(),
  timeOne = timedRun,
  profileOne = profiledRun,
}: Options = {}): Promise<number> {
  // Always writes the results file (PROBE_RESULTS, else temp probe/results.json; driver "node",
  // environment "local") and the job summary. Stops at the first failure, as later runs would break
  // alike. A non-2xx can still carry a full header, so it fails too.
  const file = env.PROBE_RESULTS || path.join(tmpdir(), 'probe', 'results.json');
  const results: Results = {
    version: 1,
    driver: 'node',
    target: '',
    environment: 'local',
    measurements: [],
    notes: [],
  };
  const problems: string[] = [];
  try {
    const settings = loadNodeSettings(root);
    if (!settings) throw new Error(`${SETTINGS_FILE} has no ${NODE_KEY} key: nothing to probe`);
    results.target = settings.entry;
    const entry = path.join(root, settings.entry);
    if (!existsSync(entry)) {
      throw new Error(`${NODE_KEY}.entry: ${settings.entry} isn't there: build the app's server code before the probe`);
    }
    const child = childEnv(env, settings.env);
    for (const name of child.missing) {
      results.notes.push(`env: ${name} is listed but not set in this step, so the runs lack it`);
    }
    const context = { root, env: child.env };
    await measure({ entry, settings, context, results, problems, timeOne, profileOne });
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  results.notes.push(...problems.map((problem) => `measuring broke: ${problem}`));
  writeResults(file, results);
  summary(table(results, { title: 'Performance probe, node' }));
  for (const problem of problems) {
    console.error(`::error title=Performance probe::${commandData(problem)}`);
  }
  return problems.length > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await run();
}
