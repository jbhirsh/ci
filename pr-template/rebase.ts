// Refuses a push that only moves an open PR onto a newer main (the owner's rule). It restarts every
// check and changes nothing in the PR. hook.ts asks before the preflight. Whatever it can't tell,
// it lets go.

import { pages } from '../lib/github.ts';
import { CONTEXTS } from '../visual-review/status.ts';
import { findPull } from './describe.ts';
import type { Api } from '../lib/comment.ts';
import type { Sh } from './describe.ts';

export type Deps = { sh: Sh; api: Api };

type CheckRun = { conclusion: string | null };
type Status = { context: string; state: string; description: string | null };
type Rule = { parameters?: { strict_required_status_checks_policy?: boolean } };

/** A diff without what a rebase alone moves: blob names, and where its hunks sit. */
export function placeless(diff: string): string {
  return diff
    .split('\n')
    .filter((line) => !line.startsWith('index '))
    .map((line) => (line.startsWith('@@') ? '@@' : line))
    .join('\n');
}

/** Whether a check on `sha` failed, which main may hold the fix for. The owner's tick is no failure. */
function isRed({ api }: Deps, repo: string, sha: string): boolean {
  const runs = pages(api, `repos/${repo}/commits/${sha}/check-runs?filter=latest`, 'check_runs') as CheckRun[];
  if (runs.some((r) => ['failure', 'timed_out', 'startup_failure'].includes(r.conclusion ?? ''))) return true;
  // the newest of each name
  const statuses = pages(api, `repos/${repo}/commits/${sha}/status`, 'statuses') as Status[];
  const awaitsTick = (s: Status) =>
    (CONTEXTS as readonly string[]).includes(s.context) && /: tick "/.test(s.description ?? '');
  return statuses.some((s) => ['failure', 'error'].includes(s.state) && !awaitsTick(s));
}

/** Whether main's rule merges only a branch that is up to date with it. */
function mustBeUpToDate({ api }: Deps, repo: string): boolean {
  const rules = pages(api, `repos/${repo}/rules/branches/main`) as Rule[];
  return rules.some((r) => r.parameters?.strict_required_status_checks_policy === true);
}

/**
 * Throws when a commit of `head` conflicts with main as it stands. GitHub's rebase merge replays
 * them one by one, which can conflict where the whole diff doesn't.
 */
function replay(git: (...args: string[]) => string, head: string) {
  let tip = 'origin/main';
  for (const commit of git('rev-list', '--reverse', '--no-merges', `origin/main..${head}`)
    .split('\n')
    .filter(Boolean)) {
    const tree = git('merge-tree', '--write-tree', `--merge-base=${commit}^`, tip, commit).trim();
    tip = git('commit-tree', tree, '-p', tip, '-m', 'replay').trim();
  }
}

/**
 * Why pushing HEAD to `branch`'s open PR is a needless rebase, or merge of main, or null. A stacked
 * PR follows the one below it, so it may always move.
 */
export function needlessRebase(deps: Deps, repo: string, branch: string): string | null {
  const git = (...args: string[]) => deps.sh('git', args);
  try {
    const pull = findPull(deps.api, repo, branch);
    if (pull?.base !== 'main') return null;
    git('fetch', '--quiet', 'origin', 'main');
    const from = (head: string) => git('merge-base', 'origin/main', head);
    // brings in none of main
    if (from(pull.head) === from('HEAD')) return null;
    const diff = (head: string) => placeless(git('diff', '-M', '--binary', `origin/main...${head}`));
    if (diff(pull.head) !== diff('HEAD')) return null;
    const commits = (head: string) => git('log', '--no-merges', '--format=%B%x00', `origin/main..${head}`);
    if (commits(pull.head) !== commits('HEAD')) return null;
    // exits 1 on a conflict, which throws
    git('merge-tree', '--write-tree', 'origin/main', pull.head);
    replay(git, pull.head);
    if (isRed(deps, repo, pull.head) || mustBeUpToDate(deps, repo)) return null;
    return [
      `This push only moves #${pull.number} onto a newer main. That restarts every check and changes nothing in the PR: it has no conflict with main, and no check on it failed. So don't push it.`,
      `Go back to the PR's head with \`git reset --keep ${pull.head}\`, and push again when there is a change of its own.`,
      'If the PR needs a fix that is on main, say which in the push:',
      "  git -c rebase.reason='needs the crawl fix from ci#561' push --force-with-lease",
    ].join('\n');
  } catch {
    return null;
  }
}
