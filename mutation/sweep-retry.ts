// Reruns a sweep's failed shards once, if all lost runners, before calling Claude (Jess,
// 2026-12-10; ci run 48617127330, shard 22). A run can't re-run its own jobs: `lost` runs in
// mutation-sweep.yml's `report` job, `rerun` in mutation-sweep-retry.yml. A shard that fails
// before Stryker starts (a bad install) counts as lost. A second failure reports as usual.
//
// Usage:
//
//     node sweep-retry.ts lost <logs dir> <results dir> <shard count>
//       <logs dir> holds stryker-sweep-log-<n> directories, <results dir>
//       stryker-sweep-results-<n> ones; reads RUN_ATTEMPT.
//     node sweep-retry.ts rerun
//       reads GITHUB_REPOSITORY, RUN_ID, RUN_ATTEMPT and CONCLUSION, the
//       finished sweep run's, and GH_TOKEN.

import { existsSync, readdirSync } from 'node:fs';
import { setOutput } from '../lib/actions.ts';
import { isMain } from '../lib/entry.ts';
import { gh } from './sweep-notify.ts';

/** The marker artifact a first attempt leaves when it asks for a re-run. */
export const MARKER = 'mutation-sweep-retry';

/** The shard numbers a download directory holds, from `<prefix><n>` names. */
export function shardsIn(dir: string, prefix: string): Set<number> {
  if (!existsSync(dir)) return new Set();
  return new Set(
    readdirSync(dir)
      .filter((name) => name.startsWith(prefix))
      .map((name) => Number(name.slice(prefix.length))),
  );
}

/**
 * Whether the failed shards are all lost runners: some shard left no results, and none of those
 * left a log. A shard whose Stryker ran always uploads its log.
 */
export function allLost(count: number, logs: Set<number>, results: Set<number>): boolean {
  const failed = Array.from({ length: count }, (_, i) => i + 1).filter((n) => !results.has(n));
  return failed.length > 0 && failed.every((n) => !logs.has(n));
}

/** The `lost` step: whether this first attempt should be run again. */
export function lost(args: string[], env: Record<string, string | undefined>): boolean {
  const [logsDir = '', resultsDir = '', count = '0'] = args;
  return (
    env.RUN_ATTEMPT === '1' &&
    allLost(Number(count), shardsIn(logsDir, 'stryker-sweep-log-'), shardsIn(resultsDir, 'stryker-sweep-results-'))
  );
}

type Call = (args: string[]) => string;

/** The `rerun` step: re-runs the run's failed jobs when it asked to; says what it did. */
export function rerun(env: Record<string, string | undefined>, call: Call): string {
  const run = `repos/${env.GITHUB_REPOSITORY ?? ''}/actions/runs/${env.RUN_ID ?? ''}`;
  if (env.CONCLUSION !== 'failure' || env.RUN_ATTEMPT !== '1') {
    return `Not run again: attempt ${env.RUN_ATTEMPT ?? '?'}, ${env.CONCLUSION ?? 'no conclusion'}.`;
  }
  const names = call(['api', `${run}/artifacts?name=${MARKER}`, '--jq', '.artifacts[].name']);
  if (!names.split('\n').includes(MARKER)) return 'Not run again: a shard failed for a reason of its own.';
  call(['api', '-X', 'POST', `${run}/rerun-failed-jobs`]);
  return 'Every failed shard lost its runner: its failed jobs run again.';
}

/** The script: runs one mode, writing its output; returns the exit code. */
export function main(args: string[], env: Record<string, string | undefined>, call: Call = gh): number {
  const [mode, ...rest] = args;
  if (mode === 'lost') {
    const retry = lost(rest, env);
    setOutput('retry', String(retry));
    console.log(retry ? 'Every failed shard lost its runner: asking for a re-run.' : 'No re-run.');
    return 0;
  }
  if (mode === 'rerun') {
    console.log(rerun(env, call));
    return 0;
  }
  console.error('Usage: sweep-retry.ts lost <logs dir> <results dir> <count> | rerun');
  return 2;
}

if (isMain(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2), process.env);
}
