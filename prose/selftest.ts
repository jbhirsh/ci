// Self-test of the writing check: `node prose/selftest.ts <app dir>`. It reads all the check reads,
// so an unreadable file fails here first. Main's findings are printed, not judged.

import path from 'node:path';
import { isMain } from '../lib/entry.ts';
import { repoFindings } from './check.ts';
import { lineOf } from './rules.ts';

/** Runs the check over the app and returns what to print; throws when a file can't be read. */
export function selftest(root: string): string[] {
  const found = repoFindings(root);
  return [`prose: ${found.length} to fix.`, ...found.map((f) => `  ${f.file}: ${lineOf(f)}`)];
}

/** Runs the self-test on the app at `argv[0]` and returns the exit code. */
export function cli(argv: string[], log: (line: string) => void = console.log): number {
  try {
    for (const line of selftest(path.resolve(argv[0] ?? '.'))) log(line);
    return 0;
  } catch (error) {
    log(`prose self-test failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (isMain(import.meta.url)) {
  process.exitCode = cli(process.argv.slice(2));
}
