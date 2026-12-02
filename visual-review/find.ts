// Which reviews an event calls for (ci#64), as the matrix the review job
// runs: each a PR's or a mockup's screenshot run (review.ts's Target).
// Every trigger lands here, and none waits on a clock:
//
//   - the screenshot workflow finished:
//       on a PR: that PR's review;
//       a push to main, or a run by hand on main that is no mockup (its
//         shots' manifest names no issue: how a commit that started no
//         push run gets main's shots, review.ts's reference): every open
//         PR whose `Visual changes` waits for, or failed for want of,
//         main's shots of that commit, and every mockup run built on it;
//       a mockup (a run by hand on main whose manifest names its issue):
//         its review;
//   - the GIF bot (pr-gif.yml) finished on a PR, a person edited
//     the description, or auto-merge was turned on or off
//     (pull_request, or pull_request_target in an app not yet moved): the PR's review again, from its newest
//     finished screenshot run, since its pictures or auto-merge changed.
//     An edit that changed only the contents of visual review's own block
//     and slots is the attach job's upload (ci#144) and calls for nothing
//     (ownEdit): otherwise each upload would start a review of its own.
//
// A mockup's target carries its issue's number, read from its shots'
// manifest, so the attach job's concurrency group (keyed on the number) is
// known when the job starts. It runs main's code and reads the event, the
// API and that manifest only.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setOutput } from '../lib/actions.ts';
import { appConfig, appRoot } from '../lib/app.ts';
import { ghApi } from '../lib/comment.ts';
import { newest, pages, statusFrom } from '../lib/github.ts';
import { pullOfRun } from '../lib/run-pr.ts';
import { MANIFEST, parseManifest } from '../visual-shots/shots.ts';
import { outsideOwnBlocks } from './record.ts';
import { settings } from './settings.ts';
import { CONTEXT, waitsOnMain } from './status.ts';
import type { Api } from '../lib/comment.ts';
import type { Target } from './review.ts';

/** The run, as far as this reads it. */
export type Run = {
  id: number;
  event: string;
  head_sha: string;
  head_branch?: string | null;
  path?: string;
  status?: string;
};

/** A PR, as far as this reads it. */
export type Pull = {
  number: number;
  state: string;
  head: { sha: string; repo: { full_name: string } | null };
  base?: { ref: string };
};

/**
 * Downloads a run's visual-shots artifact into `dir`: 'none' when the run
 * has none, 'expired' when it's gone; any other failure throws, never
 * passing for "no shots".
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
  const found = pages(
    api,
    `repos/${repo}/actions/runs/${runId}/artifacts?name=visual-shots`,
    'artifacts',
  ) as { expired: boolean }[];
  if (found.length === 0) return 'none';
  if (found.every((a) => a.expired)) return 'expired';
  gh(['run', 'download', String(runId), '--repo', repo, '--name', 'visual-shots', '--dir', dir]);
  return 'ok';
}

/**
 * Whether a pull_request (or pull_request_target) event is an edit of the description that
 * changed only the contents of visual review's block and slots (record.ts):
 * the attach job's own upload. A retarget, a title edit, a slot added or
 * removed, or any change to the rest still calls for a review.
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
 * The newest finished pull_request run of the screenshot workflow on a
 * commit, or null.
 */
export function latestRun(api: Api, repo: string, workflow: string, sha: string) {
  const got = api(
    'GET',
    `repos/${repo}/actions/workflows/${workflow}/runs?event=pull_request&head_sha=${sha}&status=completed&per_page=10`,
  ) as { workflow_runs?: Run[] };
  return newest(got.workflow_runs ?? [])?.id ?? null;
}

