// Finds a PR's earlier screenshot run whose pictures stand for a new push. No file that can change a
// screen may differ between their commits. The whole push is judged, never one screen, as every
// screen shares the app's styles.
//
// It prints `keep` for a run still going, or `from` for a finished one, then its id and commit. When
// it prints nothing, the pictures are taken.
//
//   node earlier.ts   (visual-shots/start; env: REPO, WORKFLOW, BRANCH, BASE, PR, HEAD, GH_TOKEN)

import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type ts from 'typescript';
import { readable } from '../comment-only/code.ts';
import { gitIn, onlyComments, typescriptFor } from '../comment-only/git.ts';
import { ghApi } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { dispatchedPr } from '../lib/pr-run.ts';
import { leavesScreens } from '../ui-scope/scope.ts';
import { sameScreens } from '../ui-scope/settings.ts';
import type { Api } from '../lib/comment.ts';

type Run = { id: number; event: string; status: string; head_sha: string; display_title?: string | null };

/** The dispatch input that names the run to reuse. A branch whose workflow lacks it can't reuse one. */
export const PICTURES_OF = 'pictures_of';

/** What comparing two commits of a PR needs. */
export type Compare = {
  api: Api;
  repo: string;
  /** the screenshot workflow's file name */
  workflow: string;
  /** the branch the PR merges into */
  base: string;
  /** git in a repository whose `origin` holds both commits */
  git: (args: string[]) => string;
  typescript: () => typeof ts | null;
};

/** Whether two commits of a PR show the same screens, so one's pictures are the other's. */
export function samePictures(from: string, to: string, c: Compare): boolean {
  // Visual review refuses pictures built on a main older than the PR's own.
  const leftAt = (sha: string) =>
    (
      c.api('GET', `repos/${c.repo}/compare/${encodeURIComponent(c.base)}...${sha}`) as {
        merge_base_commit: { sha: string };
      }
    ).merge_base_commit.sha;
  if (leftAt(from) !== leftAt(to)) return false;
  c.git(['fetch', '-q', '--depth=1', '--filter=blob:none', 'origin', from, to]);
  const workflow = `.github/workflows/${c.workflow}`;
  const at = (sha: string, file: string) => () => c.git(['show', `${sha}:${file}`]);
  if (!at(to, workflow)().includes(` ${PICTURES_OF}:`)) return false;
  const changed = c.git(['diff', '--name-only', '--no-renames', '-z', from, to]).split('\0').filter(Boolean);
  const left = changed.filter(
    (file) =>
      // A browser test may import a script, which leavesScreens passes over.
      (file.startsWith('scripts/') || !leavesScreens(file, { workflow, shots: true })) &&
      !sameScreens(file, at(from, file), at(to, file)),
  );
  if (left.length === 0) return true;
  if (!left.every((file) => readable(file))) return false;
  const typescript = c.typescript();
  return left.every((file) => onlyComments(c.git, typescript, from, to, file));
}

/** The earlier run to keep going or to reuse, or null when the pictures must be taken. */
export function earlier(
  { pr, head, branch }: { pr: number; head: string; branch: string },
  c: Compare,
): { how: 'keep' | 'from'; id: number; sha: string } | null {
  const { workflow_runs: listed } = c.api(
    'GET',
    `repos/${c.repo}/actions/workflows/${c.workflow}/runs?event=workflow_dispatch&branch=${encodeURIComponent(branch)}&per_page=50`,
  ) as { workflow_runs: Run[] };
  const runs = listed.filter((run) => dispatchedPr(run) === pr).sort((a, b) => b.id - a.id);
  const get = (route: string) => c.api('GET', `repos/${c.repo}/actions/runs/${route}`);
  const shot = (id: number) =>
    (get(`${id}/artifacts?name=visual-shots`) as { artifacts: { expired: boolean }[] }).artifacts.some(
      (a) => !a.expired,
    );
  // A run whose end may already have been passed on would leave the new commit waiting (pass-on.ts). That
  // is one with its pictures up, or with a failed job.
  const ending = (id: number) =>
    shot(id) ||
    (get(`${id}/jobs?per_page=100`) as { jobs: { conclusion: string | null }[] }).jobs.some(
      (job) => job.conclusion === 'failure',
    );
  const going = runs.find((run) => run.status !== 'completed');
  // One on the same commit is replaced: it may be of the wrong merge (status/action.yml).
  if (going && going.head_sha !== head && !ending(going.id) && samePictures(going.head_sha, head, c)) {
    return { how: 'keep', id: going.id, sha: going.head_sha };
  }
  // The newest few: each costs a fetch.
  for (const { id, head_sha: sha } of runs.slice(0, 5)) {
    if (shot(id) && samePictures(sha, head, c)) {
      return { how: 'from', id, sha };
    }
  }
  return null;
}

/** Installs this repo's TypeScript, which tells a comment from code, and loads it. */
export function installed(run = execFileSync): typeof ts | null {
  const prefix = path.join(import.meta.dirname, '..');
  run('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', prefix], {
    stdio: 'ignore',
  });
  return typescriptFor();
}

/** Git in an empty repository that fetches from the app's. It sends no token: the apps are public. */
export function emptyClone(url: string) {
  const git = gitIn(mkdtempSync(path.join(tmpdir(), 'earlier-')));
  git(['init', '-q']);
  git(['remote', 'add', 'origin', url]);
  return git;
}

/** What samePictures needs, from a job's environment. */
export function compareIn(
  env: Record<string, string | undefined>,
  api: Api,
  base: string,
  clone = emptyClone,
): Compare {
  const { REPO: repo = '', WORKFLOW: workflow = '', GITHUB_SERVER_URL: server = 'https://github.com' } = env;
  return { api, repo, workflow, base, git: clone(`${server}/${repo}`), typescript: () => installed() };
}

/**
 * The step: the line to act on, or nothing. Never throws, as taking the pictures is always right. A job
 * run again takes them again.
 */
export function main(
  env: Record<string, string | undefined>,
  api: Api = ghApi,
  compare: (env: Record<string, string | undefined>, api: Api, base: string) => Compare = compareIn,
): string {
  if (Number(env.GITHUB_RUN_ATTEMPT) > 1) return '';
  try {
    const { HEAD: head = '', BRANCH: branch = '', BASE: base = '' } = env;
    const found = earlier({ pr: Number(env.PR), head, branch }, compare(env, api, base));
    return found ? `${found.how} ${found.id} ${found.sha}` : '';
  } catch (error) {
    // stdout is the answer
    console.error(`::notice::visual-shots/earlier: ${(error as Error).message}`);
    return '';
  }
}

if (isMain(import.meta.url)) console.log(main(process.env));
