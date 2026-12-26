// Whether a review already ran on a commit, so one version of a PR is reviewed once (ci#464).
// The review puts a notice on its own check run when it starts reading (action.yml). Its check run's
// conclusion then says how it went. A check run, not a cache entry: PR code can write a cache.

import type { Api } from '../lib/comment.ts';
import { pages } from '../lib/github.ts';

/** The check run `review`'s job reports, which every app's branch rule requires. */
export const REVIEW_CHECK = 'Claude Review';
/** The notice's title. action.yml writes it, with ranMessage as its text. */
export const RAN_TITLE = 'Claude Review ran';

/** The notice's text. A PR moved to another base is another diff, so the base is in it. */
export function ranMessage(pr: number | string, base: string): string {
  return `PR #${pr} against ${base}`;
}

/** `failed` covers a review that stopped, was cancelled or hasn't finished. */
export type Reviewed = 'passed' | 'failed' | 'none';

type CheckRun = {
  id: number;
  conclusion: string | null;
  app?: { slug?: string };
  output?: { annotations_count?: number };
};

/**
 * How the newest review of this commit went, for this PR and base.
 */
export function reviewed(
  api: Api,
  { repo, sha, pr, base }: { repo: string; sha: string; pr: number | string; base: string },
): Reviewed {
  const name = encodeURIComponent(REVIEW_CHECK);
  const runs = pages(api, `repos/${repo}/commits/${sha}/check-runs?check_name=${name}&filter=all`, 'check_runs');
  const ours = (runs as CheckRun[])
    .filter((r) => r.app?.slug === 'github-actions' && (r.output?.annotations_count ?? 0) > 0)
    .sort((a, b) => b.id - a.id);
  for (const run of ours) {
    const notes = api('GET', `repos/${repo}/check-runs/${run.id}/annotations?per_page=100`) as {
      title?: string | null;
      message?: string;
    }[];
    if (notes.some((n) => n.title === RAN_TITLE && n.message === ranMessage(pr, base))) {
      return run.conclusion === 'success' ? 'passed' : 'failed';
    }
  }
  return 'none';
}
