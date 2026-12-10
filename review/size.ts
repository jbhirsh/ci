// Whether a PR is too big to review: it changes more than MAX_FILES files the
// review has to read (coverage.ts's filesToRead: lockfiles, images, fonts and
// the app's `review.skip` globs aside). The review reads each file's diff
// itself, about a turn or more each, and a PR that large doesn't finish: it
// leaves most files unread, fails the check "never read this file's diff,
// even on a second pass", and the run's spend is wasted. BoardGames #491
// (439 files) left 371 unread on each of four runs.
//
// The limit comes from the past runs of all four repos. Reviews that ran to
// the end covered PRs of up to 200 files (ci#279, 200; BoardGames #498,
// 157). The PRs that failed for unread files changed 168 and up
// (fog-and-frontier #304, BoardGames #307 at 191, #491 at 439): the 168 and
// 191 ones ran on an older reviewer, so only #491 shows where the current
// one gives out, and 200 is the largest PR whose review finished.
// It is one number for every app, with no setting. There's no label to force
// the review of such a PR: `claude-review:full` can't make one that big
// finish either.
//
// A skipped run still passes the required check and says why in its step
// summary (action.yml), as a skipped draft does.
//
// CLI: `node size.ts`, run from the app's checkout, with BASE_REF, and
// CONFIG_REF (where the app's `review.skip` is read, as carry.ts does).
// Step outputs `skip` ("true" or "false") and `files` (how many).

import { setOutput } from '../lib/actions.ts';
import { appRoot } from '../lib/app.ts';
import { changedFiles } from './carry.ts';
import { reviewSettings } from './settings.ts';
import { filesToRead } from './coverage.ts';
import { isMain } from '../lib/entry.ts';

/** The most files a review is run on. */
export const MAX_FILES = 200;

/**
 * Whether the review is skipped for a PR that changes this many files to read.
 *
 * @param files how many files the review would have to read
 */
export function tooBig(files: number): boolean {
  return files > MAX_FILES;
}

/**
 * The CLI, minus process handling.
 *
 * @param env BASE_REF and CONFIG_REF
 * @param root the app's checkout
 */
export function main(
  env: Record<string, string | undefined>,
  root: string,
): { skip: boolean; files: number } {
  const base = env.BASE_REF || 'main';
  const { skip } = reviewSettings({ root, ref: env.CONFIG_REF || undefined });
  const files = filesToRead(changedFiles({ root, base }), skip).length;
  return { skip: tooBig(files), files };
}

/* c8 ignore start: the CLI's lines, run by action.yml */
if (isMain(import.meta.url)) {
  const { skip, files } = main(process.env, appRoot());
  setOutput('skip', String(skip));
  setOutput('files', String(files));
}
/* c8 ignore stop */
