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

/**
 * Takes a finished run's shots when this commit's can't differ from them.
 *
 * @returns what stands in for them, or null when they must be taken
 */
export function reuse(env: Record<string, string | undefined>, deps: Deps, root: string): Found | null {
  const s = settings(appConfig('visual-review', root));
  const repo = env.GITHUB_REPOSITORY ?? '';
  const before = env.BEFORE ?? '';
  if (!s || !repo) return null;
  const weekAgo = deps.now - 7 * 24 * 60 * 60 * 1000;
  const sha = deps.git(['rev-parse', 'HEAD']).trim();
  const tree = deps.git(['rev-parse', 'HEAD^{tree}']).trim();
  const passed = (query: string) =>
    (
      deps.api('GET', `repos/${repo}/actions/workflows/${s.workflow}/runs?status=success&per_page=10&${query}`) as {
        workflow_runs?: Run[];
      }
    ).workflow_runs?.filter((run) => run.head_repository?.full_name === repo) ?? [];
  const work = mkdtempSync(path.join(tmpdir(), 'reuse-shots-'));
  try {
    /** Takes a run's shots if its manifest passes `wanted`. Answers when they were taken and on what, or null. */
    const from = (run: Run, wanted: (m: ReturnType<typeof parseManifest>) => boolean) => {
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
    };
    if (env.PICTURES_OF) {
      const run = deps.api('GET', `repos/${repo}/actions/runs/${Number(env.PICTURES_OF)}`) as Run;
      if (dispatchedPr(run) !== Number(env.PR)) return null;
      const got = from(run, (m) => m.sha === run.head_sha);
      return got && { why: `run ${run.id}: nothing pushed since changes a screen`, ...got };
    }
    const pulls = deps.api('GET', `repos/${repo}/commits/${sha}/pulls`) as { head?: { sha?: string } }[];
    for (const pull of pulls) {
      for (const run of passed(`head_sha=${pull.head?.sha ?? ''}`)) {
        if (run.event === 'push') continue;
        const got = from(run, (m) => m.tree === tree);
        if (got) return { why: `run ${run.id}, which shot these same files`, taken: got.taken };
      }
    }
    if (!/^[0-9a-f]{40}$/.test(before)) return null;
    let changed: string[];
    try {
      changed = deps.git(['diff', '--name-only', '--no-renames', before, sha]).split('\n').filter(Boolean);
    } catch {
      return null;
    }
    const shot = { workflow: `.github/workflows/${s.workflow}`, shots: true };
    const at = (commit: string, file: string) => () => deps.git(['show', `${commit}:${file}`]);
    const same = (file: string) => leavesScreens(file, shot) || sameScreens(file, at(before, file), at(sha, file));
    // No file at all is no proof.
    if (changed.length === 0 || !changed.every(same)) return null;
    // An app's browser tests may import from scripts/, and no PR run vouches here.
    if (changed.some((file) => file.startsWith('scripts/'))) {
      const files = deps.git(['ls-files']).split('\n');
      const screens = files.filter((file) => !leavesScreens(file, shot));
      const used = scriptsUsed(files, screens, (file) => readFileSync(path.join(root, file), 'utf8'));
      if (changed.some((file) => used.has(file))) return null;
    }
    // Back through merges that took none of their own, to the one whose pictures these are.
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
      const got = from(run, (m) => m.sha === tip);
      if (got) return { why: which, taken: got.taken };
      at = sameAs(deps.api, repo, run.id);
    }
    return null;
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
