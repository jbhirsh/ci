// The weekly audit's autofix PRs (jbhirsh/ci#307). publish.ts opens them with
// BOT_PR_TOKEN, so the author is the owner, and labels them `autofix-<check>`. The
// branch `autofix/…` plus label, in this repository, tells them from a person's.

/** The branch prefix `publish.ts` pushes to. */
export const AUTOFIX_BRANCH = 'autofix/';

/** The prefix of the label `publish.ts` puts on the PR. */
export const AUTOFIX_LABEL = 'autofix-';

/** Whether a head branch is an autofix one, which is all pr-changes can tell by. */
export function isAutofixBranch(headRef: string): boolean {
  return headRef.startsWith(AUTOFIX_BRANCH);
}

/**
 * Whether a PR is the audit's: an autofix branch in this repository carrying the
 * publisher's label.
 */
export function isAutofixPr(pr: {
  headRef: string;
  labels: readonly string[] | undefined;
  /** the head repository's full name, and this repository's */
  headRepo: string;
  repo: string;
}): boolean {
  return (
    isAutofixBranch(pr.headRef) &&
    pr.headRepo === pr.repo &&
    (pr.labels?.some((label) => label.startsWith(AUTOFIX_LABEL)) ?? false)
  );
}
