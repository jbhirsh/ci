// Turns on rebase auto-merge, once, for Dependabot npm PRs and audit autofix
// PRs (ci#307, lib/autofix-pr.ts). If a person turns it off, it stays off. It
// runs when checks finish, so PRs list no extra row.
//
//     node enable.ts   GITHUB_REPOSITORY; PR_NUMBER or HEAD_BRANCH; GH_TOKEN; MERGE_TOKEN

import { execFileSync } from 'node:child_process';
import { summary } from '../lib/actions.ts';
import { isAutofixPr } from '../lib/autofix-pr.ts';
import { isMain } from '../lib/entry.ts';
import { fromSource } from '../lib/status-source.ts';
import { posting, verdictOn } from '../visual-review/verdict.ts';
import type { Api } from '../lib/comment.ts';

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
  isDraft?: boolean;
  labels?: { name: string }[];
  /** whether the head is in another repository (a fork) */
  isCrossRepository?: boolean;
};

/**
 * Whether this is the audit's autofix PR (lib/autofix-pr.ts), opened with the owner's token, so authored by a
 * person.
 */
export function isAutofix(pr: Pr, repo: string): boolean {
  return isAutofixPr({
    headRef: pr.headRefName,
    labels: pr.labels?.map((l) => l.name),
    headRepo: pr.isCrossRepository ? '' : repo,
    repo,
  });
}

/** BOT_PR_TOKEN is missing or refused: the owner must fix it, so report an error, not a blip. */
export class MergeTokenError extends Error {
  override name = 'MergeTokenError';
}

/** gh refusing the token itself (permissions, repositories, expiry), not the PR or a blip. */
const REFUSED = /Resource not accessible|Bad credentials|HTTP 40[13]\b|not allowed for this repository|must have/i;

/** gh refusing auto-merge because the PR can already merge; usual in dependabot-merge.yml, after CI. */
const ALREADY_CLEAN = /is in clean status/i;

/** The descriptions of `PR / Visual changes` that let a PR merge itself. */
const NO_VISUAL_CHANGE = ['No visual changes', 'No screens taken'];

// A draft autofix PR waits for checks, then review (`claude-review`, toggled,
// as draft pushes skip it), then is marked ready. A clean PR merges at once.

/**
 * Whether to turn auto-merge on, and why (not).
 *
 * @param pr
 * @param events the PR's timeline event names
 * @param visual the `PR / Visual changes` description (null: none yet; undefined: no visual review)
 * @param autofix isAutofix: skips the Dependabot author and branch tests
 */
export function decide(
  pr: Pr,
  events: string[],
  visual?: string | null,
  autofix = false,
): { enable: boolean; reason: string } {
  if (pr.state !== 'OPEN') return { enable: false, reason: 'the PR is not open' };
  if (!autofix) {
    if (!/^(app\/)?dependabot(\[bot\])?$/.test(pr.author.login)) {
      return { enable: false, reason: 'not a Dependabot PR' };
    }
    if (!pr.headRefName.startsWith(NPM_BRANCH)) {
      return { enable: false, reason: 'not an npm bump (those are merged by hand)' };
    }
  }
  if (pr.autoMergeRequest) return { enable: false, reason: 'auto-merge is already on' };
  // The timeline names the method: a rebase is auto_rebase_enabled.
  if (events.some((e) => /^auto_(merge|rebase|squash)_(enabled|disabled)$/.test(e))) {
    return { enable: false, reason: 'auto-merge was set on it before; it stays as it is' };
  }
  if (visual !== undefined && !NO_VISUAL_CHANGE.includes(visual ?? '')) {
    return {
      enable: false,
      reason: visual ? `Visual changes says "${visual}"; a person merges it` : 'waiting for Visual changes on its head',
    };
  }
  return { enable: true, reason: 'turning auto-merge on' };
}

// With visual review (ci#64), it waits for `PR / Visual changes` to find no change. visual-review calls this
// again once it posts that status. main's settings are read by API.

/**
 * The `PR / Visual changes` description on a commit, when main's settings use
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
        `${(error as Error).message}${String((error as { stderr?: string | Buffer }).stderr ?? '')}`,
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
  const api: Api = (_method, route) => JSON.parse(gh(['api', route]));
  const found = verdictOn(api, repo, sha, fromSource(posting(api, repo, 'main').app));
  return found?.description || null;
}

/** The label that asks for a draft's review. An audit fix's draft needs it: review/when-green.ts leaves it out. */
export const REVIEW_LABEL = 'claude-review';

