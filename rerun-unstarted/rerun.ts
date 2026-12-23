// Runs a finished run's jobs again when GitHub never started them:
// it found no runner and cancelled each with "The job was not acquired by
// Runner of type hosted even after multiple attempts". That is macOS
// capacity, mostly, and it holds a PR's merge though nothing in it failed
// (sift#292 lost its Mac jobs three times, 2026-12-23).
//
// Up to three times (RERUNS, Jess, 2026-12-23: sift#292 was dropped twice in
// a row, and a job that never started ran nothing a re-run could hide), each
// after the last finished, so GitHub's own wait for a runner spaces them. And
// only when every job that failed or was
// cancelled is one of those: POST rerun-failed-jobs takes them all, so a run
// with a real failure, or a job someone or a newer push cancelled, is left
// as it is. So is a run its workflow has since replaced, on the same branch
// and event: a newer pull request (or dispatched) run makes this one stale,
// and a newer push run still going could be cancelled by running this one
// again (a shared concurrency group). A finished push run replaces nothing:
// each merge's own screenshots are still wanted.
//
// The re-run is asked for with the CI app's token: a run the Actions token
// starts wakes no `workflow_run` listener, so visual review, the job reports
// and the PR GIFs would never see it finish. Everything is read with the
// job's own token.
//
// Usage: node rerun.ts
//   reads GITHUB_REPOSITORY, RUN_ID, RUN_ATTEMPT, WORKFLOW_ID, BRANCH, EVENT,
//   GH_TOKEN (reads) and APP_TOKEN (the re-run).

import { isMain } from '../lib/entry.ts';
import { gh as shared } from '../mutation/sweep-notify.ts';

/** How many times a run is run again: attempts 1 to RERUNS ask for another. */
export const RERUNS = 3;

/** What GitHub says on a job it found no runner for. */
export const UNSTARTED = 'was not acquired by Runner';

export type Call = (args: string[], token?: string) => string;

interface Job {
  id: number;
  name: string;
  conclusion: string | null;
  steps: number;
}

/** gh, as the job's token, or as `token` for the one call. */
export const gh: Call = (args, token) =>
  shared(args, undefined, token ? { ...process.env, GH_TOKEN: token } : undefined);

/** One JSON value a line, as `gh api --jq` prints them. */
function lines<T>(out: string): T[] {
  return out
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as T);
}

/** Whether GitHub never started the job: no step ran, and its annotation says why. */
function unstarted(job: Job, repo: string, call: Call): boolean {
  if (job.steps > 0) return false;
  return call(['api', `repos/${repo}/check-runs/${String(job.id)}/annotations`, '--jq', '.[].message']).includes(
    UNSTARTED,
  );
}

/** Re-runs the run's jobs when GitHub never started any that didn't pass; says what it did. */
export function rerun(env: Record<string, string | undefined>, call: Call = gh): string {
  const {
    GITHUB_REPOSITORY: repo = '',
    RUN_ID: id = '',
    WORKFLOW_ID: workflow = '',
    BRANCH: branch = '',
    EVENT: event = '',
  } = env;
  if (!(Number(env.RUN_ATTEMPT) <= RERUNS)) return `Not run again: this was attempt ${env.RUN_ATTEMPT ?? '?'}.`;

  const jobs = lines<Job>(
    call([
      'api',
      '--paginate',
      `repos/${repo}/actions/runs/${id}/jobs?per_page=100`,
      '--jq',
      '.jobs[] | {id, name, conclusion, steps: (.steps | length)}',
    ]),
  );
  const unpassed = jobs.filter((job) => !['success', 'skipped', 'neutral'].includes(job.conclusion ?? ''));
  if (unpassed.length === 0) return 'Not run again: every job passed or was skipped.';
  const own = unpassed.find((job) => !unstarted(job, repo, call));
  if (own)
    return `Not run again: ${own.name} (${own.conclusion ?? 'no conclusion'}) is not a job GitHub never started.`;

  // Newer runs of this workflow on the branch, for the same event. Run ids only grow.
  const later = lines<{ id: number; status: string }>(
    call([
      'api',
      `repos/${repo}/actions/workflows/${workflow}/runs?branch=${encodeURIComponent(branch)}&event=${event}&per_page=20`,
      '--jq',
      '.workflow_runs[] | {id, status}',
    ]),
  ).filter((run) => run.id > Number(id) && (event !== 'push' || run.status !== 'completed'));
  if (later[0]) return `Not run again: run ${String(later[0].id)} is newer on ${branch}.`;

  call(['api', '-X', 'POST', `repos/${repo}/actions/runs/${id}/rerun-failed-jobs`], env.APP_TOKEN);
  return `GitHub never started ${unpassed.map((job) => job.name).join(', ')}: running again.`;
}

if (isMain(import.meta.url)) console.log(rerun(process.env));
