// Runs when a pass stopped, not the PR's fault (sdk.ts's `stopped`, #57). Failing blocks unreviewed
// self-merges. One PR comment (MARKER, AUTHOR) says why; `clear` deletes it.
//
// CLI:
//
//     node stopped.ts report   exits 1
//       REPO, PR, GH_TOKEN (for gh) and each pass's outputs: REVIEW_STOPPED,
//       REVIEW_FALLBACK, REVIEW_TURNS, REVIEW_FILE, REVIEW_LIMIT_FILE and the
//       same for FOLLOWUP_ (empty when the follow-up didn't run).
//     node stopped.ts clear    exits 0 whatever happens
//       REPO, PR and GH_TOKEN: deletes the comment.

import { readFileSync } from 'node:fs';
import { summary } from '../lib/actions.ts';
import { findComment, ghApi } from '../lib/comment.ts';
import type { Api } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

/** The hidden first line of the comment. */
export const MARKER = '<!-- claude-review:stopped -->';
const TITLE = 'Claude Review stopped';

const LIMIT_NAMES = new Map([
  ['five_hour', '5-hour limit'],
  ['seven_day', 'weekly limit'],
  ['seven_day_opus', 'weekly Opus limit'],
  ['seven_day_sonnet', 'weekly Sonnet limit'],
]);
/** A limit type the API names that isn't known yet, shown as it is. */
const RAW_TYPE = /^[a-z0-9_]{1,40}$/;
/** 2020-01-01, in seconds: a reset before it is no reset time. */
const EARLIEST = 1_577_836_800;
const YEAR = 366 * 24 * 60 * 60;

export type Limit = {
  /** which limit, for a person ("5-hour limit"), or null when the API didn't say */
  name: string | null;
  /** when it resets ("2026-11-14 00:40 UTC"), or null when the API gave no usable time */
  resets: string | null;
};

export type Stop = {
  /** which pass stopped */
  pass: 'review' | 'followup';
  /** why (sdk.ts's stoppedBy) */
  stopped: 'credit' | 'limit';
  /** whether the API retry of a subscription stop ran */
  fallback: boolean;
  limit: Limit;
  /** the most turns an attempt at the pass ran (sdk.ts's `turns`; 0 when unknown) */
  turns: number;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * An API reset time in seconds as UTC, or null unless from 2020 to a year past `now`.
 *
 * @param resetsAt
 * @param now milliseconds
 */
function resetTime(resetsAt: unknown, now: number): string | null {
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) return null;
  if (resetsAt < EARLIEST || resetsAt > now / 1000 + YEAR) return null;
  return `${new Date(resetsAt * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

function limitName(type: unknown): string | null {
  if (typeof type !== 'string') return null;
  return LIMIT_NAMES.get(type) ?? (RAW_TYPE.test(type) ? `${type} limit` : null);
}

/**
 * Of two rejected limits, the later reset; one without a reset loses, and of two such the newer
 * wins.
 */
function later(current: Record<string, unknown> | undefined, next: Record<string, unknown>): Record<string, unknown> {
  const time = (t: unknown) => (typeof t === 'number' && Number.isFinite(t) ? t : -Infinity);
  return current && time(current.resetsAt) > time(next.resetsAt) ? current : next;
}

/** The last `rate_limit_info` an assistant message's API error carries. */
function fromAssistant(list: unknown[]) {
  let source: Record<string, unknown> | undefined;
  for (const m of list) {
    if (!isObject(m) || m.type !== 'assistant' || !isObject(m.api_error_params)) continue;
    const info = m.api_error_params.rate_limit_info;
    if (isObject(info)) source = info;
  }
  return source;
}

/** The rejection that resets latest, among the rate limit events. */
function fromEvents(list: unknown[]) {
  let source: Record<string, unknown> | undefined;
  for (const m of list) {
    if (!isObject(m) || m.type !== 'rate_limit_event' || !isObject(m.rate_limit_info)) continue;
    const info = m.rate_limit_info;
    if (info.status === 'rejected') source = later(source, info);
    for (const window of rejectedWindows(info.unifiedWindows)) source = later(source, window);
  }
  return source;
}

function rejectedWindows(windows: unknown): Record<string, unknown>[] {
  if (!isObject(windows)) return [];
  return Object.entries(windows).flatMap(([type, window]) =>
    isObject(window) && window.status === 'rejected' ? [{ rateLimitType: type, resetsAt: window.resetsAt }] : [],
  );
}

/**
 * The limit an attempt stopped on and its reset: the message's `rate_limit_info`, else the
 * latest-resetting rejection. Re-running after the later reset works.
 *
 * @param messages
 * @param now milliseconds
 */
export function limitOf(messages: unknown, now: number): Limit {
  // Posting is best-effort (a fork's token warns). The limit comes from the stopped subscription
  // attempt, since a re-run starts there, else the execution file. File data is untrusted: only
  // known limit names and in-range resets are shown.
  const list = Array.isArray(messages) ? messages : [];
  const source = fromAssistant(list) ?? fromEvents(list);
  return { name: limitName(source?.rateLimitType), resets: resetTime(source?.resetsAt, now) };
}

/**
 * What stopped it, in a clause: the credit, or which limit and its reset.
 */
export function reason({ stopped, limit }: Stop): string {
  if (stopped === 'credit') return 'the API credit is spent, and the API gave no time it renews';
  const which = limit.name ? `the Claude account hit its ${limit.name}` : 'a spend or usage limit was reached';
  return limit.resets ? `${which}, which resets ${limit.resets}` : `${which}, and the API gave no reset time`;
}

/**
 * The comment's body.
 */
export function commentBody(stop: Stop): string {
  const what =
    stop.pass === 'followup'
      ? "**Claude Review's follow-up stopped before it finished, so this PR isn't fully reviewed**"
      : stop.turns > 1
        ? `**Claude Review stopped partway (${stop.turns} turns), so this PR isn't fully reviewed**`
        : "**Claude Review didn't review this PR**";
  const retry = stop.fallback
    ? "It stopped on the owner's Claude subscription, and the retry on the API stopped too."
    : 'No subscription token is set (`claude_code_oauth_token`), so it ran on the API alone.';
  const when = stop.limit.resets ? `after ${stop.limit.resets}` : 'once the credit or limit resets';
  return [
    MARKER,
    `${what}: ${reason(stop)}.`,
    '',
    retry,
    '',
    `The check fails until a review finishes. Re-run the Claude Review job ${when}.`,
  ].join('\n');
}

