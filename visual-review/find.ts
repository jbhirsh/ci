// Which reviews an event calls for (ci#64), as the review job's matrix of PR or mockup screenshot runs
// (review.ts's Target). Every trigger lands here; none waits on a clock. It runs main's code and reads only
// the event, API and mockup manifest.
//
// A finished PR screenshot run reviews it. A main push, or main run naming no issue, reviews the PRs waiting
// on that commit's shots. It also reviews mockup runs built on it.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setOutput } from '../lib/actions.ts';
import { appConfig, appRoot } from '../lib/app.ts';
import { ghApi } from '../lib/comment.ts';
import { newest, pages } from '../lib/github.ts';
import { fromSource } from '../lib/status-source.ts';
import { isPrRun } from '../lib/pr-run.ts';
import { pullOfRun } from '../lib/run-pr.ts';
import { MANIFEST, parseManifest } from '../visual-shots/shots.ts';
import { outsideOwnBlocks } from './record.ts';
import { retake } from './retake.ts';
import { settings } from './settings.ts';
import { approvalsOpened, waitsOnMain } from './status.ts';
import { posting, verdictOn } from './verdict.ts';
import type { Api } from '../lib/comment.ts';
import type { Target } from './review-types.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

/** The run, as far as this reads it. */
export type Run = {
  id: number;
  event: string;
  head_sha: string;
  head_branch?: string | null;
  display_title?: string | null;
  path?: string;
  status?: string;
};

/** A PR, as far as this reads it. */
export type Pull = {
  number: number;
  state: string;
  head: { sha: string; repo: { full_name: string } | null };
};

/**
 * Downloads a run's visual-shots artifact into `dir`: 'none' when the run has none, 'expired' when
 * gone. Other failures throw, never passing for "no shots".
 *
 * @param options gh: with the Actions token
 */
export function downloadShots({
  api,
  gh,
  repo,
  runId,
  dir,
}: {
  api: Api;
  gh: (args: string[]) => string;
  repo: string;
  runId: number;
  dir: string;
}): 'ok' | 'none' | 'expired' {
  const found = pages(api, `repos/${repo}/actions/runs/${runId}/artifacts?name=visual-shots`, 'artifacts') as {
    expired: boolean;
  }[];
  if (found.length === 0) return 'none';
  if (found.every((a) => a.expired)) return 'expired';
  gh(['run', 'download', String(runId), '--repo', repo, '--name', 'visual-shots', '--dir', dir]);
  return 'ok';
}

/**
 * Whether a pull_request(_target) edit changed only visual review's block and slots (record.ts):
 * the attach job's upload. Retargets, title edits, slot changes or other edits still review.
 */
export function ownEdit(payload: Record<string, unknown>) {
  const changes = payload.changes as { body?: { from?: unknown }; base?: unknown } | undefined;
  if (payload.action !== 'edited' || !changes?.body || changes.base) return false;
  const was = changes.body.from;
  const now = (payload.pull_request as { body?: unknown }).body;
  // GitHub sends null for an empty description.
  const text = (v: unknown) => (v === null ? '' : v);
  const [from, to] = [text(was), text(now)];
  if (typeof from !== 'string' || typeof to !== 'string') return false;
  return outsideOwnBlocks(from) === outsideOwnBlocks(to);
}

/**
 * Whether an edit only ticked or unticked Screens approved (beside visual review's own block). The
 * review then answers from the head's last status (review.ts), comparing nothing.
 */
export function tickEdit(payload: Record<string, unknown>) {
  const changes = payload.changes as { body?: { from?: unknown }; base?: unknown } | undefined;
  if (payload.action !== 'edited' || !changes?.body || changes.base) return false;
  const from = changes.body.from;
  const to = (payload.pull_request as { body?: unknown }).body;
  if (typeof from !== 'string' || typeof to !== 'string') return false;
  // The web editor can send CRLF for one side and not the other.
  const [was, is] = [from, to].map((t) => outsideOwnBlocks(t.replace(/\r\n/g, '\n')));
  return was !== is && approvalsOpened(must(was)) === approvalsOpened(must(is));
}

/**
 * Whether a finished run is the description tool's (pr-description.yml). A description edit, a push
 * or an auto-merge toggle starts it (ci#465). pr-changes.yml is its name in an app not synced yet.
 */
export function isDescriptionRun(run: { path?: string }) {
  return /\/pr-(description|changes)\.yml$/.test(run.path ?? '');
}

/**
 * The newest finished run of the screenshot workflow for a PR's commit
 * (lib/pr-run.ts), or null.
 */
