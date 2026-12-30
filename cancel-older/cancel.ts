// Cancels a PR's unfinished runs that nothing needs: an older commit's while it is open, all
// earlier ones once closed. Later ones are the merge's own. Main's pushes and schedules are never
// touched. It also deletes the finished run a push leaves of pr-close.yml.
//
// GitHub files follow-up runs under main. Some name their commit in their title.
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
  head_branch?: string | null;
  created_at: string;
  display_title?: string | null;
  path?: string;
  conclusion?: string | null;
};

type Pull = {
  state: string;
  closed_at: string | null;
  head: { sha: string; ref: string; repo: { full_name: string; default_branch: string } | null };
};

/** Whether a run is this PR's, by how it was started. */
function ofPull(run: Run, pr: number): boolean {
  if (run.event === 'workflow_dispatch') return dispatchedPr(run) === pr;
  // CodeQL's default setup runs under the PR's own ref, not its branch.
  if (run.event === 'dynamic') return run.head_branch === `refs/pull/${pr}/head`;
  return run.event === 'pull_request' || run.event === 'deployment_status';
}

/** The runs that may be stale: the branch's, CodeQL's, and those of the commit `old`. */
function candidates(
  { repo, number, ref, old }: { repo: string; number: string; ref: string; old: string | undefined },
  api: Api,
  say: (line: string) => void,
): Run[] {
  const list = (query: string) =>
    (api('GET', `repos/${repo}/actions/runs?${query}&per_page=100`) as { workflow_runs: Run[] }).workflow_runs;
  const runs = list(`branch=${encodeURIComponent(ref)}`);
  try {
    runs.push(...list(`branch=${encodeURIComponent(`refs/pull/${number}/head`)}`));
  } catch (error) {
    // The other runs are still cancelled.
    say(`::notice::cancel-older: CodeQL's runs weren't listed: ${(error as Error).message}`);
  }
  // A preview's smoke test names no branch, only its commit.
  if (old) runs.push(...list(`head_sha=${old}`));
  return runs;
}

/** Deletes or cancels one run, if nothing needs it now that the PR is at `now`. */
function drop(
  { run, repo, number, ref, now }: { run: Run; repo: string; number: number; ref: string; now: Pull },
  api: Api,
  say: (line: string) => void,
) {
  // A push's pr-close.yml run did its work as it was queued. It would leave a skipped line on the PR.
  if (
    run.conclusion === 'skipped' &&
    run.event === 'push' &&
    run.head_branch === ref &&
    run.path === '.github/workflows/pr-close.yml'
  ) {
    try {
      api('DELETE', `repos/${repo}/actions/runs/${run.id}`);
    } catch (error) {
      say(`::notice::cancel-older: run ${run.id} wasn't deleted: ${(error as Error).message}`);
    }
    return;
  }
  if (run.status === 'completed' || !ofPull(run, number) || stillNeeded(run, now)) return;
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

/** Whether a running run of this PR still has a use: for an open PR, the new commit's. */
function stillNeeded(run: Run, now: Pull) {
  if (now.state !== 'open') return !(run.created_at < (now.closed_at ?? ''));
  // Its pictures may be the new commit's too: visual-shots/start cancels it when they aren't.
  return Boolean(run.path?.endsWith('/visual-shots.yml')) || run.head_sha === now.head.sha;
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
  const old = open ? before : sha;
  const runs = candidates({ repo, number: number ?? '', ref, old }, api, say);
  // Read again after listing, or a push in between would make the new commit's runs look old.
  const now = read();
  const seen = new Set([Number(current)]);
  for (const run of runs) {
    if (seen.has(run.id)) continue;
    seen.add(run.id);
    drop({ run, repo, number: Number(number), ref, now }, api, say);
  }
  // The commits of the runs just listed. The event's `before` alone would miss some: a later
  // event can replace a push's run while it waits.
  const stale = new Set(runs.map((run) => run.head_sha));
  if (old) stale.add(old);
  if (now.state === 'open') stale.delete(now.head.sha);
  if (stale.size > 0) cancelFollowUps({ repo, pr: Number(number), stale, main: from.default_branch }, api, say);
}

/** Whether a commit's follow-up runs are of no use to anyone else. */
function unneeded({ repo, pr, sha, main }: { repo: string; pr: number; sha: string; main: string }, api: Api): boolean {
  // A commit already on main has main's own follow-ups, which settle other PRs.
  const { status: where } = api('GET', `repos/${repo}/compare/${main}...${sha}`) as { status: string };
  if (where === 'behind' || where === 'identical') return false;
  // Another open PR may be at that commit, such as one stacked on this branch.
  const pulls = api('GET', `repos/${repo}/commits/${sha}/pulls?per_page=100`) as {
    number: number;
    state: string;
    head: { sha: string };
  }[];
  return !pulls.some((p) => p.number !== pr && p.state === 'open' && p.head.sha === sha);
}

/** Cancels the waiting follow-up runs of commits this PR no longer needs. */
function cancelFollowUps(
  { repo, pr, stale, main }: { repo: string; pr: number; stale: Set<string>; main: string },
  api: Api,
  say: (line: string) => void,
): void {
  // Asked only for a commit with a run waiting, and once.
  const asked = new Map<string, boolean>();
  const wanted = (sha: string) => {
    const known = asked.get(sha) ?? unneeded({ repo, pr, sha, main }, api);
    asked.set(sha, known);
    return known;
  };
  // Its waiting runs are useless for such a commit now. A running one may be posting, so it finishes.
  const workflow = 'visual-review.yml';
  for (const status of ['queued', 'pending']) {
    try {
      const route = `repos/${repo}/actions/workflows/${workflow}/runs?status=${status}&per_page=100`;
      for (const run of (api('GET', route) as { workflow_runs: Run[] }).workflow_runs) {
        const sha = / · ([0-9a-f]{40})$/.exec(run.display_title ?? '')?.[1];
        if (!sha || !stale.has(sha)) continue;
        try {
          if (!wanted(sha)) continue;
          api('POST', `repos/${repo}/actions/runs/${run.id}/cancel`);
          say(`Cancelled ${workflow} run ${run.id} (${sha.slice(0, 7)}).`);
        } catch (error) {
          say(`::notice::cancel-older: run ${run.id} wasn't cancelled: ${(error as Error).message}`);
        }
      }
    } catch (error) {
      say(`::notice::cancel-older: ${workflow}'s ${status} runs weren't listed: ${(error as Error).message}`);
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
