// Where the verdict is posted and whose statuses count (ci#465). It goes by `PR / Visual changes`,
// and by `Visual changes` too while the branch rule requires that, so neither rule waits forever.
// No app has a setting: each follows its own rule.

import { branchRule } from '../lib/status-source.ts';
import { statusFrom, type Status } from '../lib/github.ts';
import { CONTEXT, CONTEXTS, OLD_CONTEXT, isRunState, marked } from './status.ts';
import type { Api } from '../lib/comment.ts';

export type Posting = {
  /** the app both names must come from, when not Actions */
  app: number | undefined;
  /** whether the rule still requires the old name */
  old: boolean;
};

/**
 * How `branch`'s rule takes the verdict. The new name takes the old one's source until the rule
 * lists it. Throws when the rule can't be read, as a guessed source could trust a forged status.
 */
export function posting(api: Api, repo: string, branch: string): Posting {
  const rule = branchRule(api, repo, branch);
  const old = rule(OLD_CONTEXT);
  const source = rule(CONTEXT) ?? old;
  return { app: typeof source === 'number' ? source : undefined, old: old !== undefined };
}

/** The names to post under. */
export function names({ old }: Pick<Posting, 'old'>) {
  return old ? [CONTEXT, OLD_CONTEXT] : [CONTEXT];
}

/**
 * The verdict on a commit, its mark on its description, or null. A screenshot run's states share the
 * row and are passed over.
 */
export function verdictOn(api: Api, repo: string, sha: string, from: (status: Status) => boolean) {
  const found = statusFrom(api, repo, sha, CONTEXTS, (s) => from(s) && !isRunState(s.description));
  return found && { state: found.state, description: marked(found) };
}

/**
 * Whether the row's newest status is a screenshot run's state that forbids a verdict from the run at
 * `url`. That is a failed run, or another run of the commit under way, whose end reviews again.
 */
export function runHolds(api: Api, repo: string, sha: string, from: (status: Status) => boolean, url: string) {
  const newest = statusFrom(api, repo, sha, CONTEXT, from);
  return newest !== null && isRunState(newest.description) && (newest.state === 'failure' || newest.target_url !== url);
}
