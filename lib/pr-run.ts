// Which workflow runs are a pull request's (ci#64's visual review, autofix).
//
// A run is a PR's when GitHub started it for one (`pull_request`), or when the
// PR's own job started it by hand (`workflow_dispatch`) to keep its parts out
// of the PR's checks list (visual-shots/start). The second kind says whose it
// is in its title: the workflow's `run-name` ends ` · PR #<number>`. Only
// someone who can push here can start such a run; whoever reads one finds its
// PR by the run's commit, as for any other run (lib/run-pr.ts).

/** A run, as far as this reads it. */
export type TitledRun = { event?: string; display_title?: string | null };

/** The PR a run started by hand names in its title, or null. */
export function dispatchedPr(run: TitledRun): number | null {
  if (run.event !== 'workflow_dispatch') return null;
  const found = / · PR #([1-9]\d*)$/.exec(run.display_title ?? '');
  return found ? Number(found[1]) : null;
}

/** Whether a run is a pull request's. */
export function isPrRun(run: TitledRun): boolean {
  return run.event === 'pull_request' || dispatchedPr(run) !== null;
}
