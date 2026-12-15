// Which pull requests are the weekly audit's autofix PRs (jbhirsh/ci#307).
//
// autofix/scheduled/publish.ts pushes `autofix/<check>-<run>` and opens the PR with the
// app's BOT_PR_TOKEN, so GitHub shows the owner as its author while the commit is the
// Actions bot's, and labels it `autofix-<check>`. Both marks together tell it from a
// person's PR: anyone can name a branch `autofix/…`, but the label is put on by the
// publisher, and the head must be in this repository (never a fork's).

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
