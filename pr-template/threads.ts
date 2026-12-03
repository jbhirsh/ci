// A PR's review threads: the ones nobody has resolved yet. The branch rule
// ("require conversation resolution") holds a merge while any is open, and
// an agent that never looks leaves the PR stuck however green its checks.
// The shared rules ("Answer and resolve every review thread", claude-rules/CLAUDE.md) say what an
// agent does with each; this module is what they point at.
//
// CLI (run from the ci clone; `repo` is `owner/name`, ids are a thread's
// comment ids as `list` prints them):
//   node threads.ts list <repo> <pr>                 every open thread, with its first comment
//   node threads.ts reply <repo> <pr> <id> <text>    answer a thread: what you changed, or why not
//   node threads.ts resolve <repo> <pr> <id>...      resolve those threads
// It uses the session's `gh api` routes (`pulls/N/ccr/review_threads`,
// `.../ccr/comments/{id}/resolve`), which work where GraphQL is refused.
//
// The ready-for-review gate in hook.ts calls `openThreads` and `blockMessage`.

import { pathToFileURL } from 'node:url';
import { ghApi } from '../lib/comment.ts';
import type { Api } from '../lib/comment.ts';

export type Thread = {
  path: string | null;
  line: number | null;
  outdated: boolean;
  /** the ids of the thread's comments, the first being the one that opened it */
  commentIds: number[];
};

/**
 * The threads of a PR that are still open (outdated ones included: GitHub
 * still holds the merge for them).
 *
 * @param api
 * @param repo `owner/name`
 * @param pr
 */
export function openThreads(api: Api, repo: string, pr: number): Thread[] {
  const all = api('GET', `repos/${repo}/pulls/${pr}/ccr/review_threads`) as
    | {
        resolved: boolean;
        outdated: boolean;
        path: string | null;
        line: number | null;
        comment_ids: number[];
      }[]
    | null;
  return (all ?? [])
    .filter((t) => !t.resolved)
    .map((t) => ({
      path: t.path,
      line: t.line,
      outdated: t.outdated,
      commentIds: t.comment_ids,
    }));
}

/**
 * Why a PR can't be marked ready while threads are open.
 *
 * @param repo
 * @param pr
 * @param threads the open ones
 * @param clone the ci clone's path, for the commands
 */
export function blockMessage(repo: string, pr: number, threads: Thread[], clone: string): string {
  const where = (t: Thread) =>
    `${t.path ?? 'the PR'}${t.line === null ? '' : `:${t.line}`}${t.outdated ? ' (outdated)' : ''}` +
    ` — https://github.com/${repo}/pull/${pr}#discussion_r${t.commentIds[0]}`;
  return [
    `Review threads: ${repo}#${pr} has ${threads.length} unresolved review thread(s), and each one blocks the merge, so it isn't ready:`,
    ...threads.map((t) => `  - ${where(t)}`),
    `For each: fix it in your next batched push, or reply with why not, then resolve it:`,
    `  node ${clone}/pr-template/threads.ts list ${repo} ${pr}`,
    `  node ${clone}/pr-template/threads.ts reply ${repo} ${pr} <id> "<what you changed, or why not>"`,
    `  node ${clone}/pr-template/threads.ts resolve ${repo} ${pr} <id>...`,
    `A bot's thread (CodeQL, Claude Review) counts the same. Run the ready call again once none is left.`,
  ].join('\n');
}

/**
 * One line per open thread for a person or agent reading the list: its first
 * comment's author and opening words.
 *
 * @param api
 * @param repo
 * @param pr
 */
function listing(api: Api, repo: string, pr: number): string {
  const threads = openThreads(api, repo, pr);
  if (threads.length === 0) return `No open review threads on ${repo}#${pr}.`;
  return threads
    .map((t) => {
      const id = t.commentIds[0];
      const first = api('GET', `repos/${repo}/pulls/comments/${id}`) as {
        user?: { login?: string };
        body?: string;
      };
      const text = (first.body ?? '').replace(/\s+/g, ' ').trim();
      return `${id}  ${t.path ?? ''}${t.line === null ? '' : `:${t.line}`}${t.outdated ? ' (outdated)' : ''}  ${first.user?.login ?? '?'}: ${text.slice(0, 300)}`;
    })
    .join('\n');
}

/**
 * Answer a thread, so whoever opened it sees what became of it.
 *
 * @param api
 * @param repo
 * @param pr
 * @param id the comment id that opened the thread
 * @param text
 */
function reply(api: Api, repo: string, pr: number, id: number, text: string): void {
  api('POST', `repos/${repo}/pulls/${pr}/comments/${id}/replies`, { body: text });
}

/** Resolve the threads opened by these comments. */
function resolve(api: Api, repo: string, pr: number, ids: number[]): void {
  for (const id of ids) api('POST', `repos/${repo}/pulls/${pr}/ccr/comments/${id}/resolve`);
}

/** The CLI's output for its arguments, or throws a usage message. */
export function cli(args: string[], api: Api): string {
  const [command, repo, prText, ...rest] = args;
  const pr = Number(prText);
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^\d+$/.test(prText ?? '')) {
    throw new Error('usage: threads.ts list|reply|resolve <owner/name> <pr> …');
  }
  const ids = (words: string[]) => {
    if (words.some((w) => !/^\d+$/.test(w)))
      throw new Error(`not a comment id: ${words.join(' ')}`);
    return words.map(Number);
  };
  if (command === 'list') return listing(api, repo, pr);
  if (command === 'reply') {
    const [id, ...text] = rest;
    if (!/^\d+$/.test(id ?? '') || text.length === 0) {
      throw new Error('usage: threads.ts reply <owner/name> <pr> <id> <text>');
    }
    reply(api, repo, pr, Number(id), text.join(' '));
    return `Replied on thread ${id}.`;
  }
  if (command === 'resolve') {
    const list = ids(rest);
    if (list.length === 0) throw new Error('usage: threads.ts resolve <owner/name> <pr> <id>...');
    resolve(api, repo, pr, list);
    return `Resolved ${list.length} thread(s).`;
  }
  throw new Error('usage: threads.ts list|reply|resolve <owner/name> <pr> …');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(cli(process.argv.slice(2), ghApi));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
