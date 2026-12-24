// Self-test of the commit check: `node commits/selftest.ts <app dir>`. Checks
// the checkout's last commits, read from git, so an unparseable shape fails
// here first. Findings on main's history are printed, not judged.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { problems } from './check.ts';
import type { Commit } from './check.ts';
import { isMain } from '../lib/entry.ts';

/** How far back to read. */
export const DEPTH = 200;

/**
 * The checkout's last commits, as the check sees them. `git log` names no
 * GitHub login, so Dependabot is recognised by its author name.
 */
export function gitCommits(root: string): Commit[] {
  const out = execFileSync('git', ['log', `-n${DEPTH}`, '--format=%h%x00%P%x00%an%x00%B%x1e'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return out
    .split('\x1e')
    .map((record) => record.replace(/^\n/, ''))
    .filter((record) => record !== '')
    .map((record) => {
      const [sha = '', parents = '', author = '', message = ''] = record.split('\0');
      return {
        sha,
        login: author === 'dependabot[bot]' ? author : '',
        parents: parents.split(' ').filter(Boolean).length,
        message: message.replace(/\n+$/, ''),
      };
    });
}

/**
 * Runs the rules over the app's history and returns what to print; throws
 * when the history can't be read.
 */
export function selftest(root: string): string[] {
  const commits = gitCommits(root);
  if (commits.length === 0) throw new Error(`no commits in ${root}`);
  const flagged = commits.filter((commit) => problems(commit).length > 0);
  return [
    `commits: read ${commits.length} commits; the rules would flag ${flagged.length} of them.`,
    ...flagged.slice(0, 10).map((c) => `  ${c.sha} ${c.message.split('\n')[0]}`),
  ];
}

/**
 * Runs the self-test on the app at `argv[0]` and returns the exit code.
 */
export function cli(argv: string[], log: (line: string) => void = console.log): number {
  try {
    for (const line of selftest(path.resolve(argv[0] ?? '.'))) log(line);
    return 0;
  } catch (error) {
    log(`commits self-test failed: ${error instanceof Error ? error.message : error}`);
    return 1;
  }
}

if (isMain(import.meta.url)) {
  process.exitCode = cli(process.argv.slice(2));
}