/** The review's check name, and the checks the CI fixer never acts on (autofix/action.yml). */
const REVIEW_CHECK = 'Claude Review';
const FIXER_IGNORES = [REVIEW_CHECK, 'Description Check', 'PR description'];

export type CheckRun = {
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
};

/** What the audit's draft PR is waiting on before it is marked ready. */
export type DraftStep =
  { step: 'wait'; reason: string } | { step: 'label'; reason: string } | { step: 'ready'; reason: string };

/** The latest run of each check on the head: an earlier one a push superseded no longer counts. */
export function latestRuns(runs: CheckRun[]): CheckRun[] {
  const latest = new Map<string, CheckRun>();
  for (const run of runs) {
    const seen = latest.get(run.name);
    const later = (run.started_at ?? '') > (seen?.started_at ?? '');
    // Started together: the one that isn't a success, so the order the API gave them in can't hide a failure.
    const tie = (run.started_at ?? '') === (seen?.started_at ?? '') && run.conclusion !== 'success';
    if (!seen || later || tie) latest.set(run.name, run);
  }
  return [...latest.values()];
}

/**
 * A draft autofix PR's next step: checks, then Claude Review once labelled, then ready.
 *
 * @param runs every check run on the head
 * @param labelledAt when `claude-review` was last put on, null if it never was
 */
export function draftStep(runs: CheckRun[], labelledAt: string | null): DraftStep {
  const latest = latestRuns(runs);
  // Until other workflows start runs, there is nothing to judge, and review
  // would be paid for early.
  if (!latest.some((r) => r.name !== REVIEW_CHECK)) {
    return { step: 'wait', reason: 'no check has started yet' };
  }
  const pending = latest.filter((r) => r.status !== 'completed').map((r) => r.name);
  if (pending.length) return { step: 'wait', reason: `checks still running: ${pending.join(', ')}` };
  // What the CI fixer acts on (autofix/action.yml's FAILED); a draft mustn't wait forever on
  // others.
  const failed = latest
    .filter(
      (r) =>
        ['failure', 'timed_out', 'startup_failure'].includes(r.conclusion ?? '') && !FIXER_IGNORES.includes(r.name),
    )
    .map((r) => r.name);
  if (failed.length) {
    return {
      step: 'wait',
      reason: `checks failed: ${failed.join(', ')} (the CI fixer takes them)`,
    };
  }
  if (!labelledAt) return { step: 'label', reason: `asking for Claude Review with ${REVIEW_LABEL}` };
  const review = latest.find((r) => r.name === REVIEW_CHECK);
  if (!review || (review.started_at ?? '') < labelledAt) {
    return { step: 'wait', reason: 'waiting for the Claude Review the label asked for' };
  }
  // A push to a draft skips review but keeps the label, so it goes on again.
  if (review.conclusion === 'skipped') {
    return {
      step: 'label',
      reason: `the review skipped this head: asking again with ${REVIEW_LABEL}`,
    };
  }
  return { step: 'ready', reason: 'every draft check and the review passed' };
}

/**
 * The checks on a commit and when the review label was last put on the PR.
 */
function draftFacts(repo: string, number: string, sha: string, gh: Gh) {
  const runs = gh([
    'api',
    `repos/${repo}/commits/${sha}/check-runs`,
    '--paginate',
    '--jq',
    '.check_runs[] | {name, status, conclusion, started_at}',
  ])
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as CheckRun);
  // One line for each page of the timeline (the page's last time, or nothing): the last is the latest.
  const labelledAt =
    gh([
      'api',
      `repos/${repo}/issues/${number}/timeline`,
      '--paginate',
      '--jq',
      `[.[] | select(.event == "labeled" and .label.name == "${REVIEW_LABEL}") | .created_at] | last // empty`,
    ])
      .trim()
      .split('\n')
      .at(-1) || null;
  return { runs, labelledAt };
}

