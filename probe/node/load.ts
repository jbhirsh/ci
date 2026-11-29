// A load-only run, for the import table (imports.ts): imports the app's
// entry under the CPU profiler and logs what the module hooks saw, then
// exits. run.ts starts it in a fresh process:
//
//   node --cpu-prof --cpu-prof-dir=<dir> load.ts <entry file URL> <log file>
//
// It marks `before` and `after` the entry's `import()` with
// process.hrtime in µs, the profiler's own clock, and its hooks
// (module.registerHooks, in this thread, so they see every resolve and
// load, ESM's and require()'s alike) log when each resolve and each load
// began, with the URL it is for. Each file's size is read only after
// `after`, so reading it costs the load nothing. It never calls the
// entry's handler: only loading is profiled.
//
// It exits by itself with process.exit, as a profile is written on exit
// and an app's lingering handles (a database, a timer) could otherwise
// hold the process; a signal would leave no profile. Its imports are
// Node's own only: a file of the driver's is skipped as a frame, and the
// fewer there are the less of the profile is the driver's.

import { statSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { HookEvent, LoadLog } from './imports.ts';
import type { RegisterHooksOptions } from 'node:module';

/** process.hrtime in µs: the CPU profile's clock. */
export function microseconds(): number {
  const [s, ns] = process.hrtime();
  return s * 1e6 + ns / 1e3;
}

/**
 * Hooks that log each resolve and load as it begins into `events`,
 * changing nothing they pass on.
 */
export function loadHooks(
  events: HookEvent[],
  clock: () => number = microseconds,
): Required<Pick<RegisterHooksOptions, 'resolve' | 'load'>> {
  return {
    resolve(specifier, context, nextResolve) {
      const t = clock();
      const resolved = nextResolve(specifier, context);
      events.push({ t, kind: 'resolve', url: resolved.url });
      return resolved;
    },
    load(url, context, nextLoad) {
      const t = clock();
      const loaded = nextLoad(url, context);
      events.push({ t, kind: 'load', url });
      return loaded;
    },
  };
}

/** Each loaded file's size in bytes, by its URL; a URL that isn't a file (`node:fs`) is left out. */
export function byteSizes(events: HookEvent[]): Record<string, number> {
  const bytes: Record<string, number> = {};
  for (const { kind, url } of events) {
    if (kind !== 'load' || !url.startsWith('file:') || url in bytes) continue;
    // A file that loaded is there: a load that failed logged nothing.
    bytes[url] = statSync(fileURLToPath(url)).size;
  }
  return bytes;
}

/**
 * Registers the hooks, imports the entry between the two marks, writes the
 * log to `logFile` and exits: 0, or 1 when the import threw.
 */
export async function loadOnce(
  entry: string,
  logFile: string,
  {
    register = registerHooks,
    exit = (code: number) => process.exit(code),
  }: { register?: (hooks: RegisterHooksOptions) => unknown; exit?: (code: number) => void } = {},
): Promise<void> {
  const events: HookEvent[] = [];
  register(loadHooks(events));
  const before = microseconds();
  try {
    await import(entry);
  } catch (error) {
    console.error(error);
    exit(1);
    return;
  }
  const after = microseconds();
  const log: LoadLog = { before, after, events, bytes: byteSizes(events) };
  writeFileSync(logFile, JSON.stringify(log));
  exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await loadOnce(process.argv[2], process.argv[3]);
}