/**
 * Posts the comment, or edits the one there; a body already there is left.
 *
 * @returns what happened
 */
function keepComment(api: Api, repo: string, pr: number, body: string): string {
  const existing = findComment(api, repo, pr, MARKER);
  if (existing?.body === body) return 'the comment is already up to date';
  if (existing) {
    api('PATCH', `repos/${repo}/issues/comments/${existing.id}`, { body });
    return 'updated the comment';
  }
  api('POST', `repos/${repo}/issues/${pr}/comments`, { body });
  return 'posted the comment';
}

/**
 * Deletes the comment, once no pass stopped.
 *
 * @returns what happened
 */
function clearComment(api: Api, repo: string, pr: number): string {
  const existing = findComment(api, repo, pr, MARKER);
  if (!existing) return 'no stopped-review comment to clear';
  api('DELETE', `repos/${repo}/issues/comments/${existing.id}`);
  return 'cleared the stopped-review comment';
}

/**
 * A workflow command's message, escaped as the runner expects.
 */
const escapeData = (text: string) => text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

/**
 * The first line of a failure, for a warning.
 */
const firstLine = (error: unknown) =>
  must((error instanceof Error ? error.message : String(error)).split('\n')[0]).slice(0, 300);

/**
 * The stopped pass (follow-up first). Limit: subscription stop if retried, else last attempt.
 *
 * @returns null when neither pass stopped
 */
export function stopFrom(env: Record<string, string | undefined>, now: number): Stop | null {
  const pass = env.FOLLOWUP_STOPPED ? 'followup' : env.REVIEW_STOPPED ? 'review' : null;
  if (!pass) return null;
  const prefix = pass === 'followup' ? 'FOLLOWUP' : 'REVIEW';
  const stopped = env[`${prefix}_STOPPED`] === 'credit' ? 'credit' : 'limit';
  let messages: unknown = [];
  try {
    const file = env[`${prefix}_LIMIT_FILE`] || env[`${prefix}_FILE`];
    messages = JSON.parse(readFileSync(file ?? '', 'utf8'));
  } catch {
    // No file to read: the limit is unknown, and the comment says so.
  }
  return {
    pass,
    stopped,
    fallback: env[`${prefix}_FALLBACK`] === 'true',
    limit: stopped === 'credit' ? { name: null, resets: null } : limitOf(messages, now),
    turns: Number(env[`${prefix}_TURNS`]) || 0,
  };
}

export type Io = {
  log: (line: string) => void;
  summary: (markdown: string) => void;
};

/**
 * Runs one of the CLI's commands; returns the exit code.
 */
export function main(
  command: string | undefined,
  env: Record<string, string | undefined>,
  api: Api,
  io: Io,
  now: number = Date.now(),
): number {
  const repo = env.REPO ?? '';
  const pr = Number(env.PR);
  if (command === 'clear') {
    try {
      io.log(`Claude Review: ${clearComment(api, repo, pr)}.`);
    } catch (error) {
      io.log(`::warning::Claude Review: couldn't clear the stopped-review comment: ${escapeData(firstLine(error))}`);
    }
    return 0;
  }
  if (command !== 'report') {
    io.log('usage: stopped.ts report|clear');
    return 1;
  }
  const stop = stopFrom(env, now);
  if (!stop) {
    io.log('Claude Review: no pass stopped.');
    return 1;
  }
  const retry = stop.fallback
    ? 'It stopped on the Claude subscription, and the retry on the API stopped too.'
    : 'No subscription token was given, so it ran on the API alone.';
  const message = `${stop.pass === 'followup' ? 'The follow-up' : 'The review'} stopped: ${reason(stop)}. ${retry} The check fails until a review finishes.`;
  io.log(`::error title=${TITLE}::${escapeData(message)}`);
  io.summary(`**${TITLE}.** ${message}`);
  try {
    io.log(`Claude Review: ${keepComment(api, repo, pr, commentBody(stop))}.`);
  } catch (error) {
    io.log(`::warning::Claude Review: couldn't keep the stopped-review comment: ${escapeData(firstLine(error))}`);
  }
  return 1;
}

/* c8 ignore start: the CLI's lines, run by action.yml */
if (isMain(import.meta.url)) {
  process.exit(main(process.argv[2], process.env, ghApi, { log: console.log, summary }));
}
/* c8 ignore stop */