export function latestRun(api: Api, repo: string, workflow: string, sha: string) {
  const got = api(
    'GET',
    `repos/${repo}/actions/workflows/${workflow}/runs?head_sha=${sha}&status=completed&per_page=20`,
  ) as { workflow_runs: Run[] };
  return newest(got.workflow_runs.filter(isPrRun))?.id ?? null;
}

/**
 * The event as a pull_request's when it was started for one by number (start.ts), else as it is.
 */
export function asPullRequest(name: string, payload: Record<string, unknown>, repo: string, api: Api) {
  const pr = (payload.inputs as { pr?: unknown } | undefined)?.pr;
  if (name !== 'workflow_dispatch' || typeof pr !== 'string') return { name, payload };
  if (!/^[1-9]\d*$/.test(pr)) throw new Error(`not a pull request number: ${pr}`);
  return { name: 'pull_request', payload: { pull_request: api('GET', `repos/${repo}/pulls/${pr}`) } };
}

type Seen = {
  name: string;
  payload: Record<string, unknown>;
  repo: string;
  main: string;
  workflow: string;
  api: Api;
  log: (line: string) => void;
  mockupIssue: (run: number) => number | null | 'none';
};

/** The issue a run by hand's shots are a mockup for, or why there's none to review. */
function issueOf({ mockupIssue, log }: Seen, run: number): number | null | 'none' | 'unread' {
  try {
    return mockupIssue(run);
  } catch (error) {
    // One mockup's shots that can't be read fail only that mockup, never
    // the PRs settled by the same push.
    log(`::warning::run ${run}: its shots' manifest couldn't be read (${(error as Error).message}): no mockup review`);
    return 'unread';
  }
}

/** The target for a run by hand's shots, if they are a mockup. */
function mockup(seen: Seen, run: number): Target[] {
  const number = issueOf(seen, run);
  if (number === 'unread') return [];
  if (number === null || number === 'none') {
    seen.log(`run ${run}: a run by hand that is no mockup: nothing to do`);
    return [];
  }
  return [{ kind: 'issue', number, run }];
}

// Stacked PRs compare with the branch below (review.ts). A mockup target carries its issue
// number, for the attach concurrency group.
function forPr({ api, repo, workflow, log }: Seen, number: number, sha: string): Target[] {
  const run = latestRun(api, repo, workflow, sha);
  if (run === null) {
    log(`#${number}: no finished screenshot run on ${sha.slice(0, 7)} yet; its finish starts a review`);
    return [];
  }
  return [{ kind: 'pr', number, run }];
}

function forPullEvent(seen: Seen): Target[] {
  const { payload, repo, log } = seen;
  const pr = payload.pull_request as Pull;
  if (pr.state !== 'open' || pr.head.repo?.full_name !== repo) return [];
  if (ownEdit(payload)) {
    log(`#${pr.number}: only visual review's own block changed: nothing to review`);
    return [];
  }
  return forPr(seen, pr.number, pr.head.sha);
}

function forWorkflowRun(seen: Seen): Target[] {
  const { payload, main, workflow } = seen;
  const run = payload.workflow_run as Run;
  const ours = (run.path ?? '').endsWith(`/${workflow}`);
  if (isPrRun(run) && !(run.event === 'workflow_dispatch' && run.head_branch === main)) {
    return forPrRun(seen, run, ours);
  }
  if (!ours || run.head_branch !== main) return [];
  if (run.event === 'workflow_dispatch') {
    const settled = forMainDispatch(seen, run);
    if (settled) return settled;
  } else if (run.event !== 'push') return [];
  return settleWaiting(seen, run);
}

/** A run of a PR's: the screenshot workflow, or one that changes what a PR's review shows. */
function forPrRun(seen: Seen, run: Run, ours: boolean): Target[] {
  const { repo, api, log } = seen;
  const found = pullOfRun(run, repo, api);
  if ('why' in found) {
    log(found.why);
    return [];
  }
  // Besides the screenshot workflow, two runs matter. A finished GIF bot run changes a PR's
  // pictures. A finished description run changes its boxes or base. Other PR-named ones don't.
  if (!ours && !(run.path ?? '').includes('/pr-gif.yml') && !isDescriptionRun(run)) return [];
  return ours ? [{ kind: 'pr', number: found.pull.number, run: run.id }] : forPr(seen, found.pull.number, run.head_sha);
}

