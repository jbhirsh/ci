// Re-runs a finished run's jobs when GitHub found no runner and cancelled them (mostly macOS;
// sift#292), up to RERUNS times.
//
// GitHub drops all but one waiting follow-up. So each also looks
// at what failed or was cancelled since the last one finished.
//
// Usage: node rerun.ts
//   reads GITHUB_REPOSITORY, RUN_ID, RUN_ATTEMPT, WORKFLOW_ID, BRANCH, EVENT,
//   GH_TOKEN, APP_TOKEN and Actions' own GITHUB_WORKFLOW_REF.
//
// Runs and jobs are read as the CI app: job tokens share 1,000 requests an hour per repository.

import { isMain } from '../lib/entry.ts';
import { gh as shared } from '../mutation/sweep-notify.ts';

/** How many times a run is run again: attempts 1 to RERUNS ask for another. */
export const RERUNS = 3;

/** The workflows rerun-unstarted.yml waits for: only theirs are looked at again. */
export const WATCHED = [
  'CI',
  'E2E',
  'Visual shots',
  'Visual regression',
  'Code Security',
  'Claude Review',
  'PR description',
  'PR GIFs',
  'Mutation',
  'Mutation Testing',
  'Rules Assistant Eval',
  'PR',
  'Deployment Smoke Test',
  'Smoke gate',
  'Smoke gate for skipped builds',
];

/** How far back the look goes, so a run that keeps failing it can't grow it without end. */
export const LOOK_BACK_HOURS = 2;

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

  // Three re-runs (Jess, 2026-12-23): sift#292 lost two in a row, and an unstarted job hid nothing.
  // Only when every failed or cancelled job is unstarted, as rerun-failed-jobs takes all.
  const read: Call = (args) => call(args, env.APP_TOKEN);
  let out: string;
  try {
    out = read([
      'api',
      '--paginate',
      `repos/${repo}/actions/runs/${id}/jobs?per_page=100`,
      '--jq',
      '.jobs[] | {id, name, conclusion, steps: (.steps | length)}',
    ]);
  } catch (error) {
    // PR description runs delete the finished ones before them (pr-template/older-runs.ts).
    if ((error as Error).message.includes('HTTP 404')) return `Not run again: run ${id} was deleted.`;
    throw error;
  }
  const jobs = lines<Job>(out);
  const unpassed = jobs.filter((job) => !['success', 'skipped', 'neutral'].includes(job.conclusion ?? ''));
  if (unpassed.length === 0) return 'Not run again: every job passed or was skipped.';
  const own = unpassed.find((job) => !unstarted(job, repo, call));
  if (own)
    return `Not run again: ${own.name} (${own.conclusion ?? 'no conclusion'}) is not a job GitHub never started.`;

  // A newer PR or dispatch run makes this one stale. A rerun could cancel a newer, unfinished push
  // run (shared concurrency group); finished ones replace nothing. Run ids only grow.
  const later = lines<{ id: number; status: string }>(
    read([
      'api',
      `repos/${repo}/actions/workflows/${workflow}/runs?branch=${encodeURIComponent(branch)}&event=${event}&per_page=20`,
      '--jq',
      '.workflow_runs[] | {id, status}',
    ]),
  ).filter((run) => run.id > Number(id) && (event !== 'push' || run.status !== 'completed'));
  if (later[0]) return `Not run again: run ${String(later[0].id)} is newer on ${branch}.`;

  // Uses the CI app token: Actions-token reruns wake no `workflow_run` for visual review, reports,
  // GIFs.
  try {
    call(['api', '-X', 'POST', `repos/${repo}/actions/runs/${id}/rerun-failed-jobs`], env.APP_TOKEN);
  } catch (error) {
    // Two follow-ups can look at one run.
    if ((error as Error).message.includes('already running')) return `Run ${id} is already running again.`;
    throw error;
  }
  return `GitHub never started ${unpassed.map((job) => job.name).join(', ')}: running again.`;
}

interface Finished {
  id: number;
  run_attempt: number;
  workflow_id: number;
  head_branch: string | null;
  event: string;
  updated_at: string;
  repo: string | null;
}

/** The watched runs that failed or were cancelled since the last follow-up that finished. */
function missed(env: Record<string, string | undefined>, call: Call, now: number): Finished[] {
  const repo = env.GITHUB_REPOSITORY ?? '';
  const own = /\/workflows\/([^@]+)@/.exec(env.GITHUB_WORKFLOW_REF ?? '')?.[1];
  if (!own) return [];
  const read: Call = (args) => call(args, env.APP_TOKEN);
  const since = read([
    'api',
    `repos/${repo}/actions/workflows/${own}/runs?status=success&per_page=1`,
    '--jq',
    '.workflow_runs[].created_at',
  ]).trim();
  if (since === '') return [];
  const floor = `${new Date(now - LOOK_BACK_HOURS * 3_600_000).toISOString().slice(0, 19)}Z`;
  const from = since > floor ? since : floor;
  const watched = new Set(
    lines<{ id: number; name: string }>(
      read(['api', `repos/${repo}/actions/workflows?per_page=100`, '--jq', '.workflows[] | {id, name}']),
    )
      .filter((workflow) => WATCHED.includes(workflow.name))
      .map((workflow) => workflow.id),
  );
  return ['cancelled', 'failure']
    .flatMap((status) =>
      lines<Finished>(
        read([
          'api',
          `repos/${repo}/actions/runs?status=${status}&per_page=100`,
          '--jq',
          '.workflow_runs[] | {id, run_attempt, workflow_id, head_branch, event, updated_at, repo: .head_repository.full_name}',
        ]),
      ),
    )
    .filter(
      (run) =>
        run.updated_at >= from && run.repo === repo && watched.has(run.workflow_id) && String(run.id) !== env.RUN_ID,
    );
}

/** The run that started this follow-up, then the ones whose follow-ups GitHub dropped. */
export function sweep(env: Record<string, string | undefined>, call: Call = gh, now: number = Date.now()): string[] {
  const said: string[] = [];
  const failed: string[] = [];
  const attempt = (run: Record<string, string | undefined>) => {
    try {
      said.push(rerun(run, call));
    } catch (error) {
      failed.push(`run ${run.RUN_ID ?? '?'}: ${(error as Error).message}`);
    }
  };
  attempt(env);
  for (const run of missed(env, call, now)) {
    // Every job in the repository shares the limit: the next follow-up looks instead.
    if (failed.some((line) => line.includes('rate limit'))) break;
    attempt({
      ...env,
      RUN_ID: String(run.id),
      RUN_ATTEMPT: String(run.run_attempt),
      WORKFLOW_ID: String(run.workflow_id),
      BRANCH: run.head_branch ?? '',
      EVENT: run.event,
    });
  }
  // A failed job isn't "since the last that finished", so the next follow-up looks again.
  if (failed.length > 0) throw new Error([...said, ...failed].join('\n'));
  return said;
}

if (isMain(import.meta.url)) console.log(sweep(process.env).join('\n'));
