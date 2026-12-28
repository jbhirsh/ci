// Tells a PR's thread that its PR went red. A session watching its PR hears of failed Actions jobs
// and of comments. It hears nothing of a conflict with main, or of a failed commit status such as
// `PR / Visual changes`. So each red PR holds one comment, replaced when something new is wrong.
//
//   node alert.ts   (env: GH_TOKEN, APP_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_NAME)

import { ghApi } from '../lib/comment.ts';
import { isAutofixBranch } from '../lib/autofix-pr.ts';
import { isMain } from '../lib/entry.ts';
import { ACTIONS_BOT, pages } from '../lib/github.ts';
import { statusPasses, workflowOf } from '../review/when-green.ts';
import type { Api } from '../lib/comment.ts';
import type { Run } from '../review/when-green.ts';

/** How long a failure stands before it is told. A thread already on it has pushed or re-run by then. */
const GRACE_MS = 30 * 60_000;

/** One thing wrong with a PR: `key` tells it from the others, `line` says it. */
export type Fault = {
  key: string;
  line: string;
  /** whether it failed under GRACE_MS ago */
  fresh?: boolean;
};

type Pull = {
  number: number;
  user: { type: string } | null;
  head: { sha: string; ref: string; repo: { full_name: string } | null };
  base: { ref: string };
  mergeable?: boolean | null;
};
type Check = {
  id: number;
  name: string;
  conclusion: string | null;
  /** null while it runs, when it has no conclusion either */
  completed_at: string | null;
  html_url: string;
  details_url?: string | null;
  app?: { slug?: string };
};
type Status = {
  context: string;
  state: string;
  description: string | null;
  target_url: string | null;
  updated_at: string;
};
type Comment = { id: number; body?: string | null; user?: { login?: string } | null };

const MARKER = '<!-- red-pr:';

