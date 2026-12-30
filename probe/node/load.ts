// A load-only run for imports.ts: imports the entry under the CPU profiler, logs hooks, exits. It
// never calls the handler. run.ts starts it:
//
//   node --cpu-prof --cpu-prof-dir=<dir> load.ts <entry file URL> <log file>
//
// It exits by process.exit, as a profile is written on exit and lingering handles could hold it. It
// imports only Node's own, to keep the driver out of the profile.

import { statSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { HookEvent, LoadLog } from './imports.ts';
import type { RegisterHooksOptions } from 'node:module';
import { must } from '../../lib/must.ts';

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
 * Registers hooks, imports the entry between marks, writes `logFile` and exits: 0, or 1 on a throw.
 */
export async function loadOnce(
  entry: string,
  logFile: string,
  {
    register = registerHooks,
    exit = (code: number) => process.exit(code),
  }: { register?: (hooks: RegisterHooksOptions) => unknown; exit?: (code: number) => void } = {},
): Promise<void> {
  // The marks use process.hrtime in µs, the profiler's clock. The hooks run in this thread, so they
  // see ESM and require() alike. Sizes are read after `after`, so reading costs the load nothing.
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
  await loadOnce(must(process.argv[2]), must(process.argv[3]));
}
