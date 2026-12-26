// Cancels a PR's unfinished runs that nothing needs: an older commit's while it is open. Once it
// is merged or closed, all started before that. Later ones are the merge's own (sift's README
// screenshots, on `closed`). Main's pushes, schedules and `workflow_run` runs are never touched.
// Concurrency groups don't see a close, and some queue rather than cancel.
//
//   node cancel.ts   (env: REPO, PR, BEFORE, GITHUB_RUN_ID, GH_TOKEN with actions: write)

import { ghApi } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { dispatchedPr } from '../lib/pr-run.ts';
import type { Api } from '../lib/comment.ts';

type Run = {
  id: number;
  event: string;
  status: string;
  head_sha: string;
  created_at: string;
  display_title?: string | null;
};

type Pull = {
  state: string;
  closed_at: string | null;
  head: { sha: string; ref: string; repo: { full_name: string; default_branch: string } | null };
};

/** Whether a run is this PR's, by how it was started. */
function ofPull(run: Run, pr: number): boolean {
  if (run.event === 'workflow_dispatch') return dispatchedPr(run) === pr;
  return run.event === 'pull_request' || run.event === 'deployment_status';
}

/** Cancels what nothing needs. One run that can't be cancelled doesn't stop the rest. */
export function cancelOlder(env: Record<string, string | undefined>, api: Api, say: (line: string) => void): void {
  const { REPO: repo = '', PR: number, BEFORE: before, GITHUB_RUN_ID: current } = env;
  // Read live: a job that waited for a runner may hold an older event.
  const read = () => api('GET', `repos/${repo}/pulls/${number}`) as Pull;
  const pull = read();
  const { sha, ref, repo: from } = pull.head;
  // A fork's branch name may be one of ours, so its runs are left alone.
  if (from?.full_name !== repo || ref === from.default_branch) return;
  const open = pull.state === 'open';
  if (!open) {
    const head = encodeURIComponent(`${repo.split('/')[0]}:${ref}`);
    const others = api('GET', `repos/${repo}/pulls?state=open&head=${head}`) as unknown[];
    if (others.length > 0) {
      say(`Kept every run: another open PR uses ${ref}.`);
      return;
    }
  }
  const list = (query: string) =>
    (api('GET', `repos/${repo}/actions/runs?${query}&per_page=100`) as { workflow_runs: Run[] }).workflow_runs;
  // A preview's smoke test names no branch, only its commit.
  const old = open ? before : sha;
  const runs = [...list(`branch=${encodeURIComponent(ref)}`), ...(old ? list(`head_sha=${old}`) : [])];
  // Read again after listing, or a push in between would make the new commit's runs look old.
  const now = read();
  const seen = new Set([Number(current)]);
  for (const run of runs) {
    if (seen.has(run.id)) continue;
    seen.add(run.id);
    if (run.status === 'completed' || !ofPull(run, Number(number))) continue;
    if (now.state === 'open' ? run.head_sha === now.head.sha : !(run.created_at < (now.closed_at ?? ''))) continue;
    // A by-hand run's last job would still run and wait for a runner (visual-shots/replaced.ts).
    // Others keep their `always()` steps.
    const how = run.event === 'workflow_dispatch' ? 'force-cancel' : 'cancel';
    try {
      api('POST', `repos/${repo}/actions/runs/${run.id}/${how}`);
      say(`Cancelled run ${run.id} (${run.head_sha.slice(0, 7)}).`);
    } catch (error) {
      say(`::notice::cancel-older: run ${run.id} wasn't cancelled: ${(error as Error).message}`);
    }
  }
}

/** The step: never fails the job, which may be a required check. */
export function main(env: Record<string, string | undefined>, api: Api = ghApi): void {
  try {
    cancelOlder(env, api, (line) => console.log(line));
  } catch (error) {
    console.log(`::notice::cancel-older: ${(error as Error).message}`);
  }
}

if (isMain(import.meta.url)) main(process.env);