/** A run by hand on main: its own mockup, nothing to do, or null when it took main's shots. */
function forMainDispatch(seen: Seen, run: Run): Target[] | null {
  const number = issueOf(seen, run.id);
  if (number === 'unread') return [];
  if (number === 'none') {
    seen.log(`run ${run.id}: a run by hand that took no shots: nothing to do`);
    return [];
  }
  if (number !== null) return [{ kind: 'issue', number, run: run.id }];
  seen.log(`run ${run.id}: a run by hand on ${seen.main} that is no mockup: main's shots`);
  return null;
}

/** Main's shots of this commit are in: settle whatever waited on them. */
function settleWaiting(seen: Seen, run: Run): Target[] {
  const { repo, main, workflow, api } = seen;
  const short = run.head_sha.slice(0, 7);
  const out: Target[] = [];
  const from = fromSource(posting(api, repo, main).app);
  const pulls = pages(api, `repos/${repo}/pulls?state=open&base=${encodeURIComponent(main)}`) as Pull[];
  for (const pr of pulls) {
    if (pr.head.repo?.full_name !== repo) continue;
    if (waitsOnMain(verdictOn(api, repo, pr.head.sha, from), short)) out.push(...forPr(seen, pr.number, pr.head.sha));
  }
  const mockups = api(
    'GET',
    `repos/${repo}/actions/workflows/${workflow}/runs?event=workflow_dispatch&head_sha=${run.head_sha}&status=completed&per_page=20`,
  ) as { workflow_runs?: Run[] };
  for (const m of mockups.workflow_runs ?? []) {
    // A run by hand that settles is no mockup itself.
    if (m.id !== run.id) out.push(...mockup(seen, m.id));
  }
  return out;
}

/**
 * The reviews an event calls for.
 *
 * @param event mockupIssue: the issue a hand run's shots mock up, from their manifest. null: not a
 *   mockup (on main, main's). 'none': no shots.
 */
export function targets({
  name,
  payload,
  repo,
  main,
  workflow,
  api,
  log,
  mockupIssue,
}: {
  name: string;
  payload: Record<string, unknown>;
  repo: string;
  main: string;
  workflow: string;
  api: Api;
  log: (line: string) => void;
  mockupIssue: (run: number) => number | null | 'none';
}): Target[] {
  const seen: Seen = { name, payload, repo, main, workflow, api, log, mockupIssue };
  // A finished GIF run, description edit or auto-merge toggle re-reviews from the newest screenshot
  // run. Unmoved apps trigger on pull_request_target.
  if (name === 'pull_request_target' || name === 'pull_request') return forPullEvent(seen);
  if (name !== 'workflow_run') throw new Error(`visual-review doesn't run on ${name}`);
  return forWorkflowRun(seen);
}

/**
 * The issue a run's shots mock up, from their manifest. null when not a mockup, 'none' when the run
 * took none.
 */
export function mockupIssue({
  api,
  gh,
  repo,
  run,
}: {
  api: Api;
  gh: (args: string[]) => string;
  repo: string;
  run: number;
}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'mockup-'));
  try {
    const got = downloadShots({ api, gh, repo, runId: run, dir });
    // Expired shots were a mockup's, maybe: say so, rather than "no mockup".
    if (got === 'expired') throw new Error('its shots have expired');
    if (got === 'none') return 'none';
    return parseManifest(JSON.parse(readFileSync(path.join(dir, MANIFEST), 'utf8'))).mockupIssue;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** gh with the job's token (GH_TOKEN), returning what it printed. */
const realGh = (args: string[]) =>
  execFileSync('gh', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 300_000,
  });

export function main(
  env: Record<string, string | undefined>,
  api: Api = ghApi,
  gh: (args: string[]) => string = realGh,
) {
  const s = settings(appConfig('visual-review', appRoot()));
  if (!s) throw new Error('.github/ci.json has no visual-review key');
  const payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? '', 'utf8')) as {
    workflow_run: Parameters<typeof retake>[0]['run'];
  };
  const repo = env.GITHUB_REPOSITORY ?? '';
  const main = env.DEFAULT_BRANCH ?? 'main';
  if (env.GITHUB_EVENT_NAME === 'workflow_run') {
    retake({ run: payload.workflow_run, repo, main, workflow: s.workflow, api, log: console.log });
  }
  const found = targets({
    ...asPullRequest(env.GITHUB_EVENT_NAME ?? '', payload, repo, api),
    repo,
    main,
    workflow: s.workflow,
    api,
    log: console.log,
    mockupIssue: (run) => mockupIssue({ api, gh, repo, run }),
  });
  setOutput('targets', JSON.stringify(found));
  setOutput('any', String(found.length > 0));
  return found;
}

if (isMain(import.meta.url)) {
  main(process.env);
}