/**
 * The reviews an event calls for.
 *
 * @param event mockupIssue: the issue a run by hand's shots are a mockup for,
 *   from their manifest; null when they're no mockup's (on main, main's),
 *   'none' when it took none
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
  /** The issue a run by hand's shots are a mockup for, or why there's none to review. */
  const issueOf = (run: number): number | null | 'none' | 'unread' => {
    try {
      return mockupIssue(run);
    } catch (error) {
      // One mockup's shots that can't be read fail only that mockup, never
      // the PRs settled by the same push.
      log(
        `::warning::run ${run}: its shots' manifest couldn't be read (${(error as Error).message}): no mockup review`,
      );
      return 'unread';
    }
  };
  const mockup = (run: number) => {
    const number = issueOf(run);
    if (number === 'unread') return [];
    if (number === null || number === 'none') {
      log(`run ${run}: a run by hand that is no mockup: nothing to do`);
      return [];
    }
    return [{ kind: 'issue' as const, number, run }];
  };
  const forPr = (number: number, sha: string) => {
    const run = latestRun(api, repo, workflow, sha);
    if (run === null) {
      log(
        `#${number}: no finished screenshot run on ${sha.slice(0, 7)} yet; its finish starts a review`,
      );
      return [];
    }
    return [{ kind: 'pr' as const, number, run }];
  };

  if (name === 'pull_request_target' || name === 'pull_request') {
    const pr = payload.pull_request as Pull;
    if (pr.state !== 'open' || pr.head.repo?.full_name !== repo || pr.base?.ref !== main) return [];
    if (ownEdit(payload)) {
      log(`#${pr.number}: only visual review's own block changed: nothing to review`);
      return [];
    }
    return forPr(pr.number, pr.head.sha);
  }
  if (name !== 'workflow_run') throw new Error(`visual-review doesn't run on ${name}`);
  const run = payload.workflow_run as Run;
  const ours = (run.path ?? '').endsWith(`/${workflow}`);
  if (run.event === 'pull_request') {
    const found = pullOfRun(run, repo, api);
    if ('why' in found) {
      log(found.why);
      return [];
    }
    // A PR into another branch has no main shots to compare with.
    if (found.pull.base?.ref !== main) return [];
    // Other than the screenshot workflow, only the GIF bot's finished run
    // changes a PR's pictures: the PR's other workflows (the description and
    // revision checks, named PR as the GIF bot is) call for nothing.
    if (!ours && !(run.path ?? '').includes('/pr-gif.yml')) return [];
    return ours
      ? [{ kind: 'pr', number: found.pull.number, run: run.id }]
      : forPr(found.pull.number, run.head_sha);
  }
  if (!ours || run.head_branch !== main) return [];
  if (run.event === 'workflow_dispatch') {
    const number = issueOf(run.id);
    if (number === 'unread') return [];
    if (number === 'none') {
      log(`run ${run.id}: a run by hand that took no shots: nothing to do`);
      return [];
    }
    if (number !== null) return [{ kind: 'issue', number, run: run.id }];
    log(`run ${run.id}: a run by hand on ${main} that is no mockup: main's shots`);
  } else if (run.event !== 'push') return [];

  // Main's shots of this commit are in: settle whatever waited on them.
  const short = run.head_sha.slice(0, 7);
  const out: Target[] = [];
  const pulls = pages(
    api,
    `repos/${repo}/pulls?state=open&base=${encodeURIComponent(main)}`,
  ) as Pull[];
  for (const pr of pulls) {
    if (pr.head.repo?.full_name !== repo) continue;
    if (waitsOnMain(statusFrom(api, repo, pr.head.sha, CONTEXT), short)) {
      out.push(...forPr(pr.number, pr.head.sha));
    }
  }
  const mockups = api(
    'GET',
    `repos/${repo}/actions/workflows/${workflow}/runs?event=workflow_dispatch&head_sha=${run.head_sha}&status=completed&per_page=20`,
  ) as { workflow_runs?: Run[] };
  for (const m of mockups.workflow_runs ?? []) {
    // A run by hand that settles is no mockup itself.
    if (m.id !== run.id) out.push(...mockup(m.id));
  }
  return out;
}

/**
 * The issue a run's shots are a mockup for, from their manifest; null when
 * they're no mockup's, and 'none' when the run took none.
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
  const payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? '', 'utf8'));
  const repo = env.GITHUB_REPOSITORY ?? '';
  const found = targets({
    name: env.GITHUB_EVENT_NAME ?? '',
    payload,
    repo,
    main: env.DEFAULT_BRANCH ?? 'main',
    workflow: s.workflow,
    api,
    log: console.log,
    mockupIssue: (run) => mockupIssue({ api, gh, repo, run }),
  });
  setOutput('targets', JSON.stringify(found));
  setOutput('any', String(found.length > 0));
  return found;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env);
}
