// Self-test against an app's checkout: `node comment-only/selftest.ts <app dir>`.
// It reads every tracked file the comparison understands, with the app's TypeScript. A file it
// reads as null would never be skipped, so it is printed; a crash fails the job.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isMain } from '../lib/entry.ts';
import { codeOf, readable } from './code.ts';
import { typescriptFor } from './git.ts';

/** Reads each file and returns what to print. */
export function selftest(root: string): string[] {
  const api = typescriptFor(root);
  if (!api) throw new Error('no TypeScript to read the app with');
  const files = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 26 })
    .split('\0')
    .filter((f) => readable(f) && existsSync(path.join(root, f)));
  const unread = files.filter((f) => codeOf(api, f, readFileSync(path.join(root, f), 'utf8')) === null);
  return [
    `comment-only: read ${files.length - unread.length} of ${files.length} files.`,
    ...unread.map((f) => `  unread: ${f}`),
  ];
}

/** Runs the self-test on the app at `argv[0]` and returns the exit code. */
export function cli(argv: string[], log: (line: string) => void = console.log): number {
  try {
    for (const line of selftest(path.resolve(argv[0] ?? '.'))) log(line);
    return 0;
  } catch (error) {
    log(`comment-only self-test failed: ${error instanceof Error ? error.message : error}`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = cli(process.argv.slice(2));
