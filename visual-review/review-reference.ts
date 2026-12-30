// Which of main's runs, or the branch below's, hold the screenshots a review compares with.

import { mkdtempSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { newest } from '../lib/github.ts';
import { isPrRun } from '../lib/pr-run.ts';
import type { TitledRun } from '../lib/pr-run.ts';
import { parseManifest, MANIFEST } from '../visual-shots/shots.ts';
import type { Manifest } from '../visual-shots/shots.ts';
import { sameAs } from '../visual-shots/same-as.ts';
import type { Settings } from './settings.ts';
import type { Io } from './review-types.ts';

/**
 * Whether `to` is `from` or comes after it on the history GitHub compares.
 */
export function reaches(io: Io, from: string, to: string) {
  const c = io.api('GET', `repos/${io.repo}/compare/${from}...${to}`) as { status?: string };
  return c.status === 'identical' || c.status === 'ahead';
}

/**
 * The tip a stacked PR's shots are built on. GitHub tests a stack's PR on the test merge of the one
 * below. No run is named for that merge: the shots are its second parent's.
 */
export function tipOf(io: Io, base: string) {
  const c = io.api('GET', `repos/${io.repo}/git/commits/${base}`) as { message: string; parents: { sha: string }[] };
  const [onto, head] = c.parents;
  // GitHub's own words for a test merge. A merge someone made in the branch is its tip.
  return onto && head && c.message === `Merge ${head.sha} into ${onto.sha}` ? head.sha : base;
}

/** The shots to compare with, the commit whose run is still taking them, or that there are none. */
type Reference = { ready: string } | { waiting: string } | 'missing';

/**
 * The reference for a stacked PR: the branch tip's screenshots from its newest PR run
 * (lib/pr-run.ts). So only the PR's changes show. Waiting while running; 'missing' without run or
 * expired.
 *
 * @param io
 * @param s
 * @param base branch tip built on
 * @param dir
 */
export function stackedReference(io: Io, s: Settings, base: string, dir: string): Reference {
  const run = newest(
    (
      io.api('GET', `repos/${io.repo}/actions/workflows/${s.workflow}/runs?head_sha=${base}&per_page=20`) as {
        workflow_runs?: ({ id: number; status: string } & TitledRun)[];
      }
    ).workflow_runs?.filter(isPrRun) ?? [],
  );
  if (run?.status !== 'completed') return run ? { waiting: base } : 'missing';
  const into = mkdtempSync(path.join(dir, 'run-'));
  return io.artifact(run.id, into) === 'ok' ? { ready: into } : 'missing';
}

/**
 * Checks the base a PR's run claims: on main, no older than the PR's merge base, else throws.
 *
 * @param io
 * @param base
 * @param head the PR's head, null for mockups
 */
export function checkBase(io: Io, base: string, head: string | null) {
  if (!reaches(io, base, io.main)) {
    throw new Error(`the shots' base ${base.slice(0, 7)} isn't on ${io.main}`);
  }
  if (head === null) return;
  const c = io.api('GET', `repos/${io.repo}/compare/${io.main}...${head}`) as {
    merge_base_commit?: { sha?: string };
  };
  const mergeBase = c.merge_base_commit?.sha;
  if (!mergeBase || !reaches(io, mergeBase, base)) {
    throw new Error(`the shots' base ${base.slice(0, 7)} is older than the PR's merge base`);
  }
}

/**
 * A hand run's shots of the commit: an Actions-token merge (Dependabot's can be) has no push run.
 * REST gives no dispatch inputs, so only the manifest tells mockups apart. It must have succeeded,
 * not been cancelled after its upload.
 */
function handShots(io: Io, runs: readonly { id: number }[], base: string, fresh: () => string) {
  for (const run of [...runs].sort((a, b) => b.id - a.id)) {
    const into = fresh();
    if (io.artifact(run.id, into) !== 'ok') continue;
    let m: Manifest;
    try {
      const raw: unknown = JSON.parse(readFileSync(path.join(into, MANIFEST), 'utf8'));
      // parseManifest reads a missing issue as none: main's shots need it said.
      // (`in` on a non-object throws, which the catch below passes over as well.)
      if (!('mockupIssue' in (raw as object))) {
        throw new Error(`${MANIFEST} doesn't say whether it's a mockup's`);
      }
      m = parseManifest(raw);
    } catch (error) {
      // One run's unreadable shots are passed over, never failing every PR
      // built on the commit.
      io.log(
        `::warning::run ${run.id}: its shots' manifest couldn't be read (${(error as Error).message}): not main's shots`,
      );
      continue;
    }
    if (m.event === 'workflow_dispatch' && m.mockupIssue === null && m.sha === base) return into;
  }
  return undefined;
}

/**
 * Main's shots of the base, downloaded under `dir`, or why not. From main's newest screenshot push
 * run on the base, else its newest successful non-mockup hand run. Else from
 * the commit the base's run names (same-as.ts).
 */
export function reference(io: Io, s: Settings, base: string, dir: string): Reference {
  const runs = (event: string, rest: string) =>
    (
      io.api(
        'GET',
        `repos/${io.repo}/actions/workflows/${s.workflow}/runs?event=${event}&branch=${encodeURIComponent(io.main)}&head_sha=${base}&${rest}`,
      ) as { workflow_runs?: { id: number; status: string }[] }
    ).workflow_runs ?? [];
  const fresh = () => mkdtempSync(path.join(dir, 'run-'));
  const push = newest(runs('push', 'per_page=10'));
  // A push run's conclusion is ignored: shots upload after tests pass, and later report jobs may
  // fail it.
  if (push?.status === 'completed') {
    const into = fresh();
    if (io.artifact(push.id, into) === 'ok') return { ready: into };
  }
  const byHand = handShots(io, runs('workflow_dispatch', 'status=success&per_page=20'), base, fresh);
  if (byHand) return { ready: byHand };
  // No push run ([skip ci], Actions-token merge, no workflow run) and no hand run: nothing will
  // finish. So missing, not waiting.
  if (!push) return 'missing';
  if (push.status !== 'completed') return { waiting: base };
  const same = sameAs(io.api, io.repo, push.id);
  return same ? reference(io, s, same, dir) : 'missing';
}
