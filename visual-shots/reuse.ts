// Main's screenshots without taking them again. A push to main can often
// reuse a finished run's shots, as its screens can't differ:
//
//   - a run of the merged PR that shot these very files: its manifest names
//     the same git tree, so main hadn't moved since;
//   - else the run on the previous tip of main, when the push changes no file
//     a screen is built from (ui-scope's rule) and nothing under scripts/.
//
// It puts the shots where the tests would have written them and says so
// (output `reused`), so the job uploads them as this commit's. It waits for
// nothing: with no finished run to take from, the shots are taken as before.
// A PR's run holds what its own code wrote. That code is what merged, so it
// is trusted as far as main's run of it would be. A change to jbhirsh/ci
// that redraws screens shows up at the next push that takes them.
//
//   node reuse.ts   (from the app's checkout, with its history; env:
//                    GITHUB_REPOSITORY, BEFORE, GH_TOKEN)

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setOutput } from '../lib/actions.ts';
import { appConfig, appRoot } from '../lib/app.ts';
import { ghApi } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { touchesUi } from '../ui-scope/scope.ts';
import { settings } from '../visual-review/settings.ts';
import { MANIFEST, parseManifest, take } from './shots.ts';
import type { Api } from '../lib/comment.ts';

/** Downloads a run's visual-shots artifact into a folder, throwing when it can't. */
export type Download = (runId: number, dir: string) => void;

type Run = { id: number; event: string; head_repository?: { full_name?: string } | null };

type Deps = { api: Api; download: Download; git: (args: string[]) => string };

type Exec = (cmd: string, args: string[]) => string;

/**
 * Takes a finished run's shots when this commit's can't differ from them.
 *
 * @returns where they came from, or null when they must be taken
 */
export function reuse(env: Record<string, string | undefined>, deps: Deps, root: string): string | null {
  const s = settings(appConfig('visual-review', root));
  const repo = env.GITHUB_REPOSITORY ?? '';
  const before = env.BEFORE ?? '';
  if (!s || !repo) return null;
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
    /** Takes a run's shots if its manifest passes `wanted`. */
    const from = (run: Run, wanted: (m: ReturnType<typeof parseManifest>) => boolean) => {
      const dir = path.join(work, String(run.id));
      try {
        deps.download(run.id, dir);
        const manifest = parseManifest(JSON.parse(readFileSync(path.join(dir, MANIFEST), 'utf8')));
        return manifest.mockupIssue === null && wanted(manifest) && take(dir, root, s) > 0;
      } catch (error) {
        console.log(`run ${run.id}'s shots weren't read: ${(error as Error).message}`);
        return false;
      }
    };
    const pulls = deps.api('GET', `repos/${repo}/commits/${sha}/pulls`) as { head?: { sha?: string } }[];
    for (const pull of pulls) {
      for (const run of passed(`head_sha=${pull.head?.sha ?? ''}`)) {
        if (run.event !== 'push' && from(run, (m) => m.tree === tree)) {
          return `run ${run.id}, which shot these same files`;
        }
      }
    }
    if (!/^[0-9a-f]{40}$/.test(before)) return null;
    let changed: string[];
    try {
      changed = deps.git(['diff', '--name-only', '--no-renames', before, sha]).split('\n').filter(Boolean);
    } catch {
      return null;
    }
    // An app's browser tests may import from scripts/, and no PR run vouches here.
    if (touchesUi(changed) || changed.some((file) => file.startsWith('scripts/'))) return null;
    for (const run of passed(`head_sha=${before}&event=push`)) {
      if (from(run, (m) => m.sha === before)) return `run ${run.id}: this push changes no screen`;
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
  let found: string | null = null;
  try {
    const repo = env.GITHUB_REPOSITORY ?? '';
    found = reuse(
      env,
      {
        api,
        git: (args) => exec('git', args),
        download: (id, dir) =>
          void exec('gh', ['run', 'download', String(id), '--repo', repo, '--name', 'visual-shots', '--dir', dir]),
      },
      root,
    );
  } catch (error) {
    // Taking the shots is always right, so no failure here may stop it.
    console.log(`::warning::visual-shots/reuse: ${(error as Error).message}`);
  }
  console.log(found ? `Reusing the shots of ${found}.` : 'No run to reuse: the shots are taken.');
  setOutput('reused', String(found !== null));
}

if (isMain(import.meta.url)) main(process.env, appRoot());
