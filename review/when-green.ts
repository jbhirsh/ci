// Starts Claude Review on a draft once its other checks pass (ci#464), by re-running the run that
// skipped it. A re-run is reviewed (draft.ts). Run by review-when-green.yml after workflows and
// commit statuses.
//
// Usage: node when-green.ts
//   reads GITHUB_REPOSITORY, SHA, WORKFLOW (empty for a status), DEFAULT_BRANCH, EVERY_DRAFT,
//   GH_TOKEN and APP_TOKEN.
//
// Runs are read as the CI app: job tokens share 1,000 requests an hour per repository.

import { isAutofixPr } from '../lib/autofix-pr.ts';
import { ghApi } from '../lib/comment.ts';
import type { Api } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { newest, pages } from '../lib/github.ts';
import { isRunState } from '../visual-review/status.ts';
import { posting } from '../visual-review/verdict.ts';
import { REVIEW_CHECK, reviewed } from './history.ts';

/** The screen check's status: its new name, and the old one a branch rule may still require. */
export const SCREEN_CONTEXTS = ['Visual changes', 'PR / Visual changes'];
const OK = ['success', 'skipped', 'neutral'];
/** Workflows that don't count: the review itself, and this. */
const OWN = ['.github/workflows/claude-review.yml', '.github/workflows/review-when-green.yml'];

type Pull = {
  number: number;
  draft: boolean;
  state: string;
  labels?: { name: string }[];
  head: { ref: string; sha: string; repo: { full_name: string } | null };
  base: { ref: string };
};
export type Run = { id: number; path: string; event: string; status: string; run_attempt: number };
type Check = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  details_url?: string | null;
  app?: { slug?: string };
};
type Status = { context: string; state: string; description: string | null };

/** The workflow a check ran in, or its app. Two workflows can name a job alike. */
export function workflowOf(check: Pick<Check, 'details_url' | 'app'>, runs: readonly Run[]): string | undefined {
  return runs.find((r) => check.details_url?.includes(`/runs/${r.id}/`))?.path ?? check.app?.slug;
}

/** Whether a commit status lets the review start. */
export function statusPasses({ context, state, description }: Status): boolean {
  if (state === 'success') return true;
  // Its descriptions while only an owner's tick is missing (visual-review/status.ts, gate.ts).
  const awaitsTick =
    /^\d+ (?:screens? changed: tick "Screens approved"|new exceptions?: tick "New exceptions approved")/;
  return SCREEN_CONTEXTS.includes(context) && awaitsTick.test(description ?? '');
}

/**
 * A screenshot run's old row that nothing will end: a run posts it only while the rule requires it
 * (visual-shots/row.ts). The verdict's row and the run itself hold a review while a run is going.
 */
function left({ context, state, description }: Status, required: string[]): boolean {
  // The live count of an older copy of progress.ts has no prefix, so a bare part number counts too.
  const run = isRunState(description) || /^P\d+ /.test(description ?? '');
  return run && state === 'pending' && !required.includes(context) && !SCREEN_CONTEXTS.includes(context);
}

/** The first status that holds the review back. */
function holds(statuses: Status[], required: string[]): Status | undefined {
  return statuses.find((s) => !statusPasses(s) && !left(s, required));
}

/**
 * What a commit still waits on, or null when every check passed. The review, CodeQL, a screen
 * check awaiting the tick and an old screenshot row (`left`) don't count. `required` is the branch
 * rule's.
 */
export function waitsOn(runs: Run[], checks: Check[], statuses: Status[], required: string[]): string | null {
  // CodeQL's default setup runs as `dynamic`, and no branch rule requires it.
  const counted = runs.filter((r) => r.event !== 'dynamic' && !OWN.includes(r.path));
  const running = counted.find((r) => r.status !== 'completed');
  if (running) return `${running.path} to finish`;
  const dynamic = runs.filter((r) => r.event === 'dynamic').map((r) => `/runs/${r.id}/`);
  const byName = new Map<string, Check[]>();
  for (const c of checks) {
    if (c.name === REVIEW_CHECK || c.app?.slug === 'github-advanced-security') continue;
    if (dynamic.some((part) => c.details_url?.includes(part))) continue;
    const key = `${workflowOf(c, runs)}\0${c.name}`;
    byName.set(key, [...(byName.get(key) ?? []), c]);
  }
  // The newest of each name: a superseded, cancelled run stays on the commit.
  const latest = [...byName.values()].map((all) => newest(all) as Check);
  const bad = latest.find((c) => c.status !== 'completed' || !OK.includes(c.conclusion ?? ''));
  if (bad) return `the check "${bad.name}"`;
  const red = holds(statuses, required);
  if (red) return `the status "${red.context}"`;
  const reported = new Set([...latest.map((c) => c.name), ...statuses.map((s) => s.context)]);
  const missing = required.find(
    (name) => name !== REVIEW_CHECK && !SCREEN_CONTEXTS.includes(name) && !reported.has(name),
  );
  return missing === undefined ? null : `the required check "${missing}" to report`;
}

type Rule = { type: string; parameters?: { required_status_checks?: { context: string }[] } };

