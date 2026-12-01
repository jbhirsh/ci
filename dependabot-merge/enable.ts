// Turns on auto-merge (rebase) for a Dependabot npm PR, once. It runs where
// a PR's checks finish, never as a check on the PR, so PRs list no "Enable
// auto-merge" row: in the apps it's a step of autofix (../autofix/
// action.yml), which runs whenever a check on a bot's PR completes; here,
// .github/workflows/dependabot-merge.yml runs it when CI completes. Either
// fires again and again, so it acts only on an open Dependabot npm PR that
// has never had auto-merge set: a person who turns it off on one PR doesn't
// see it switched back on. When GitHub refuses auto-merge because the PR is
// already clean ("is in clean status": CI has finished, so there is nothing
// to wait for), it runs the same rebase merge at once, with the same token.
//
// In an app that uses visual review (a `visual-review` key in main's
// .github/ci.json, ci#64), it also waits for the `Visual changes` status on
// the PR's head to find no change: a bump that moves a screen must not be
// set to merge itself before anyone sees it. visual-review calls this again
// once it has posted that status, so the wait is for that event, not a
// clock. main's settings are read through the API, since this runs before
// anything is checked out.
//
// It turns auto-merge on with BOT_PR_TOKEN (the owner's fine-grained token),
// by the owner's decision, so the merge is the owner's and starts main's
// push workflows: one by the Actions token starts none, so main got no E2E
// for BoardGames' 9cce5d3 (Dependabot's #380) and every PR's `Visual
// changes` then failed for want of main's shots. GitHub records the owner
// as having turned it on, which visual review never reads as accepting a
// changed screen: that counts only on the owner's own PR (status.ts), and
// this is a bot's. With no BOT_PR_TOKEN it falls back to the Actions token,
// warning, so an app without the secret keeps today's behaviour. Everything
// else reads with GH_TOKEN.
//
//   node enable.ts   (env: GITHUB_REPOSITORY; PR_NUMBER, or HEAD_BRANCH to
//                      look it up; GH_TOKEN for gh; MERGE_TOKEN, BOT_PR_TOKEN,
//                      for the merge)

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { summary } from '../lib/actions.ts';

export type Gh = (args: string[]) => string;

/** Dependabot's npm branches; github-actions bumps are merged by hand. */
export const NPM_BRANCH = 'dependabot/npm_and_yarn/';

export type Pr = {
  state: string;
  author: { login: string };
  headRefName: string;
  /** null when auto-merge is off */
  autoMergeRequest: unknown;
  /** the head commit */
  headRefOid?: string;
};

/**
 * BOT_PR_TOKEN couldn't turn auto-merge on: a refusal the owner fixes in
 * the token's settings, so its callers report it as an error, not a blip.
 */
export class MergeTokenError extends Error {
  override name = 'MergeTokenError';
}

/**
 * What gh says when GitHub refuses the token itself (its permissions, its
 * repositories, or an expired one), as opposed to the PR (closed, already
 * merged, a conflict) or a blip (a 502).
 */
const REFUSED =
  /Resource not accessible|Bad credentials|HTTP 40[13]\b|not allowed for this repository|must have/i;

/**
 * What gh says when auto-merge can't be turned on because the PR can already
 * merge: every required check has passed, so there is nothing to wait for.
 * dependabot-merge.yml runs after CI completes, so this is the usual case there.
 */
const ALREADY_CLEAN = /is in clean status/i;

/** The descriptions of `Visual changes` that let a PR merge itself. */
const NO_VISUAL_CHANGE = ['No visual changes', 'No screens taken'];

/**
 * Whether to turn auto-merge on, and why (not).
 *
 * @param pr
 * @param events the PR's timeline event names
 * @param visual in an app with visual review, the
 *   `Visual changes` description on the head (null: none yet); undefined
 *   in an app without it
 */
export function decide(
  pr: Pr,
  events: string[],
  visual?: string | null,
): { enable: boolean; reason: string } {
  if (pr.state !== 'OPEN') return { enable: false, reason: 'the PR is not open' };
  if (!/^(app\/)?dependabot(\[bot\])?$/.test(pr.author.login)) {
    return { enable: false, reason: 'not a Dependabot PR' };
  }
  if (!pr.headRefName.startsWith(NPM_BRANCH)) {
    return { enable: false, reason: 'not an npm bump (those are merged by hand)' };
  }
  if (pr.autoMergeRequest) return { enable: false, reason: 'auto-merge is already on' };
  // The timeline names the method: a rebase is auto_rebase_enabled.
  if (events.some((e) => /^auto_(merge|rebase|squash)_(enabled|disabled)$/.test(e))) {
    return { enable: false, reason: 'auto-merge was set on it before; it stays as it is' };
  }
  if (visual !== undefined && !NO_VISUAL_CHANGE.includes(visual ?? '')) {
    return {
      enable: false,
      reason: visual
        ? `Visual changes says "${visual}"; a person merges it`
        : 'waiting for Visual changes on its head',
    };
  }
  return { enable: true, reason: 'turning auto-merge on' };
}

/**
 * The `Visual changes` description on a commit, when main's settings use
 * visual review: undefined when they don't, null before the status.
 */
