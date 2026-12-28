// Tells the owner a weekly mutation sweep failed (mutation-sweep.yml's `notify` job). Without it a
// failure only turns a run red that nobody opens. BoardGames' 2 December sweep stopped on one
// failing test, unreported. It opens one "Mutation sweep failed" issue, or comments on the open one or on
// Claude's open fix.
//
//   node mutation/sweep-notify.ts      reads RESULTS (the jobs' results as JSON), RUN_URL, SHA and
//                                       GITHUB_REPOSITORY, and calls `gh api` with GH_TOKEN

import { spawnSync } from 'node:child_process';
import { isMain } from '../lib/entry.ts';

export const TITLE = 'Mutation sweep failed';
/** What Claude's fix is labelled (the callers' `autofix` job). */
export const LABEL = 'mutation-sweep';

/** Whether any part of the sweep failed (a cancelled run is the owner's own doing). */
export function failedParts(results: Record<string, string>): string[] {
  return Object.entries(results)
    .filter(([, result]) => result === 'failure')
    .map(([name]) => name);
}

/** The issue's body, or the comment's, for one failed run. */
export function bodyFor(parts: readonly string[], runUrl: string, sha: string): string {
  return [
    `The mutation sweep of \`${sha.slice(0, 10)}\` failed: [the run](${runUrl}).`,
    '',
    `- Failed: ${parts.map((p) => `\`${p}\``).join(', ')}`,
    "- The score and the surviving mutants are in the summary of the run's `merge` job.",
    '- A shard failing before it tests anything (a failing test in the initial run, say) means the baseline PR runs start from was not refreshed.',
  ].join('\n');
}

type Call = (args: string[], input?: string) => string;

/** Opens the issue, or comments on the open one; returns its number, or null when nothing failed. */
export function notify(
  results: Record<string, string>,
  env: { repo: string; runUrl: string; sha: string },
  call: Call,
): number | null {
  const parts = failedParts(results);
  if (parts.length === 0) return null;
  const body = bodyFor(parts, env.runUrl, env.sha);
  const open = JSON.parse(call(['api', `repos/${env.repo}/issues?state=open&per_page=100`])) as {
    number: number;
    title: string;
    pull_request?: unknown;
    labels?: { name: string }[];
  }[];
  const isFix = (i: (typeof open)[number]) => i.pull_request && i.labels?.some((l) => l.name === LABEL);
  const existing = open.find(isFix) ?? open.find((i) => i.title === TITLE && !i.pull_request);
  if (existing) {
    call(
      ['api', '-X', 'POST', `repos/${env.repo}/issues/${existing.number}/comments`, '--input', '-'],
      JSON.stringify({ body }),
    );
    return existing.number;
  }
  const made = JSON.parse(
    call(['api', '-X', 'POST', `repos/${env.repo}/issues`, '--input', '-'], JSON.stringify({ title: TITLE, body })),
  ) as { number: number };
  return made.number;
}

/** Runs `gh`, throwing with its message when it fails. */
export function gh(args: string[], input?: string, env?: NodeJS.ProcessEnv): string {
  const run = spawnSync('gh', args, { encoding: 'utf8', input, env });
  if (run.status !== 0) throw new Error(`gh ${args.slice(0, 3).join(' ')} failed: ${run.stderr}`);
  return run.stdout;
}

/** The job's step: what to report, from the environment the workflow sets. */
export function main(env: Record<string, string | undefined>, call: Call = gh): string {
  const results = JSON.parse(env.RESULTS ?? '{}') as Record<string, string>;
  const number = notify(
    results,
    { repo: env.GITHUB_REPOSITORY ?? '', runUrl: env.RUN_URL ?? '', sha: env.SHA ?? '' },
    call,
  );
  return number === null ? 'Nothing failed.' : `Reported on issue #${number}.`;
}

if (isMain(import.meta.url)) {
  console.log(main(process.env));
}