/** The checks the default branch's rules require. A stacked PR is held to them too. */
function requiredChecks(api: Api, repo: string, branch: string): string[] {
  const rules = pages(api, `repos/${repo}/rules/branches/${encodeURIComponent(branch)}`) as Rule[];
  return rules
    .filter((r) => r.type === 'required_status_checks')
    .flatMap((r) => r.parameters?.required_status_checks ?? [])
    .map((c) => c.context);
}

/** What to do for one draft: the run to re-run, or why not. */
export function decide(api: Api, repo: string, pull: Pull, required: string[]): { run: number } | { why: string } {
  const { sha } = pull.head;
  // One request that rules out most drafts, so it comes first. The token has 1,000 an hour.
  const statuses = pages(api, `repos/${repo}/commits/${sha}/status`, 'statuses') as Status[];
  const red = holds(statuses, required);
  if (red) return { why: `waiting for the status "${red.context}"` };
  const runs = pages(api, `repos/${repo}/actions/runs?head_sha=${sha}`, 'workflow_runs') as Run[];
  const reviews = runs.filter((r) => r.path === OWN[0] && r.event === 'pull_request');
  if (reviews.length === 0) return { why: 'no review run on this commit yet' };
  if (reviews.some((r) => r.status !== 'completed')) return { why: 'a review run is still going' };
  // The oldest is the push's or the open's, never a later label's. Only a first attempt is re-run,
  // so this can't loop.
  const first = reviews.reduce((a, b) => (b.id < a.id ? b : a));
  if (first.run_attempt > 1) return { why: 'its review run was already re-run' };
  const checks = pages(api, `repos/${repo}/commits/${sha}/check-runs?filter=latest`, 'check_runs') as Check[];
  const waits = waitsOn(runs, checks, statuses, required);
  if (waits !== null) return { why: `waiting for ${waits}` };
  if (reviewed(api, { repo, sha, pr: pull.number, base: pull.base.ref }) !== 'none') {
    return { why: 'this commit already had a review' };
  }
  return { run: first.id };
}

/**
 * Re-runs the review of each green draft the event's commit may have finished, and says what it did.
 * EVERY_DRAFT looks at them all: a waiting run it replaced was for another commit.
 */
export function whenGreen(env: Record<string, string | undefined>, call: Api = ghApi): string[] {
  const { GITHUB_REPOSITORY: repo = '', SHA: sha = '', DEFAULT_BRANCH: branch = 'main', APP_TOKEN: token } = env;
  if (!repo || !sha || !token) throw new Error('GITHUB_REPOSITORY, SHA and APP_TOKEN must be set');
  const api: Api = (method, route, body, options) =>
    call(method, route, body, options ?? (route.includes('/actions/') ? { token } : undefined));
  // Visual review runs on main, so its finishing looks at every draft. A status from the CI app
  // wakes this for its own PR already. One from GitHub Actions starts no workflow.
  const every = env.EVERY_DRAFT === 'true';
  if (!every && env.WORKFLOW === 'Visual review' && posting(api, repo, branch).app !== undefined) {
    return ["Visual review finished: its status wakes this for the PR it's on."];
  }
  const open = pages(api, `repos/${repo}/pulls?state=open`) as Pull[];
  const heads = every ? [] : open.filter((p) => p.head.sha === sha);
  // A commit that heads no PR is main's. A smoke gate there may have posted a draft's last check.
  // So every draft is looked at.
  // The audit's autofix draft asks for its own review with the label (dependabot-merge/enable.ts).
  const audits = (p: Pull) =>
    isAutofixPr({ headRef: p.head.ref, labels: p.labels?.map((l) => l.name), headRepo: repo, repo });
  const drafts = (heads.length > 0 ? heads : open).filter(
    (p) => p.draft && p.head.repo?.full_name === repo && !audits(p),
  );
  if (drafts.length === 0) return ['No draft to review.'];
  const required = requiredChecks(api, repo, branch);
  const start = (pull: Pull): string => {
    const got = decide(api, repo, pull, required);
    if ('why' in got) return `#${pull.number}: ${got.why}.`;
    // Read again: marked ready or pushed to since, it needs no re-run.
    const now = api('GET', `repos/${repo}/pulls/${pull.number}`) as Pull;
    if (!now.draft || now.state !== 'open' || now.head.sha !== pull.head.sha) return `#${pull.number}: it changed.`;
    try {
      api('POST', `repos/${repo}/actions/runs/${got.run}/rerun`, undefined, { token });
    } catch (error) {
      const said = String((error as { stderr?: unknown }).stderr ?? error);
      // Another event's job asked first.
      if (said.includes('already running')) return `#${pull.number}: the review is already starting.`;
      // GitHub re-runs no run over a month old: an old draft waits for its next push.
      if (said.includes('over a month ago')) return `#${pull.number}: its review run is too old to re-run.`;
      throw error;
    }
    return `#${pull.number}: every other check passed, so its review is starting.`;
  };
  // One draft's failure never keeps the others waiting; the job still fails.
  const failed: unknown[] = [];
  const lines = drafts.map((pull) => {
    try {
      return start(pull);
    } catch (error) {
      failed.push(error);
      return `#${pull.number}: ${String(error)}`;
    }
  });
  if (failed.length > 0) throw new AggregateError(failed, lines.join('\n'));
  return lines;
}

/* c8 ignore start: the CLI's lines, run by when-green/action.yml */
if (isMain(import.meta.url)) {
  for (const line of whenGreen(process.env)) console.log(line);
}
/* c8 ignore stop */