/** Text from a workflow or status, safe inside a line of Markdown. */
function plain(text: string): string {
  return text.replaceAll(/[`[\]<>\s]+/g, ' ').trim();
}

/** A failed check or status as a line, linked when it has an address. */
function failed(name: string, url: string | null, why = ''): string {
  const label = `\`${plain(name)}\``;
  return `${url ? `[${label}](${url})` : label} failed${why ? `: ${plain(why)}` : ''}`;
}

/** What has failed at a commit. A cancelled job isn't a failure: someone stopped it. */
export function failures(
  checks: readonly Check[],
  statuses: readonly Status[],
  runs: readonly Run[],
  now: number,
): Fault[] {
  const fresh = (at: string) => now - Date.parse(at) < GRACE_MS;
  // The last of a workflow's name to go in stays.
  const newest = new Map(
    checks.toSorted((a, b) => a.id - b.id).map((c) => [`check ${workflowOf(c, runs)} ${c.name}`, c]),
  );
  return [
    ...[...newest]
      .filter(([, c]) => ['failure', 'timed_out'].includes(c.conclusion ?? ''))
      .map(([key, c]) => ({ key, line: failed(c.name, c.html_url), fresh: fresh(String(c.completed_at)) })),
    ...statuses
      // One that only asks for a tick waits on the owner, not on the thread.
      .filter((s) => ['failure', 'error'].includes(s.state) && !statusPasses(s))
      .map((s) => ({
        key: `status ${s.context}`,
        line: failed(s.context, s.target_url, s.description ?? ''),
        fresh: fresh(s.updated_at),
      })),
  ];
}

/** The comment for a commit's faults. Its first line holds what `told` reads back. */
export function comment(sha: string, faults: readonly Fault[]): string {
  return [
    `${MARKER}${[sha, ...faults.map((f) => encodeURIComponent(f.key))].join(' ')} -->`,
    `**This PR is red** at \`${sha.slice(0, 7)}\`:`,
    '',
    ...faults.map((f) => `- ${f.line}`),
    '',
    '<sub>A new failure gets a new comment. This one goes when nothing is wrong.</sub>',
  ].join('\n');
}

/** The faults a comment told of a commit: their keys, none when it is of another commit. */
export function told(body: string, sha: string): string[] {
  const [at, ...keys] = body.slice(MARKER.length, body.indexOf(' -->')).split(' ');
  return at === sha ? keys.map(decodeURIComponent) : [];
}

/** Comments on one PR, or clears the last comment. Says what it did, or null when nothing changed. */
function settle(api: Api, repo: string, pull: Pull, now: number): string | null {
  const { number, head, base, mergeable } = pull;
  const at = `repos/${repo}/commits/${head.sha}`;
  const mine = (pages(api, `repos/${repo}/issues/${number}/comments`) as Comment[])
    .filter((c) => c.user?.login === ACTIONS_BOT && c.body?.startsWith(MARKER))
    .map((c) => ({ id: c.id, keys: told(String(c.body), head.sha) }));
  const failed = failures(
    pages(api, `${at}/check-runs`, 'check_runs') as Check[],
    pages(api, `${at}/status`, 'statuses') as Status[],
    pages(api, `repos/${repo}/actions/runs?head_sha=${head.sha}`, 'workflow_runs') as Run[],
    now,
  );
  const faults: Fault[] = [
    ...(mergeable === false ? [{ key: 'conflict', line: `It conflicts with \`${plain(base.ref)}\`` }] : []),
    // One already told stays while it fails, however fresh its last failure.
    ...failed.filter((f) => !f.fresh || mine.some((c) => c.keys.includes(f.key))),
  ];
  const body = comment(head.sha, faults);
  const kept = faults.length > 0 ? mine.find((c) => faults.every((f) => c.keys.includes(f.key))) : undefined;
  const fewer = kept && kept.keys.length > faults.length;
  // An edit wakes nobody, so something new gets a new comment.
  if (fewer) api('PATCH', `repos/${repo}/issues/comments/${kept.id}`, { body });
  else if (faults.length > 0 && !kept) api('POST', `repos/${repo}/issues/${number}/comments`, { body });
  const gone = mine.filter((c) => c !== kept);
  for (const c of gone) api('DELETE', `repos/${repo}/issues/comments/${c.id}`);
  if (fewer) return `#${number}: some of it is fixed, comment edited`;
  if (faults.length > 0) return kept ? null : `#${number}: told of ${faults.map((f) => f.key).join(', ')}`;
  return gone.length > 0 ? `#${number}: nothing is wrong now, comment deleted` : null;
}

/**
 * Looks at every open PR, one failure not stopping the rest. On `push` it reads no more
 * of a PR without a conflict, to save requests.
 *
 * @returns the step's exit code: 1 when some PR couldn't be looked at
 */
export function alert(
  repo: string,
  api: Api,
  now: number,
  event: string | undefined,
  say: (line: string) => void,
): 0 | 1 {
  let code: 0 | 1 = 0;
  const attempt = <T>(what: string, look: () => T): T | null => {
    try {
      return look();
    } catch (error) {
      code = 1;
      say(`::warning::red-prs: ${what} couldn't be read: ${(error as Error).message}`);
      return null;
    }
  };
  const listed = attempt('the open PRs', () => pages(api, `repos/${repo}/pulls?state=open`) as Pull[]) ?? [];
  // Bots' PRs have no thread. The sync's, the README's and the audit's open under a person's
  // name, on branches of their own. A fork's isn't ours to push to.
  const open = listed.filter(
    (p) =>
      p.user?.type !== 'Bot' &&
      !p.head.ref.startsWith('bot/') &&
      !isAutofixBranch(p.head.ref) &&
      p.head.repo?.full_name === repo,
  );
  const read = (p: Pull) => attempt(`#${p.number}`, () => api('GET', `repos/${repo}/pulls/${p.number}`) as Pull);
  // The first read of a PR has GitHub work out whether it conflicts, and a later one has the
  // answer. A PR with none yet waits for the next run, as its comment may tell of a conflict.
  for (const early of open.map(read)) {
    if (!early) continue;
    const pull = typeof early.mergeable === 'boolean' ? early : read(early);
    if (typeof pull?.mergeable !== 'boolean' || (event === 'push' && pull.mergeable)) continue;
    const did = attempt(`#${pull.number}`, () => settle(api, repo, pull, now));
    if (did) say(did);
  }
  return code;
}

/**
 * Reads as the CI app where it may, as job tokens share 1,000 requests an hour per repository. The
 * app can't read checks, and the job still writes.
 */
export function asApp(api: Api, token: string | undefined): Api {
  return (method, route, body) =>
    api(method, route, body, token && method === 'GET' && !route.includes('/check-runs?') ? { token } : undefined);
}

if (isMain(import.meta.url)) {
  const { APP_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_NAME } = process.env;
  const api = asApp(ghApi, APP_TOKEN);
  process.exitCode = alert(String(GITHUB_REPOSITORY), api, Date.now(), GITHUB_EVENT_NAME, (line) => console.log(line));
}
