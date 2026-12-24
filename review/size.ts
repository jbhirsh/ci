// Whether a PR is too big to review: more than MAX_FILES files to read (coverage.ts's filesToRead).
// Such a review fails unread and wastes its spend (BoardGames #491, 439 files). Skipped runs pass
// and say why.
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
  // From past runs: reviews finished up to 200 files (ci#279; BoardGames #498, 157). Only #491
  // shows where the current reviewer gives out. One number, no setting; `claude-review:full` can't
  // finish one that big.
  return files > MAX_FILES;
}

/**
 * The CLI, minus process handling.
 *
 * @param env BASE_REF and CONFIG_REF
 * @param root the app's checkout
 */
export function main(env: Record<string, string | undefined>, root: string): { skip: boolean; files: number } {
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
