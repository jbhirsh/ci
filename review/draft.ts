// Whether the review skips this event. A draft is reviewed only on the `claude-review` label, since
// draft pushes were most of its cost (jbhirsh/ci#228). The action, not the workflow, skips, so the
// required check still reports. A `labeled` event counts only for that label.
//
// CLI: `node draft.ts`, with EVENT_ACTION, DRAFT ("true" for a draft) and
// LABEL (the added label, for a `labeled` event). Step output `skip`:
// "true" or "false".

import { setOutput } from '../lib/actions.ts';
import { isMain } from '../lib/entry.ts';

/** The label that asks for a review of a draft. */
export const REVIEW_LABEL = 'claude-review';

/**
 * Whether the review is skipped for this event.
 *
 * @param action the pull_request event's `action`
 * @param draft whether the PR is a draft
 * @param label the label a `labeled` event added
 */
export function skipsReview(action: string, draft: boolean, label: string): boolean {
  if (action === 'labeled') return label !== REVIEW_LABEL;
  return draft;
}

/**
 * Whether the review is skipped, from the step's environment.
 *
 * @param env EVENT_ACTION, DRAFT ("true" for a draft) and LABEL
 */
export function skipFromEnv(env: Record<string, string | undefined>): boolean {
  return skipsReview(env.EVENT_ACTION ?? '', env.DRAFT === 'true', env.LABEL ?? '');
}

/* c8 ignore start: the CLI's lines, run by action.yml */
if (isMain(import.meta.url)) {
  setOutput('skip', String(skipFromEnv(process.env)));
}
/* c8 ignore stop */
