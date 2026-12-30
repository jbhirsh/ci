// Starts visual review from the PR description's job, only when it has something to do. Its
// finish queued a runner for nothing on most pushes.
//
// Something to do: the head's screenshots are in, so the edit may be a tick or a new base. Or
// the description's table is an older commit's, so the waiting note is due. Otherwise the
// screenshots' finish starts the review.
//
//   node start.ts   (env: GH_TOKEN with actions: write, GITHUB_REPOSITORY, PR_NUMBER, DEFAULT_BRANCH)

import { ghApi, statusOf } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { latestRun } from './find.ts';
import { parseRecord } from './record.ts';
import { settings } from './settings.ts';
import type { Api } from '../lib/comment.ts';

/** The apps' caller of visual review (sync/manifest.json). */
export const CALLER = 'visual-review.yml';

type Pull = {
  state: string;
  body: string | null;
  head: { sha: string; repo: { full_name: string } | null };
};

/** The app's screenshot workflow on its default branch, or null when it has no visual review. */
function screenshots(api: Api, repo: string, main: string): string | null {
  let file: { content: string };
  try {
    file = api('GET', `repos/${repo}/contents/.github/ci.json?ref=${encodeURIComponent(main)}`) as { content: string };
  } catch (error) {
    if (statusOf(error) === 404) return null;
    throw error;
  }
  const config = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8')) as Record<string, unknown>;
  return settings((config['visual-review'] ?? {}) as Record<string, unknown>)?.workflow ?? null;
}

/** Starts the review, retrying GitHub's own failure once. Why the app takes no start, if it doesn't. */
function dispatched(dispatch: () => void): string | undefined {
  try {
    try {
      dispatch();
    } catch (error) {
      // GitHub's own failure gets one more try. A lost start would leave a tick unread.
      if ((statusOf(error) ?? 500) < 500) throw error;
      dispatch();
    }
    return undefined;
  } catch (error) {
    // Until the app's sync, its caller takes no dispatch and still starts on this run's finish.
    if (statusOf(error) === 422 && /workflow_dispatch/.test(String((error as { stderr?: unknown }).stderr ?? error))) {
      return "The app's visual review isn't started by hand yet.";
    }
    if (statusOf(error) === 404) return 'This repository has no visual review caller.';
    // A caller without `actions: write` is one not synced yet, as above.
    if (statusOf(error) === 403) return "This job's token can't start visual review yet.";
    throw error;
  }
}

/** Starts it, or says why not. */
export function start(env: Record<string, string | undefined>, api: Api = ghApi): string {
  const { GITHUB_REPOSITORY: repo = '', PR_NUMBER: number = '', DEFAULT_BRANCH: main = 'main' } = env;
  if (!repo || !/^[1-9]\d*$/.test(number)) throw new Error('start needs GITHUB_REPOSITORY and PR_NUMBER');
  const workflow = screenshots(api, repo, main);
  if (!workflow) return 'This repository has no visual review.';
  // Read now, not from the event: this job may have waited for a runner.
  const pull = api('GET', `repos/${repo}/pulls/${number}`) as Pull;
  if (pull.state !== 'open' || pull.head.repo?.full_name !== repo) return 'Not an open PR of this repository.';
  const { sha } = pull.head;
  const record = parseRecord(pull.body ?? '');
  const stale = record !== null && record.sha !== sha;
  if (!stale && latestRun(api, repo, workflow, sha) === null) {
    return `Nothing to review yet: the screenshots of ${sha.slice(0, 7)} start it when they finish.`;
  }
  const refused = dispatched(() =>
    api('POST', `repos/${repo}/actions/workflows/${CALLER}/dispatches`, { ref: main, inputs: { pr: number, sha } }),
  );
  if (refused) return refused;
  return `Started visual review of #${number} at ${sha.slice(0, 7)}.`;
}

if (isMain(import.meta.url)) console.log(start(process.env));
