// Force-cancels a PR's older screenshot runs before a new one starts. GitHub's concurrency cancels
// their parts, but the last job runs even on a cancelled PR run. It then waits for a runner, and
// the new run waits behind it. A force-cancel skips that job. A run cancelled by hand still runs
// it, so its commit status still ends.
//
//   node replaced.ts   (in visual-shots/start; env: REPO, WORKFLOW, BRANCH, PR, GH_TOKEN with
//                       actions: write)

import { ghApi } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { dispatchedPr } from '../lib/pr-run.ts';
import type { Api } from '../lib/comment.ts';

type Run = { id: number; event: string; status: string; display_title?: string | null };

/** Force-cancels the PR's unfinished screenshot runs. One that can't be doesn't stop the rest. */
export function cancelReplaced(env: Record<string, string | undefined>, api: Api, say: (line: string) => void): void {
  const { REPO: repo, WORKFLOW: workflow, BRANCH: branch = '', PR: pr } = env;
  const { workflow_runs: runs } = api(
    'GET',
    `repos/${repo}/actions/workflows/${workflow}/runs?event=workflow_dispatch&branch=${encodeURIComponent(branch)}&per_page=50`,
  ) as { workflow_runs: Run[] };
  for (const run of runs) {
    if (run.status === 'completed' || dispatchedPr(run) !== Number(pr)) continue;
    try {
      api('POST', `repos/${repo}/actions/runs/${run.id}/force-cancel`);
      say(`Cancelled run ${run.id}, which the new one replaces.`);
    } catch (error) {
      say(`::notice::visual-shots/replaced: run ${run.id} wasn't cancelled: ${(error as Error).message}`);
    }
  }
}

/** The step: never fails the job, as GitHub's own concurrency still cancels the older run. */
export function main(env: Record<string, string | undefined>, api: Api = ghApi): void {
  try {
    cancelReplaced(env, api, (line) => console.log(line));
  } catch (error) {
    console.log(`::notice::visual-shots/replaced: ${(error as Error).message}`);
  }
}

if (isMain(import.meta.url)) main(process.env);