/** `gh pr merge --auto`; if already clean, merges now with the same method and token. */
function mergeNowIfClean(run: Gh, args: string[]): boolean {
  try {
    run(args);
    return false;
  } catch (error) {
    const stderr = String((error as { stderr?: string | Buffer }).stderr ?? '');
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
    // gh's stderr holds the reason; only token refusals are special.
    const stderr = String((error as { stderr?: string | Buffer }).stderr ?? '').trim();
    if (!REFUSED.test(stderr)) throw error;
    const said = stderr.split('\n')[0];
    throw new MergeTokenError(
      `BOT_PR_TOKEN couldn't turn auto-merge on for ${repo}#${number} (${said}): ` +
        `it needs Contents and Pull requests read and write on ${repo}, which must allow auto-merge and rebase merging`,
      { cause: error },
    );
  }
}

// BOT_PR_TOKEN, the owner's by their decision, makes the merge start main's workflows. An
// Actions-token merge gave no E2E for BoardGames' 9cce5d3 (#380). On a bot's PR, this never
// accepts a screen change (status.ts). Without it, fall back.

/** The PR to act on: the event's, or the open one of its branch. Empty when there's none. */
function prNumber(env: Record<string, string | undefined>, repo: string, gh: Gh): string {
  const number = env.PR_NUMBER ?? '';
  if (number || !env.HEAD_BRANCH) return number;
  const args = ['pr', 'list', '--repo', repo, '--head', env.HEAD_BRANCH, '--state', 'open'];
  return gh([...args, '--json', 'number', '--jq', '.[0].number // empty']).trim();
}

/** Takes an audit fix's draft a step on. What to say when it stays a draft, or null once it is ready. */
function advanceDraft(
  { repo, number, head }: { repo: string; number: string; head: string },
  gh: Gh,
  merge: Gh | null,
): string | null {
  const facts = draftFacts(repo, number, head, gh);
  const next = draftStep(facts.runs, facts.labelledAt);
  if (next.step === 'wait') return `#${number}: ${next.reason}`;
  if (!merge) {
    // The Actions token's label and ready mark start no workflow, so the review would never run.
    throw new MergeTokenError(
      `${repo}#${number}: an audit fix PR needs BOT_PR_TOKEN to ask for its review and to be marked ready (the Actions token starts no workflow)`,
    );
  }
  if (next.step === 'label') {
    // Off, then on: the label stays on a PR across pushes, and only putting it on starts a review.
    try {
      merge(['api', '-X', 'DELETE', `repos/${repo}/issues/${number}/labels/${REVIEW_LABEL}`]);
    } catch {
      // it wasn't on
    }
    merge(['api', '-X', 'POST', `repos/${repo}/issues/${number}/labels`, '-f', `labels[]=${REVIEW_LABEL}`]);
    return `#${number}: ${next.reason}`;
  }
  // A draft can't auto-merge; the ready mark starts the checks a draft skips.
  merge(['pr', 'ready', number, '--repo', repo]);
  return null;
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
  const number = prNumber(env, repo, gh);
  if (!number) return 'no open PR for this run';
  const pr: Pr = JSON.parse(
    gh([
      'pr',
      'view',
      number,
      '--repo',
      repo,
      '--json',
      'state,author,headRefName,autoMergeRequest,headRefOid,isDraft,labels,isCrossRepository',
    ]),
  ) as Pr;
  const autofix = isAutofix(pr, repo);
  if (autofix && pr.isDraft && pr.headRefOid) {
    const waiting = advanceDraft({ repo, number, head: pr.headRefOid }, gh, merge);
    if (waiting !== null) return waiting;
  }
  const events = gh(['api', `repos/${repo}/issues/${number}/timeline`, '--paginate', '--jq', '.[].event']).split('\n');
  const visual = pr.headRefOid ? visualStatus(repo, pr.headRefOid, gh) : undefined;
  const { enable: on, reason } = decide(pr, events, visual, autofix);
  if (on && turnOn(repo, number, { gh, merge, warn })) {
    return `#${number}: already clean, merged now`;
  }
  return `#${number}: ${reason}`;
}

if (isMain(import.meta.url)) {
  const run = (token: string | undefined) => (args: string[]) =>
    execFileSync('gh', args, {
      encoding: 'utf8',
      env: token ? { ...process.env, GH_TOKEN: token } : process.env,
    });
  const mergeToken = process.env.MERGE_TOKEN;
  try {
    console.log(enable(process.env, run(undefined), { merge: mergeToken ? run(mergeToken) : null }));
  } catch (error) {
    if (!(error instanceof MergeTokenError)) throw error;
    console.log(`::error title=Auto-merge refused::${error.message}`);
    summary(`**Auto-merge refused:** ${error.message}`);
    process.exitCode = 1;
  }
}
