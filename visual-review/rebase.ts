// Whether two heads of a PR hold the same change, as after a rebase or merge of main.
// review.ts then keeps a Screens approved tick, if the pictures are the same too. Nothing is checked out: it
// asks GitHub's compare API.

import type { Api } from '../lib/comment.ts';

/** A changed file as the compare API lists it. */
export type ComparedFile = {
  filename: string;
  status: string;
  previous_filename?: string;
  /** the blob it ends up as */
  sha: string | null;
  /** absent for a binary or huge file */
  patch?: string;
};

/** The most files the API lists. A list this long may be cut. */
export const MAX_COMPARED = 300;

/**
 * A patch without where its hunks sit, which a rebase moves. Context lines count. Split on `\n`
 * alone: a regexp's `^` also matches after the other line ends JavaScript knows, inside a line.
 */
function body(patch: string): string {
  return patch
    .split('\n')
    .map((line) => (line.startsWith('@@') ? '@@' : line))
    .join('\n');
}

function sameFile(a: ComparedFile, b: ComparedFile | undefined) {
  if (!b || a.status !== b.status || a.previous_filename !== b.previous_filename) return false;
  if (a.patch === undefined || b.patch === undefined) {
    return a.patch === b.patch && a.sha !== null && a.sha === b.sha;
  }
  return body(a.patch) === body(b.patch);
}

/** Whether two lists hold the same change. Empty lists, and ones that may be cut, say nothing. */
export function sameFiles(a: readonly ComparedFile[], b: readonly ComparedFile[]): boolean {
  if (a.length === 0 || a.length !== b.length || a.length >= MAX_COMPARED) return false;
  const others = new Map(b.map((f) => [f.filename, f]));
  return a.every((f) => sameFile(f, others.get(f.filename)));
}

/** Whether `was` and `now` hold the same change to `base`, each from where it left it. */
export function sameChange(api: Api, repo: string, base: string, was: string, now: string): boolean {
  const files = (head: string) =>
    (api('GET', `repos/${repo}/compare/${base}...${head}`) as { files?: ComparedFile[] }).files ?? [];
  return sameFiles(files(was), files(now));
}
