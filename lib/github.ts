// Shared REST reads (visual-review, describe): all pages, a workflow's newest
// runs, a commit status from the right account.

import type { Api } from './comment.ts';

/** How many pages of a list are read, 100 a page. */
export const PAGES = 30;

/**
 * The repository and PR number a pr-changes step was given, or an error naming
 * what is missing.
 *
 * @param env GITHUB_REPOSITORY and NUMBER
 */
export function prTarget(env: Record<string, string | undefined>): {
  repo: string;
  number: number;
} {
  const repo = env.GITHUB_REPOSITORY ?? '';
  const number = Number(env.NUMBER);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !Number.isInteger(number) || number < 1) {
    throw new Error('pr-changes needs GITHUB_REPOSITORY and NUMBER');
  }
  return { repo, number };
}
/** The account the Actions token posts as. */
export const ACTIONS_BOT = 'github-actions[bot]';

/**
 * Every page of a list.
 *
 * @param api
 * @param route its query optional
 * @param key the list's key (`workflow_runs`), else the page is it
 * @param onLimit called when PAGES cuts the list short
 */
export function pages(api: Api, route: string, key?: string, onLimit?: () => void): unknown[] {
  const out: unknown[] = [];
  for (let page = 1; page <= PAGES; page++) {
    const got = api('GET', `${route}${route.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    const list = key ? (got as Record<string, unknown> | null)?.[key] : got;
    if (!Array.isArray(list)) throw new Error(`expected a list from ${route}`);
    out.push(...list);
    if (list.length < 100) return out;
  }
  onLimit?.();
  return out;
}

/**
 * The newest of some runs (the highest id), or undefined.
 */
export function newest<T extends { id: number }>(runs: readonly T[]): T | undefined {
  return runs.reduce((best: T | undefined, r) => (best && best.id > r.id ? best : r), undefined);
}

/** A commit status, as far as statusFrom reads it. */
export type Status = {
  id: number;
  context: string;
  state: string;
  description: string | null;
  target_url?: string | null;
  avatar_url?: string | null;
  creator?: { login?: string; avatar_url?: string } | null;
};

/**
 * A commit status `from` the trusted source only: anyone with statuses write, a PR's workflow too,
 * can post any name. status-source.ts's fromSource gives the branch rule's source.
 * Given several names, the first with a status wins.
 *
 * @returns the newest
 */
export function statusFrom(
  api: Api,
  repo: string,
  sha: string,
  context: string | readonly string[],
  from: (status: Status) => boolean = (s) => s.creator?.login === ACTIONS_BOT,
): { state: string; description: string; target_url?: string } | null {
  const list = pages(api, `repos/${repo}/commits/${sha}/statuses`) as Status[];
  for (const name of typeof context === 'string' ? [context] : context) {
    const found = newest(list.filter((s) => s.context === name && from(s)));
    if (found) {
      const { state, description, target_url } = found;
      return { state, description: description ?? '', ...(target_url ? { target_url } : {}) };
    }
  }
  return null;
}
