// Reuses screenshots on a push whose screens can't differ. Output `reused` says so.
//
// - Main takes the merged PR's run of the same git tree. Else, when no screen changed, the previous
//   tip's. While that run is going, it names the tip (same-as.ts).
// - A PR's run takes the earlier run it was given (earlier.ts).
//
// Never over a week old: GitHub's machines shift a few pixels with time.
//
//   node reuse.ts   (from the checkout; env: GITHUB_REPOSITORY, GH_TOKEN, and BEFORE, or PR and
//                    PICTURES_OF)

import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setOutput } from '../lib/actions.ts';
import { appConfig, appRoot } from '../lib/app.ts';
import { ghApi } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { newest } from '../lib/github.ts';
import { dispatchedPr } from '../lib/pr-run.ts';
import { leavesScreens } from '../ui-scope/scope.ts';
import { sameScreens } from '../ui-scope/settings.ts';
import { settings } from '../visual-review/settings.ts';
import { sameAs } from './same-as.ts';
import { scriptsUsed } from './scripts.ts';
import { MANIFEST, parseManifest, take } from './shots.ts';
import type { Api } from '../lib/comment.ts';

/** Downloads a run's visual-shots artifact into a folder, throwing when it can't. */
export type Download = (runId: number, dir: string) => void;

type Run = {
  id: number;
  event: string;
  status?: string;
  head_sha?: string;
  display_title?: string | null;
  head_repository?: { full_name?: string } | null;
};

type Deps = { api: Api; download: Download; git: (args: string[]) => string; now: number };

/** What stands in for this commit's own shots. */
export type Found = {
  why: string;
  /** when the shots now in the checkout were taken, in epoch milliseconds */
  taken?: number;
  /** for a PR's earlier run, the main its shots are built on */
  base?: string;
  /** the commit whose shots these are, still being taken */
  sameAs?: string;
};

type Exec = (cmd: string, args: string[]) => string;

type Settings = NonNullable<ReturnType<typeof settings>>;

/** One commit's search for shots that stand in for its own. */
type Search = { deps: Deps; s: Settings; root: string; repo: string; work: string; weekAgo: number };

/** Takes a run's shots if its manifest passes `wanted`. Answers when they were taken and on what, or null. */
function from(
  { deps, s, root, work, weekAgo }: Search,
  run: Run,
  wanted: (m: ReturnType<typeof parseManifest>) => boolean,
) {
  const dir = path.join(work, String(run.id));
  try {
    deps.download(run.id, dir);
    const manifest = parseManifest(JSON.parse(readFileSync(path.join(dir, MANIFEST), 'utf8')));
    // A manifest from before `taken` says nothing: its shots count as new.
    const taken = manifest.taken ?? deps.now;
    if (manifest.mockupIssue !== null || !wanted(manifest) || taken < weekAgo) return null;
    return take(dir, root, s) > 0 ? { taken, base: manifest.base } : null;
  } catch (error) {
    console.log(`run ${run.id}'s shots weren't read: ${(error as Error).message}`);
    return null;
  }
}

/** The shots of the PR's earlier run it was dispatched for. */
function ofRun(search: Search, id: number, pr: number): Found | null {
  const run = search.deps.api('GET', `repos/${search.repo}/actions/runs/${id}`) as Run;
  if (dispatchedPr(run) !== pr) return null;
  const got = from(search, run, (m) => m.sha === run.head_sha);
  return got && { why: `run ${run.id}: nothing pushed since changes a screen`, ...got };
}

/** A PR's finished run that shot the same files as this commit. */
function ofSameFiles(search: Search, sha: string, tree: string): Found | null {
  const { deps, s, repo } = search;
  const passed = (query: string) =>
    (
      deps.api('GET', `repos/${repo}/actions/workflows/${s.workflow}/runs?status=success&per_page=10&${query}`) as {
        workflow_runs?: Run[];
      }
    ).workflow_runs?.filter((run) => run.head_repository?.full_name === repo) ?? [];
  const pulls = deps.api('GET', `repos/${repo}/commits/${sha}/pulls`) as { head?: { sha?: string } }[];
  for (const pull of pulls) {
    for (const run of passed(`head_sha=${pull.head?.sha ?? ''}`)) {
      if (run.event === 'push') continue;
      const got = from(search, run, (m) => m.tree === tree);
      if (got) return { why: `run ${run.id}, which shot these same files`, taken: got.taken };
    }
  }
  return null;
}

