// Which workflow runs are a PR's (ci#64): `pull_request` ones, or by-hand ones
// titled ` · PR #<number>` (visual-shots/start), which only pushers can start.
// lib/run-pr.ts finds the PR by commit.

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
