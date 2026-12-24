// The other finished runs of the commit a Job reports run was started for.
// job-reports.yml's publish job takes turns per commit. GitHub keeps one
// waiting job per turn and cancels an older one. So while runners are busy,
// one job stands for several runs. publish.ts and comment.ts therefore report
// every finished run of the commit, not only the one that started them.

/** The workflows that upload job reports: sync/callers/job-reports.yml's list. */
export const REPORTING = [
  'CI',
  'E2E',
  'Deployment Smoke Test',
  'Visual regression',
  'Visual shots',
  'Cold-start bench',
];

/** A run as the runs list answers it, as far as the reports read it. */
export type SiblingRun = {
  id: number;
  run_number: number;
  name: string;
  event: string;
  conclusion: string | null;
  head_branch: string | null;
  head_sha: string;
  created_at: string;
  html_url: string;
  actor?: { login?: string } | null;
  head_repository?: { full_name?: string } | null;
  pull_requests?: { number: number; url?: string }[];
};

/**
 * Whether `gh run download` failed only because the run uploaded nothing to
 * take: it words no artifact at all and none matching differently.
 */
export function noReports(message: string): boolean {
  return /no valid artifacts found|no artifacts? match/i.test(message);
}

/** The API path listing a commit's finished runs. */
export function runsPath(repo: string, sha: string): string {
  return `repos/${repo}/actions/runs?head_sha=${sha}&status=completed&per_page=100`;
}

/** A run's workflow, without what its run-name adds ("Visual shots · PR #7"). */
export function workflowOf(name: string): string {
  return name.split(' · ')[0] ?? name;
}

/**
 * The listed runs to report beside `own`, oldest first. job-reports.yml's
 * refusals hold here too, as a run's code wrote its pages. A fork's run,
 * Dependabot's, and one dispatched on a Dependabot branch are never taken.
 */
export function siblingsOf(answer: unknown, repo: string, own: number): SiblingRun[] {
  const runs = (answer as { workflow_runs?: SiblingRun[] } | null)?.workflow_runs ?? [];
  return runs
    .filter(
      (run) =>
        run.id !== own &&
        REPORTING.includes(workflowOf(run.name)) &&
        run.conclusion !== 'skipped' &&
        run.head_repository?.full_name === repo &&
        run.actor?.login !== 'dependabot[bot]' &&
        !(run.event === 'workflow_dispatch' && (run.head_branch ?? '').startsWith('dependabot/')),
    )
    .sort((a, b) => a.id - b.id);
}
