// Samples CPU for the rest of the job into machine-cpu.csv (telemetry.ts).
// `start` detaches the sampler; the runner kills it at job end. Never fails the
// job. Runner Node may not strip types (action.yml). Imports only built-ins and
// this repo's own files, as nothing is installed.
//
//     node sample-load.ts                 start (env: RUNNER_TEMP)
//     node sample-load.ts --loop <file>   the sampler

import { spawn } from 'node:child_process';
import type { SpawnOptions } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  LOAD_HEADER,
  SAMPLE_MS,
  busyPercent,
  cpusTimes,
  loadRow,
  parseLoadavg,
  parseProcStat,
  telemetryFiles,
} from './telemetry.ts';
import type { CpuTimes } from './telemetry.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

/** A load average and the CPU's times at one moment. */
type Reading = { load: number; cpu: CpuTimes };

/**
 * The machine's load average and CPU times now, or null when they can't be
 * read.
 */
export function reading(
  platform: string = process.platform,
  read: (file: string) => string = (f) => readFileSync(f, 'utf8'),
): Reading | null {
  try {
    if (platform === 'linux') {
      const load = parseLoadavg(read('/proc/loadavg'));
      const cpu = parseProcStat(read('/proc/stat'));
      return load === null || cpu === null ? null : { load, cpu };
    }
    return { load: must(os.loadavg()[0]), cpu: cpusTimes(os.cpus()) };
  } catch {
    return null;
  }
}

/**
 * The next row from two readings, or null if missing or no time passed.
 *
 * @param before the last row's reading
 * @param now the reading now
 * @param ms the time now
 */
export function nextRow(before: Reading | null, now: Reading | null, ms: number) {
  if (!before || !now) return null;
  const busy = busyPercent(before.cpu, now.cpu);
  return busy === null ? null : loadRow(ms, now.load, busy);
}

/** The sampler: a row every SAMPLE_MS, until the runner ends it. */
export function loop(
  file: string,
  read: () => Reading | null = reading,
  later: (fn: () => void, ms: number) => unknown = setTimeout,
  clock: () => number = Date.now,
) {
  let before = read();
  const tick = () => {
    const now = read();
    const row = nextRow(before, now, clock());
    if (row) {
      try {
        appendFileSync(file, `${row}\n`);
      } catch {
        // A row that can't be written is skipped.
      }
    }
    before = now ?? before;
    later(tick, SAMPLE_MS);
  };
  later(tick, SAMPLE_MS);
}

/** Spawns a process: child_process.spawn, or a stand-in in a test. */
type Spawn = (
  command: string,
  args: string[],
  options: SpawnOptions,
) => { on: (event: 'error', listener: () => void) => unknown; unref: () => void };

/**
 * Starts the sampler, unless this job's already has (its file is there).
 *
 * @returns what it did
 */
export function start(env: Record<string, string | undefined> = process.env, run: Spawn = spawn): string {
  try {
    const files = telemetryFiles(env);
    if (!files) return '::warning::job-summary/sample-load: RUNNER_TEMP is not set';
    if (existsSync(files.load)) return `Already sampling into ${files.load}`;
    mkdirSync(files.dir, { recursive: true });
    writeFileSync(files.load, `${LOAD_HEADER}\n`);
    const child = run(process.execPath, [fileURLToPath(import.meta.url), '--loop', files.load], {
      detached: true,
      stdio: 'ignore',
    });
    child.on('error', () => {});
    child.unref();
    return `Sampling the machine's CPU every ${SAMPLE_MS / 1000} s into ${files.load}`;
  } catch (error) {
    return `::warning::job-summary/sample-load: ${error instanceof Error ? error.message : String(error)}`;
  }
}

if (isMain(import.meta.url)) {
  if (process.argv[2] === '--loop') loop(must(process.argv[3]));
  else console.log(start());
}
