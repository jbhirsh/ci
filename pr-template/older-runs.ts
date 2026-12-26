// Deletes a workflow's finished runs for the same head, older than this one. The Checks tab lists
// every run, so this leaves one row for the workflow. A deleted run takes its checks and log with
// it. A failure warns and never fails the check.
// Reads env GH_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID, HEAD_SHA and HEAD_REF.

import { ghApi } from '../lib/comment.ts';
import { pages } from '../lib/github.ts';
import { isMain } from '../lib/entry.ts';
import type { Api } from '../lib/comment.ts';

export type Run = { id: number; status: string; head_branch: string };

/** The runs to delete: finished, older than this one, and of this PR's own branch. */
export function older(runs: readonly Run[], current: number, branch: string): number[] {
  return runs
    .filter((run) => run.id < current && run.status === 'completed' && run.head_branch === branch)
    .map((run) => run.id);
}

/**
 * Deletes them. A run that can't be deleted warns, and the rest still go.
 *
 * @returns the ids deleted
 */
export function deleteOlder(
  api: Api,
  env: Record<string, string | undefined>,
  log: (line: string) => void = console.log,
): number[] {
  const repo = env.GITHUB_REPOSITORY;
  const current = Number(env.GITHUB_RUN_ID);
  const sha = env.HEAD_SHA;
  const branch = env.HEAD_REF;
  if (!repo || !current || !sha || !branch) {
    throw new Error('older-runs needs GITHUB_REPOSITORY, GITHUB_RUN_ID, HEAD_SHA and HEAD_REF');
  }
  const deleted: number[] = [];
  try {
    const { workflow_id } = api('GET', `repos/${repo}/actions/runs/${current}`) as { workflow_id: number };
    const route = `repos/${repo}/actions/workflows/${workflow_id}/runs?head_sha=${sha}&event=pull_request`;
    for (const id of older(pages(api, route, 'workflow_runs') as Run[], current, branch)) {
      try {
        api('DELETE', `repos/${repo}/actions/runs/${id}`);
        deleted.push(id);
      } catch (error) {
        log(`::warning::older-runs: run ${id} stays: ${String(error)}`);
      }
    }
  } catch (error) {
    log(`::warning::older-runs: the older runs stay: ${String(error)}`);
  }
  log(`older-runs: deleted ${deleted.length} older run(s)`);
  return deleted;
}

if (isMain(import.meta.url)) {
  deleteOlder(ghApi, process.env);
}
