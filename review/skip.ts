// Whether a PR is skipped as a bot's work (`review.skipBots`): opened by a listed bot and every
// commit theirs. An autofix push (with BOT_PR_TOKEN) gets it reviewed. Commit logins come from
// spoofable emails, so the PR author is checked too.
//
// CLI: `node skip.ts`, with REPO, PR, GH_TOKEN and BOTS (one per line). Step
// output `skip`. With no bots it asks GitHub nothing and says "false".

import { setOutput } from '../lib/actions.ts';
import { github } from './github.ts';
import type { Fetch } from './github.ts';
import { isMain } from '../lib/entry.ts';

/**
 * Whether every commit is by one of the bots (no commits: false).
 *
 * @param commits GitHub's list of a PR's commits
 * @param bots
 */
export function allByBots(commits: unknown[], bots: string[]): boolean {
  // With no commits, or no bots (nothing in the set to match), no commit is a bot's.
  if (commits.length === 0) return false;
  const wanted = new Set(bots.map((b) => b.toLowerCase()));
  return commits.every((c) => {
    const commit = (c && typeof c === 'object' ? c : {}) as {
      author?: { login?: unknown } | null;
      committer?: { login?: unknown } | null;
    };
    const login = commit.author?.login ?? commit.committer?.login;
    return typeof login === 'string' && wanted.has(login.toLowerCase());
  });
}

/**
 * The CLI, minus process handling.
 */
export async function main(env: Record<string, string | undefined>, fetchImpl?: Fetch): Promise<boolean> {
  const bots = (env.BOTS ?? '')
    .split('\n')
    .map((b) => b.trim())
    .filter(Boolean);
  if (bots.length === 0) return false;
  const { REPO, PR, GH_TOKEN } = env;
  if (!REPO || !PR) throw new Error('REPO and PR must be set');
  const api = github(GH_TOKEN ?? '', fetchImpl);
  const pull = (await api.get(`/repos/${REPO}/pulls/${PR}`)) as { user?: { login?: unknown } };
  const author = pull.user?.login;
  const wanted = bots.map((b) => b.toLowerCase());
  if (typeof author !== 'string' || !wanted.includes(author.toLowerCase())) return false;
  return allByBots(await api.list(`/repos/${REPO}/pulls/${PR}/commits`), bots);
}

/* c8 ignore start: the CLI's lines, run by action.yml */
if (isMain(import.meta.url)) {
  setOutput('skip', String(await main(process.env)));
}
/* c8 ignore stop */
