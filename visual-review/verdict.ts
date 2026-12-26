// Where the verdict is posted and whose statuses count (ci#465). It goes by `PR / Visual changes`,
// and by `Visual changes` too while the branch rule requires that, so neither rule waits forever.
// No app has a setting: each follows its own rule.

import { branchRule } from '../lib/status-source.ts';
import { CONTEXT, OLD_CONTEXT } from './status.ts';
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
