// Whether this event is one the review skips: a PR still being worked on is
// reviewed only when someone asks (the `claude-review` label), then on every
// push once it is ready. Claude Review costs about $0.15 a run, and the
// pushes to drafts were most of what it ran on (jbhirsh/ci#228).
//
// A skipped run still starts and still reports the required check as passed,
// so the action is skipped here rather than the workflow: a workflow that
// never starts leaves the check pending on the new head.
//
//   - `labeled`: reviewed only when the label is `claude-review`, whatever
//     the PR's state. The label stays on the PR, so it is the event that adds
//     it, never a later push, that starts the review.
//   - any other event (opened, reopened, ready_for_review, synchronize):
//     reviewed unless the PR is a draft.
//
// Both inputs come from the event payload, so a re-run of an old run sees
// the draft state and label it had.
//
// CLI: `node draft.ts`, with EVENT_ACTION, DRAFT ("true" for a draft) and
// LABEL (the added label, for a `labeled` event). Step output `skip`:
// "true" or "false".

import { pathToFileURL } from 'node:url';
import { setOutput } from '../lib/actions.ts';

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
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  setOutput('skip', String(skipFromEnv(process.env)));
}
/* c8 ignore stop */
