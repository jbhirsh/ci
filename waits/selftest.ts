// Self-test of the waits check against an app: `node waits/selftest.ts <app dir>`. It reads every
// tracked file, so a wait that reaches an app's main fails this repo's CI. fog-and-frontier and sift
// are only reported while their work is paused (ci#448): their checkouts still hold old waits.

import path from 'node:path';
import { treeFindings } from './check.ts';
import { isMain } from '../lib/entry.ts';

/** The apps whose findings are printed but don't fail yet. */
export const REPORTED_ONLY = ['fog-and-frontier', 'sift'];

/** Scans the app and returns what to print, and whether it passes. */
export function selftest(root: string, app: string | undefined): { lines: string[]; passed: boolean } {
  const found = treeFindings(root);
  return {
    lines: [
      `waits: ${found.length} fixed wait(s).`,
      ...found.map(({ file, line, message }) => `  ${file}:${line}: ${message}`),
    ],
    passed: found.length === 0 || REPORTED_ONLY.includes(app ?? ''),
  };
}

/** Runs the self-test on the app at `argv[0]` and returns the exit code. */
export function cli(argv: string[], app = process.env.APP_NAME, log: (line: string) => void = console.log): number {
  try {
    const { lines, passed } = selftest(path.resolve(argv[0] ?? '.'), app);
    for (const line of lines) log(line);
    return passed ? 0 : 1;
  } catch (error) {
    log(`waits self-test failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (isMain(import.meta.url)) {
  process.exitCode = cli(process.argv.slice(2));
}