/** Whether nothing between the two commits changes a screen. */
function changesNoScreen({ deps, s, root }: Search, before: string, sha: string) {
  let changed: string[];
  try {
    changed = deps.git(['diff', '--name-only', '--no-renames', before, sha]).split('\n').filter(Boolean);
  } catch {
    return false;
  }
  const shot = { workflow: `.github/workflows/${s.workflow}`, shots: true };
  const at = (commit: string, file: string) => () => deps.git(['show', `${commit}:${file}`]);
  const same = (file: string) => leavesScreens(file, shot) || sameScreens(file, at(before, file), at(sha, file));
  // No file at all is no proof.
  if (changed.length === 0 || !changed.every(same)) return false;
  // An app's browser tests may import from scripts/, and no PR run vouches here.
  if (!changed.some((file) => file.startsWith('scripts/'))) return true;
  const files = deps.git(['ls-files']).split('\n');
  const screens = files.filter((file) => !leavesScreens(file, shot));
  const used = scriptsUsed(files, screens, (file) => readFileSync(path.join(root, file), 'utf8'));
  return !changed.some((file) => used.has(file));
}

/** Back through merges that took none of their own, to the one whose pictures these are. */
function ofEarlierPush(search: Search, before: string): Found | null {
  const { deps, s, repo } = search;
  for (let at: string | null = before; at;) {
    const tip = at;
    const { workflow_runs: runs = [] } = deps.api(
      'GET',
      `repos/${repo}/actions/workflows/${s.workflow}/runs?event=push&head_sha=${tip}&per_page=10`,
    ) as { workflow_runs?: Run[] };
    const run = newest(runs);
    if (!run) return null;
    const which = `run ${run.id}: this push changes no screen`;
    if (run.status !== 'completed') return { why: which, sameAs: tip };
    const got = from(search, run, (m) => m.sha === tip);
    if (got) return { why: which, taken: got.taken };
    at = sameAs(deps.api, repo, run.id);
  }
  return null;
}

function search(env: Record<string, string | undefined>, found: Search, sha: string, tree: string): Found | null {
  if (env.PICTURES_OF) return ofRun(found, Number(env.PICTURES_OF), Number(env.PR));
  const same = ofSameFiles(found, sha, tree);
  if (same) return same;
  const before = env.BEFORE ?? '';
  if (!/^[0-9a-f]{40}$/.test(before) || !changesNoScreen(found, before, sha)) return null;
  return ofEarlierPush(found, before);
}

/**
 * Takes a finished run's shots when this commit's can't differ from them.
 *
 * @returns what stands in for them, or null when they must be taken
 */
export function reuse(env: Record<string, string | undefined>, deps: Deps, root: string): Found | null {
  const s = settings(appConfig('visual-review', root));
  const repo = env.GITHUB_REPOSITORY ?? '';
  if (!s || !repo) return null;
  const weekAgo = deps.now - 7 * 24 * 60 * 60 * 1000;
  const sha = deps.git(['rev-parse', 'HEAD']).trim();
  const tree = deps.git(['rev-parse', 'HEAD^{tree}']).trim();
  const work = mkdtempSync(path.join(tmpdir(), 'reuse-shots-'));
  try {
    return search(env, { deps, s, root, repo, work, weekAgo }, sha, tree);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Runs a command in `root` and answers what it printed, throwing when it fails. */
export function commandIn(root: string): Exec {
  return (cmd, args) =>
    execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
}

/** The step: reuses a run's shots when it can, and says so in the output `reused`. Never throws. */
export function main(
  env: Record<string, string | undefined>,
  root: string,
  exec: Exec = commandIn(root),
  api: Api = ghApi,
): void {
  let found: Found | null = null;
  try {
    const repo = env.GITHUB_REPOSITORY ?? '';
    found = reuse(
      env,
      {
        api,
        now: Date.now(),
        git: (args) => exec('git', args),
        download: (id, dir) =>
          void exec('gh', ['run', 'download', String(id), '--repo', repo, '--name', 'visual-shots', '--dir', dir]),
      },
      root,
    );
    // visual-shots, the job's next step, uploads by these.
    if (found && env.GITHUB_ENV) {
      const line = found.sameAs ? `VISUAL_SHOTS_SAME_AS=${found.sameAs}` : `VISUAL_SHOTS_TAKEN=${found.taken}`;
      const base = found.base ? `VISUAL_SHOTS_BASE=${found.base}\n` : '';
      appendFileSync(env.GITHUB_ENV, `${line}\n${base}`);
    }
  } catch (error) {
    // Taking the shots is always right, so no failure here may stop it.
    console.log(`::warning::visual-shots/reuse: ${(error as Error).message}`);
  }
  // The job stays green either way, so a run that reuses nothing says so on its page.
  console.log(
    found ? `Reusing the shots of ${found.why}.` : '::notice title=Nothing to reuse::The screenshots are taken again.',
  );
  setOutput('reused', String(found !== null));
}

if (isMain(import.meta.url)) main(process.env, appRoot());
