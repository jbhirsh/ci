// Whether the review skips this event, so each version of a PR is reviewed once (ci#228, ci#464).
// The action, not the workflow, skips, so the required check still reports.
//
// CLI: `node draft.ts`. It reads the event from EVENT_ACTION, DRAFT, LABEL and ATTEMPT.
// It reads the PR from REPO, PR, HEAD_SHA, BASE_REF and GH_TOKEN. Step outputs: `skip`, `why`.

import { setOutput } from '../lib/actions.ts';
import { ghApi } from '../lib/comment.ts';
import type { Api } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { reviewed } from './history.ts';
import type { Reviewed } from './history.ts';

/** The label that asks for a review of a draft. */
export const REVIEW_LABEL = 'claude-review';

export type Skip = 'draft' | 'label' | 'reviewed';

export type Event = {
  /** the pull_request event's `action` */
  action: string;
  /** whether the event says the PR is a draft. A re-run repeats its first event */
  draft: boolean;
  /** the label a `labeled` event added */
  label: string;
  /** the run's attempt, 1 for the first */
  attempt: number;
};

/**
 * Why the review is skipped, or null to review. when-green.ts re-runs a draft's first run. The
 * label always reviews.
 *
 * @param event
 * @param history how this commit's last review went, asked only when it matters
 */
export function skipReason({ action, draft, label, attempt }: Event, history: () => Reviewed): Skip | null {
  // A draft's re-run reviews whatever event its first run was.
  if (action === 'labeled' && !(draft && attempt > 1)) return label === REVIEW_LABEL ? null : 'label';
  if (draft) {
    if (attempt <= 1) return 'draft';
    return history() === 'passed' ? 'reviewed' : null;
  }
  // A re-run someone presses on a ready PR reviews again.
  const again = attempt <= 1 && (action === 'ready_for_review' || action === 'reopened');
  return again && history() === 'passed' ? 'reviewed' : null;
}

/**
 * The reason from the step's environment. A history that can't be read counts as none: it reviews.
 */
export function skipFromEnv(env: Record<string, string | undefined>, api: Api = ghApi): Skip | null {
  const event = {
    action: env.EVENT_ACTION ?? '',
    draft: env.DRAFT === 'true',
    label: env.LABEL ?? '',
    attempt: Number(env.ATTEMPT ?? '1'),
  };
  return skipReason(event, () => {
    try {
      const at = { repo: env.REPO ?? '', sha: env.HEAD_SHA ?? '', pr: env.PR ?? '', base: env.BASE_REF ?? '' };
      return reviewed(api, at);
    } catch (error) {
      console.log(`::warning::Couldn't read earlier reviews, so reviewing: ${String(error)}`);
      return 'none';
    }
  });
}

/** What the job summary says for each skip. */
export const NOTES: Record<Skip, string> = {
  draft:
    'Not reviewed yet: this PR is a draft. It is reviewed once its other checks pass, or when marked ready, or with the claude-review label.',
  label: "Not reviewed: the label added isn't claude-review.",
  reviewed: 'Not reviewed again: this commit already passed a review.',
};

/* c8 ignore start: the CLI's lines, run by action.yml */
if (isMain(import.meta.url)) {
  const why = skipFromEnv(process.env);
  setOutput('skip', String(why !== null));
  setOutput('why', why === null ? '' : NOTES[why]);
}
/* c8 ignore stop */