function visualStatus(repo: string, sha: string, gh: Gh) {
  let text: string;
  try {
    text = gh(['api', `repos/${repo}/contents/.github/ci.json`, '--jq', '.content']).trim();
  } catch (error) {
    // A repository with no .github/ci.json (this one) uses no visual review.
    if (
      /\b404\b|Not Found/.test(
        `${(error as Error).message}${String((error as { stderr?: unknown }).stderr ?? '')}`,
      )
    ) {
      return undefined;
    }
    throw error;
  }
  if (!text) return undefined;
  const config: unknown = JSON.parse(Buffer.from(text, 'base64').toString('utf8'));
  if (typeof config !== 'object' || config === null || !('visual-review' in config)) {
    return undefined;
  }
  const found = gh([
    'api',
    `repos/${repo}/commits/${sha}/statuses`,
    '--jq',
    // Only the Actions token's: anyone with statuses write can post one.
    '[.[] | select(.context == "Visual changes" and .creator.login == "github-actions[bot]")][0].description // ""',
  ]).trim();
  return found || null;
}

/**
 * Runs `gh pr merge --auto`; when GitHub says the PR is already clean (it
 * refuses auto-merge then), merges it now, the same rebase merge with the
 * same token, since waiting for checks is all auto-merge was for.
 */
function mergeNowIfClean(run: Gh, args: string[]): boolean {
  try {
    run(args);
    return false;
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? '');
    if (!ALREADY_CLEAN.test(stderr)) throw error;
    run(args.filter((arg) => arg !== '--auto'));
    return true;
  }
}

/**
 * Turns auto-merge on, by rebase, with BOT_PR_TOKEN when there is one.
 *
 * @param repo
 * @param number
 * @param options gh: the Actions token's; merge: BOT_PR_TOKEN's, or null when there's none
 * @returns whether it merged the PR at once, as it was already clean
 */
function turnOn(
  repo: string,
  number: string,
  { gh, merge, warn }: { gh: Gh; merge: Gh | null; warn: (line: string) => void },
): boolean {
  const args = ['pr', 'merge', number, '--repo', repo, '--auto', '--rebase'];
  if (!merge) {
    warn(
      `${repo}#${number}: no BOT_PR_TOKEN, so auto-merge goes on with the Actions token, ` +
        "whose merge starts no workflow on main (no E2E there, so visual review can't compare PRs built on it)",
    );
    return mergeNowIfClean(gh, args);
  }
  try {
    return mergeNowIfClean(merge, args);
  } catch (error) {
    // GitHub's reason is gh's stderr; anything but a refusal of the token
    // is rethrown as it is, for the caller's usual handling.
    const stderr = String((error as { stderr?: unknown }).stderr ?? '').trim();
    if (!REFUSED.test(stderr)) throw error;
    const said = stderr.split('\n')[0];
    throw new MergeTokenError(
      `BOT_PR_TOKEN couldn't turn auto-merge on for ${repo}#${number} (${said}): ` +
        `it needs Contents and Pull requests read and write on ${repo}, which must allow auto-merge and rebase merging`,
      { cause: error },
    );
  }
}

/**
 * @param env
 * @param gh gh with GH_TOKEN, for reading
 * @param options merge: gh with BOT_PR_TOKEN, for turning auto-merge on (null: there's none);
 *   warn: for a fallback to the Actions token
 * @returns what it did
 */
export function enable(
  env: Record<string, string | undefined>,
  gh: Gh,
  {
    merge = null,
    warn = (line) => console.log(`::warning::${line}`),
  }: { merge?: Gh | null; warn?: (line: string) => void } = {},
): string {
  const repo = env.GITHUB_REPOSITORY ?? '';
  if (!repo) throw new Error('GITHUB_REPOSITORY is not set');
  let number = env.PR_NUMBER ?? '';
  if (!number && env.HEAD_BRANCH) {
    number = gh([
      'pr',
      'list',
      '--repo',
      repo,
      '--head',
      env.HEAD_BRANCH,
      '--state',
      'open',
      '--json',
      'number',
      '--jq',
      '.[0].number // empty',
    ]).trim();
  }
  if (!number) return 'no open PR for this run';
  const pr: Pr = JSON.parse(
    gh([
      'pr',
      'view',
      number,
      '--repo',
      repo,
      '--json',
      'state,author,headRefName,autoMergeRequest,headRefOid',
    ]),
  );
  const events = gh([
    'api',
    `repos/${repo}/issues/${number}/timeline`,
    '--paginate',
    '--jq',
    '.[].event',
  ])
    .split('\n')
    .filter(Boolean);
  const visual = pr.headRefOid ? visualStatus(repo, pr.headRefOid, gh) : undefined;
  const { enable: on, reason } = decide(pr, events, visual);
  if (on && turnOn(repo, number, { gh, merge, warn })) {
    return `#${number}: already clean, merged now`;
  }
  return `#${number}: ${reason}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const run = (token: string | undefined) => (args: string[]) =>
    execFileSync('gh', args, {
      encoding: 'utf8',
      env: token ? { ...process.env, GH_TOKEN: token } : process.env,
    });
  const mergeToken = process.env.MERGE_TOKEN;
  try {
    console.log(
      enable(process.env, run(undefined), { merge: mergeToken ? run(mergeToken) : null }),
    );
  } catch (error) {
    if (!(error instanceof MergeTokenError)) throw error;
    console.log(`::error title=Auto-merge refused::${error.message}`);
    summary(`**Auto-merge refused:** ${error.message}`);
    process.exitCode = 1;
  }
}
