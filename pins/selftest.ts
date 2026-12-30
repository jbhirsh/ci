// Self-test of the pins check against an app: `node pins/selftest.ts <app dir>`. A file it can't
// read fails here before the app's CI. Main's pins and ignores are printed, not judged: the app's
// own CI step fails on them.

import { findings } from './check.ts';
import { isMain } from '../lib/entry.ts';
import { selftestCli } from '../lib/selftest-cli.ts';

/**
 * Runs the check over the app and returns what to print; throws when a file
 * can't be read.
 */
export function selftest(root: string): string[] {
  const found = findings(root);
  return [
    `pins: ${found.length} pinned or ignored without a reason.`,
    ...found.map(({ file, line, message }) => `  ${file}:${line}: ${message}`),
  ];
}

/**
 * Runs the self-test on the app at `argv[0]` and returns the exit code.
 */
export function cli(argv: string[], log: (line: string) => void = console.log): number {
  return selftestCli('pins', selftest, argv, log);
}

if (isMain(import.meta.url)) {
  process.exitCode = cli(process.argv.slice(2));
}
