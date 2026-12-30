// Cancels main's older screenshot runs that nothing compares against. A PR compares with the main
// commit it was merged onto. Each open PR keeps main's tip at its PR runs that take or start
// screenshots. It also keeps the base of GitHub's current test merge commit, which can be older.
// Mockup runs' commits are kept too, and any a kept one shares.
//
//   node supersede.ts   (in a push to main's job; env: GITHUB_REPOSITORY, GITHUB_REF_NAME,
//                        GITHUB_RUN_ID, GH_TOKEN with actions: write; reuse.ts's
//                        VISUAL_SHOTS_SAME_AS)

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { appConfig, appRoot } from '../lib/app.ts';
import { ghApi, statusOf } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { pages } from '../lib/github.ts';
import { dispatchedPr } from '../lib/pr-run.ts';
import { settings } from '../visual-review/settings.ts';
import { sameAs } from './same-as.ts';
import type { Api } from '../lib/comment.ts';
import { must } from '../lib/must.ts';

/**
 * How long after a push GitHub may still merge a PR onto the tip before it. So the tip this long
 * before a PR's run is kept as well. Nothing waits for it.
 */
const MARGIN_MS = 120_000;

type Run = {
  id: number;
  event: string;
  status: string;
  head_sha: string;
  created_at: string;
  /** the workflow's file, from the root */
  path?: string;
  display_title?: string | null;
};
type Pull = { number: number; head: { sha: string }; merge_commit_sha?: string | null };

/** The app's workflow files whose `pull_request` runs take or start screenshots. */
export function shooters(root: string, workflow: string): Set<string> {
  const folder = '.github/workflows';
  const starts = readdirSync(path.join(root, folder)).filter((file) =>
    readFileSync(path.join(root, folder, file), 'utf8').includes('jbhirsh/ci/visual-shots/start@'),
  );
  return new Set([workflow, ...starts].map((file) => `${folder}/${file}`));
}

type Runs = { counted: ReadonlySet<string>; tipAt: (time: number) => string | undefined };

/** The commits of main an open PR's runs may still be compared against. */
function pullNeeds(api: Api, repo: string, pull: Pull, { counted, tipAt }: Runs) {
  const keep: string[] = [];
  // A run no push started takes the merge commit GitHub already has, built before main moved.
  if (pull.merge_commit_sha) {
    const merge = api('GET', `repos/${repo}/commits/${pull.merge_commit_sha}`) as { parents: { sha: string }[] };
    keep.push(must(merge.parents[0]).sha);
  }
  const runs = pages(api, `repos/${repo}/actions/runs?head_sha=${pull.head.sha}&event=pull_request`, 'workflow_runs');
  for (const run of runs as Run[]) {
    if (!counted.has(run.path ?? '')) continue;
    const at = Date.parse(run.created_at);
    for (const sha of [tipAt(at), tipAt(at - MARGIN_MS)]) if (sha) keep.push(sha);
  }
  return keep;
}

/**
 * The commits of main that something may still compare against, each with who.
 *
 * @param api GitHub's REST API
 * @param repo owner and name
 * @param workflow the screenshot workflow
 * @param counted workflows that take screenshots
 * @param pushes main's screenshot runs
 */
export function needed(
  api: Api,
  repo: string,
  workflow: string,
  counted: ReadonlySet<string>,
  pushes: readonly Run[],
): Map<string, string> {
  const tips = pushes
    .map((run) => ({ sha: run.head_sha, at: Date.parse(run.created_at) }))
    .toSorted((a, b) => a.at - b.at);
  const tipAt = (time: number) => tips.findLast((tip) => tip.at <= time)?.sha;
  const keep = new Map<string, string>();
  for (const pull of pages(api, `repos/${repo}/pulls?state=open`) as Pull[]) {
    for (const sha of pullNeeds(api, repo, pull, { counted, tipAt })) keep.set(sha, `#${pull.number}`);
  }
  const dispatched = api('GET', `repos/${repo}/actions/workflows/${workflow}/runs?event=workflow_dispatch&per_page=30`);
  for (const run of (dispatched as { workflow_runs: Run[] }).workflow_runs) {
    if (dispatchedPr(run) === null) keep.set(run.head_sha, `mockup run ${run.id}`);
  }
  return keep;
}

/**
 * Adds the commits whose pictures the kept ones share. A run still going may not have said yet, so
 * the tip before it is kept too. Had it chosen to take its own, it would have cancelled that one.
 */
function keepShared(api: Api, repo: string, keep: Map<string, string>, pushes: readonly Run[], current: number): void {
  // A Map's loop also visits what is added on the way.
  for (const [sha, who] of keep) {
    // GitHub lists the newest first.
    const i = pushes.findIndex((run) => run.head_sha === sha);
    const run = pushes[i];
    if (!run || run.id === current) continue;
    const next = sameAs(api, repo, run.id) ?? (run.status === 'completed' ? undefined : pushes[i + 1]?.head_sha);
    if (next && !keep.has(next)) keep.set(next, who);
  }
}

/**
 * Cancels each older unfinished main run that nothing needs, saying what was done as it goes. One
 * that can't be cancelled doesn't stop the rest.
 */
export function supersede(
  env: Record<string, string | undefined>,
  api: Api,
  root: string,
  say: (line: string) => void,
): void {
  const workflow = settings(appConfig('visual-review', root))?.workflow;
  const { GITHUB_REPOSITORY: repo, GITHUB_REF_NAME: branch, GITHUB_RUN_ID: current } = env;
  if (!workflow || !repo || !branch || !current) return;
  const listed = api(
    'GET',
    `repos/${repo}/actions/workflows/${workflow}/runs?event=push&branch=${encodeURIComponent(branch)}&per_page=50`,
  ) as { workflow_runs: Run[] };
  const older = listed.workflow_runs.filter((run) => run.status !== 'completed' && run.id < Number(current));
  if (older.length === 0) {
    say('No older run to cancel.');
    return;
  }
  const keep = needed(api, repo, workflow, shooters(root, workflow), listed.workflow_runs);
  if (env.VISUAL_SHOTS_SAME_AS) keep.set(env.VISUAL_SHOTS_SAME_AS, 'this merge');
  keepShared(api, repo, keep, listed.workflow_runs, Number(current));
  for (const run of older) {
    const name = `run ${run.id} (${run.head_sha.slice(0, 7)})`;
    const who = keep.get(run.head_sha);
    if (who) {
      say(`Kept ${name}: ${who} may compare against it.`);
      continue;
    }
    try {
      api('POST', `repos/${repo}/actions/runs/${run.id}/cancel`);
      say(`Cancelled ${name}: no open PR compares against it.`);
    } catch (error) {
      say(`::notice::visual-shots/supersede: ${name} wasn't cancelled: ${why(error)}`);
    }
  }
}

function why(error: unknown): string {
  return statusOf(error) === 403 ? 'the job needs `actions: write` to cancel older runs' : (error as Error).message;
}

/** The step: cancels what it can, and says what it did. Never fails the job. */
export function main(env: Record<string, string | undefined>, root: string, api: Api = ghApi): void {
  try {
    supersede(env, api, root, (line) => console.log(line));
  } catch (error) {
    console.log(`::notice::visual-shots/supersede: ${why(error)}`);
  }
}

if (isMain(import.meta.url)) main(process.env, appRoot());
