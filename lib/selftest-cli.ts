// The command line the tools' self-tests share: `node <tool>/selftest.ts <app dir>`.

import path from 'node:path';

/**
 * Runs `selftest` on the app at `argv[0]` and prints what it returns. Returns the exit code, 1 when
 * it throws. `name` goes in the error.
 */
export function selftestCli(
  name: string,
  selftest: (root: string) => string[],
  argv: string[],
  log: (line: string) => void,
): number {
  try {
    for (const line of selftest(path.resolve(argv[0] ?? '.'))) log(line);
    return 0;
  } catch (error) {
    log(`${name} self-test failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
