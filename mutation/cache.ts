// The cache keys Stryker's incremental results are saved and restored under.
//
// Keys can't be overwritten, so each run saves its own and prefixes restore the newest.
// `<prefix>-pr-<n>-` holds a PR's last results. `<prefix>-main-` holds main's baseline (last sweep
// or merge run). PRs see only their own caches and main's, so results never leak between PRs. Keys
// use PR numbers: branch names may hold commas, keys can't.
//
// Usage: node cache.ts pr <number> | main
// Writes outputs `key` and `restore-keys` (newline-separated).

import { createHash } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setOutput } from '../lib/actions.ts';
import { appRoot } from '../lib/app.ts';
import { readSettings } from './settings.ts';
import { isMain } from '../lib/entry.ts';

/**
 * A path-ordered hash of names and contents matching the globs under `root`. '' without globs.
 */
export function filesHash(globs: string[], root: string) {
  if (globs.length === 0) return '';
  const files = [...new Set(globs.flatMap((glob) => globSync(glob, { cwd: root })))].sort();
  const hash = createHash('sha256');
  for (const file of files) {
    try {
      hash
        .update(`${file}\0`)
        .update(readFileSync(path.join(root, file)))
        .update('\0');
    } catch {
      // A directory the glob matched: its files are matched on their own.
    }
  }
  return hash.digest('hex').slice(0, 16);
}

/**
 * This run's key and the prefixes to restore from.
 */
export function cacheKeys({
  prefix,
  pr,
  hash,
  restoreMain,
  runId,
  attempt,
}: {
  prefix: string;
  pr: number | null;
  hash: string;
  restoreMain: boolean;
  runId: string;
  attempt: string;
}) {
  const main = `${prefix}-main-`;
  if (pr === null) return { key: `${main}${runId}-${attempt}`, restoreKeys: [main] };
  const own = `${prefix}-pr-${pr}-${hash ? `${hash}-` : ''}`;
  return { key: `${own}${runId}-${attempt}`, restoreKeys: restoreMain ? [own, main] : [own] };
}

/**
 * The command line. Returns the exit code.
 */
export function main(args: string[], root: string = appRoot(), env: Record<string, string | undefined> = process.env) {
  const [kind, number] = args;
  const pr = Number(number);
  if (!(kind === 'main' || (kind === 'pr' && Number.isInteger(pr) && pr > 0))) {
    console.error('Usage: cache.ts pr <number> | main');
    return 2;
  }
  const { cache } = readSettings(root);
  const { key, restoreKeys } = cacheKeys({
    prefix: cache.prefix,
    pr: kind === 'pr' ? pr : null,
    // Changing a `restartOn` file (dependencies, a shared test helper) drops the PR's earlier
    // results. Stryker only detects changes in mutated code and covering tests.
    hash: filesHash(cache.restartOn, root),
    // With `restoreMain`, a PR without results of its own starts from main's.
    restoreMain: cache.restoreMain,
    runId: env.GITHUB_RUN_ID ?? 'local',
    attempt: env.GITHUB_RUN_ATTEMPT ?? '1',
  });
  setOutput('key', key);
  setOutput('restore-keys', restoreKeys.join('\n'));
  return 0;
}

if (isMain(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
