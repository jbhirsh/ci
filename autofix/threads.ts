// Which unresolved threads the review fixer may act on, since anyone can
// comment and a fix can auto-merge. The first comment must be claude[bot]'s,
// the owner's, or github-actions[bot]'s with REVIEW_MARKER, which only our
// review writes.
//
//     node threads.ts <owner>    reviewThreads GraphQL page on stdin

import { readAll } from '../lib/actions.ts';
import { isMain } from '../lib/entry.ts';

/** The hidden line on each of Claude Review's inline comments (review/tools.ts). */
export const REVIEW_MARKER = '<!-- claude-review -->';

/**
 * @param node one review thread
 * @param owner
 */
export function counts(node: unknown, owner: string): boolean {
  const thread = (node && typeof node === 'object' ? node : {}) as {
    isResolved?: unknown;
    comments?: { nodes?: unknown[] };
  };
  if (thread.isResolved !== false) return false;
  const first = (thread.comments?.nodes?.[0] ?? {}) as {
    body?: unknown;
    author?: { __typename?: unknown; login?: unknown } | null;
  };
  const author = first.author ?? {};
  const bot = author.__typename === 'Bot';
  if (bot && author.login === 'claude') return true;
  if (bot && author.login === 'github-actions') {
    return typeof first.body === 'string' && first.body.includes(REVIEW_MARKER);
  }
  return !bot && author.login === owner;
}

/**
 * How many threads of one GraphQL page count.
 */
export function countThreads(page: unknown, owner: string): number {
  const nodes = (
    (page && typeof page === 'object' ? page : {}) as {
      data?: { repository?: { pullRequest?: { reviewThreads?: { nodes?: unknown } } } };
    }
  ).data?.repository?.pullRequest?.reviewThreads?.nodes;
  return Array.isArray(nodes) ? nodes.filter((n) => counts(n, owner)).length : 0;
}

/* c8 ignore start: the CLI's lines, run by action.yml */
if (isMain(import.meta.url)) {
  console.log(countThreads(JSON.parse(await readAll()), process.argv[2] ?? ''));
}
/* c8 ignore stop */
