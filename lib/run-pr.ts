// The open PR a finished run was for (ci#64, ci#58): this repository's, at the
// run's commit. Never a fork's, as bots hold tokens. A moved head returns
// nothing. `workflow_run.pull_requests` can be empty, so asks
// `commits/{sha}/pulls`.

import type { Api } from './comment.ts';
import { must } from './must.ts';

/** The run, as far as this reads it. */
export type Run = { head_sha: string; event: string };

/** A pull request, as far as this reads it. */
export type Pull = {
  number: number;
  state: string;
  head: { sha: string; repo: { full_name: string } | null };
  base?: { ref: string };
};

/**
 * The open same-repository PR whose head is the run's commit, or why there
 * is none.
 *
 * @param run
 * @param repo owner/name
 * @param api
 */
export function pullOfRun(run: Run, repo: string, api: Api): { pull: Pull } | { why: string } {
  const got = api('GET', `repos/${repo}/commits/${run.head_sha}/pulls?per_page=100`);
  if (!Array.isArray(got)) throw new Error(`expected a list of PRs for ${run.head_sha}`);
  const open = (got as Pull[]).filter((p) => p.state === 'open');
  const own = open.filter((p) => p.head.repo?.full_name === repo);
  const pull = own.find((p) => p.head.sha === run.head_sha);
  if (pull) return { pull };
  if (own.length > 0) {
    return { why: `#${must(own[0]).number}'s head has moved on from ${run.head_sha.slice(0, 7)}` };
  }
  if (open.length > 0) return { why: `#${must(open[0]).number} is a fork's PR` };
  return { why: `no open PR has ${run.head_sha.slice(0, 7)}` };
}
