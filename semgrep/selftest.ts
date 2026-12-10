// Self-test of the Semgrep gate against an app's checkout:
// `node semgrep/selftest.ts <app dir>`. Checks the app's `semgrep`
// settings parse and name paths that exist, and prints the command the gate
// would run. Semgrep itself isn't run: it's a Python tool the action
// installs, and its registry rules change from week to week. It warns of a
// `nosemgrep` comment in a tracked file, which the scan ignores
// (`--disable-nosem`): a finding it hid would fail the next PR.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { appConfig } from '../lib/app.ts';
import { missingPaths, semgrepArgs, settings } from './scan.ts';
import { isMain } from '../lib/entry.ts';

/**
 * @returns what to print
 */
export function selftest(root: string): string[] {
  const options = settings(appConfig('semgrep', root));
  const missing = missingPaths(options, root);
  if (missing.length > 0)
    throw new Error(`semgrep.paths names what isn't there: ${missing.join(', ')}`);
  return [
    `semgrep: would run semgrep ${semgrepArgs(options).join(' ')}`,
    ...nosemFiles(root).map((file) => `semgrep: warn: ${file} has a nosemgrep comment, ignored`),
  ];
}

/** A comment that would tell Semgrep to skip its line. */
export const NOSEM = /(?:#|\/\/|\/\*|<!--)\s*nosem(?:grep)?\b/;

/** The tracked files holding a `nosemgrep` comment. */
export function nosemFiles(root: string): string[] {
  let tracked: string[];
  try {
    tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean);
  } catch {
    return [];
  }
  return tracked.filter((file) => {
    try {
      return NOSEM.test(readFileSync(path.join(root, file), 'utf8'));
    } catch {
      return false;
    }
  });
}

/**
 * Runs the self-test on the app at `argv[0]` and returns the exit code.
 */
export function cli(argv: string[], log: (line: string) => void = console.log): number {
  try {
    for (const line of selftest(path.resolve(argv[0] ?? '.'))) log(line);
    return 0;
  } catch (error) {
    log(`semgrep self-test failed: ${error instanceof Error ? error.message : error}`);
    return 1;
  }
}

if (isMain(import.meta.url)) {
  process.exitCode = cli(process.argv.slice(2));
}
