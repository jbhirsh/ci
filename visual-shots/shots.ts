// The screenshot job's side of visual review (ci#64): what it uploads for
// visual-review to compare, and, for a mockup, the patch it builds first.
//
//   node shots.ts collect <out dir>   copies every PNG under the app's
//       `visual-review.folders` into <out dir>, paths kept, with the coverage check's
//       sidecars (`visual-shots/coverage/*.json` and `*.jsonl`), and writes
//       visual-shots.json beside them: the commit the shots are of (a
//       PR's head, its merge commit's second parent), the commit it's built
//       on (main's head, the first parent; for any other run, HEAD), the event,
//       and a mockup's issue
//   node shots.ts mockup              checks MOCKUP_PATCH (base64) and
//       applies it to the checkout: only paths `mockupPaths` allows, never
//       a lockfile, no rename, copy, link or mode change. It needs
//       MOCKUP_ISSUE, and a run on the default branch (GITHUB_REF against
//       DEFAULT_BRANCH), the only mockups visual-review reads. It leaves
//       VISUAL_SHOTS_MOCKUP (the issue) to the job's later steps, through
//       GITHUB_ENV, and collect refuses a job that applied a patch but
//       names no such issue: a run by hand on main whose manifest names no
//       issue is main's reference (visual-review/review.ts), so a mockup's
//       shots must never go up without theirs
//
// Run from the app's checkout. Both read the environment Actions sets
// (GITHUB_EVENT_NAME, GITHUB_REF), and mockup reads MOCKUP_PATCH, MOCKUP_ISSUE
// and DEFAULT_BRANCH, which the workflow passes through env, never spliced
// into a script.
// visual-review checks the manifest again where it reads it, since a PR's
// code writes it.

import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { appConfig, appRoot } from '../lib/app.ts';
import { mockupMayChange, settings } from '../visual-review/settings.ts';
import type { Settings } from '../visual-review/settings.ts';
import { isMain } from '../lib/entry.ts';

/** The manifest's file name, beside the shots. */
export const MANIFEST = 'visual-shots.json';
/** The most a dispatch's inputs hold together, so a patch can't be more. */
export const MAX_PATCH_CHARS = 65_535;
const SHA = /^[0-9a-f]{40}$/;
const EVENTS = ['pull_request', 'push', 'workflow_dispatch'];

export type Manifest = {
  version: 1;
  /** the commit the shots are of */
  sha: string;
  /** for a PR, its merge ref's first parent; else `sha` */
  base: string;
  /** pull_request, push or workflow_dispatch */
  event: string;
  /** a mockup's issue, else null */
  mockupIssue: number | null;
};

/**
 * The manifest, checked where it's read: it comes from an artifact a PR's
 * code wrote.
 */
export function parseManifest(value: unknown): Manifest {
  const m = (
    typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}
  ) as Record<string, unknown>;
  const issue = m.mockupIssue ?? null;
  if (
    m.version !== 1 ||
    typeof m.sha !== 'string' ||
    !SHA.test(m.sha) ||
    typeof m.base !== 'string' ||
    !SHA.test(m.base) ||
    typeof m.event !== 'string' ||
    !EVENTS.includes(m.event) ||
    (issue !== null && !(Number.isInteger(issue) && Number(issue) > 0))
  ) {
    throw new Error(`${MANIFEST} isn't one visual-shots wrote`);
  }
  return {
    version: 1,
    sha: m.sha,
    base: m.base,
    event: m.event,
    mockupIssue: issue as number | null,
  };
}

/**
 * A mockup's issue number from the dispatch input, checked: digits only.
 */
export function mockupIssue(text: string | undefined) {
  if (text === undefined || text === '') return null;
  if (!/^[1-9]\d{0,9}$/.test(text)) throw new Error('mockup_issue must be an issue number');
  return Number(text);
}

/**
 * The patch a mockup dispatch passed, decoded: base64 only, and within a
 * dispatch's size.
 */
export function decodePatch(text: string) {
  const compact = text.replace(/\s+/g, '');
  if (compact.length > MAX_PATCH_CHARS) {
    throw new Error(
      `mockup_patch is ${compact.length} characters; a dispatch holds at most ${MAX_PATCH_CHARS}`,
    );
  }
  if (compact === '' || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 !== 0) {
    throw new Error('mockup_patch must be base64 (git diff --binary | base64 -w0)');
  }
  return Buffer.from(compact, 'base64');
}

/**
 * Why a patch mustn't be applied, or null when it may.
 *
 * @param options `files`: the paths `git apply --numstat -z` lists; `summary`:
 *   `git apply --summary`'s output
 */
export function patchProblem({
  files,
  summary,
  s,
}: {
  files: string[];
  summary: string;
  s: Settings;
}) {
  if (files.length === 0) return 'mockup_patch changes nothing';
  if (/\b(rename|copy) /.test(summary)) return 'mockup_patch renames or copies a file';
  if (/\bmode change\b|\bmode 120000\b|\bmode 100755\b/.test(summary)) {
    return 'mockup_patch changes a mode or adds a link or an executable';
  }
  const refused = files.filter((f) => !mockupMayChange(f, s));
  if (refused.length > 0) {
    return `mockup_patch changes what a mockup may not: ${refused.join(', ')} (visual-review.mockupPaths; never a lockfile)`;
  }
  return null;
}

/**
 * The paths `git apply --numstat -z` lists: `added\tdeleted\tpath\0`, or
 * for a rename `added\tdeleted\t\0old\0new\0` (both kept, so both are
 * checked).
 */
export function numstatFiles(out: string) {
  const parts = out.split('\0');
  const files: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const m = /^(?:-|\d+)\t(?:-|\d+)\t(.*)$/s.exec(parts[i]);
    if (!m) continue;
    if (m[1] === '') files.push(parts[++i], parts[++i]);
    else files.push(m[1]);
  }
  return files.filter((f) => f !== undefined && f !== '');
}

/**
 * Every PNG under the folders, as sorted paths in the checkout. The folders
 * are git-ignored in take mode, so the file system is read, not git.
 *
 * @param root
 * @param folders globs
 */
export function shotsUnder(root: string, folders: string[]) {
  const found = new Set(folders.flatMap((folder) => globSync(`${folder}/**/*.png`, { cwd: root })));
  return [...found].map((f) => f.split(path.sep).join('/')).sort();
}

/**
 * The commit the shots are of, and the one it's built on. A PR's run checks
 * out its merge commit: the PR's head is its second parent, main's head its
 * first. Any other run is of HEAD itself.
 */
export function commitsOf(root: string, event: string) {
  const rev = (r: string) =>
    execFileSync('git', ['rev-parse', r], { cwd: root, encoding: 'utf8' }).trim();
  if (event !== 'pull_request') return { sha: rev('HEAD'), base: rev('HEAD') };
  try {
    return { sha: rev('HEAD^2'), base: rev('HEAD^1') };
  } catch {
    throw new Error(
      "this PR run's checkout has no merge parents: check out with `fetch-depth: 2` before visual-shots",
    );
  }
}

export function main(
  argv: string[],
  env: Record<string, string | undefined>,
  root: string = appRoot(),
) {
  const s = settings(appConfig('visual-review', root));
  if (!s)
    throw new Error('.github/ci.json has no visual-review key: visual-shots has nothing to do');
  const [command, out] = argv;
  if (command === 'collect') {
    if (!out) throw new Error('usage: shots.ts collect <out dir>');
    const files = shotsUnder(root, s.folders);
    for (const file of files) {
      mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
      copyFileSync(path.join(root, file), path.join(out, file));
    }
    // The coverage check's sidecars (visual-coverage/record.ts), beside the shots, paths kept:
    // data a PR's code wrote, read only as data.
    for (const file of globSync('visual-shots/coverage/*.{json,jsonl}', { cwd: root })) {
      mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
      copyFileSync(path.join(root, file), path.join(out, file));
    }
    const event = env.GITHUB_EVENT_NAME ?? '';
    const issue = mockupIssue(env.MOCKUP_ISSUE);
    const patched = env.VISUAL_SHOTS_MOCKUP;
    if (patched && String(issue) !== patched) {
      throw new Error(
        `this job applied a mockup patch for #${patched}, but visual-shots' mockup-issue is ${env.MOCKUP_ISSUE ? `'${env.MOCKUP_ISSUE}'` : 'empty'}: pass it the dispatch's mockup_issue, or visual review would take the mockup's shots for main's`,
      );
    }
    const manifest: Manifest = parseManifest({
      version: 1,
      ...commitsOf(root, event),
      event,
      mockupIssue: issue,
    });
    writeFileSync(path.join(out, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
    return `${files.length} shot(s) collected`;
  }
  if (command === 'mockup') {
    // A mockup's table goes to its issue, and visual-review takes only
    // dispatches on the default branch: anything else would run and post
    // nowhere, so it's refused before the build.
    const issue = mockupIssue(env.MOCKUP_ISSUE);
    if (issue === null) {
      throw new Error("mockup_issue is required: the plan's issue, which the table goes on");
    }
    const defaultBranch = env.DEFAULT_BRANCH ?? '';
    if (!defaultBranch || env.GITHUB_REF !== `refs/heads/${defaultBranch}`) {
      const branch = defaultBranch || 'the default branch';
      throw new Error(
        `a mockup runs by hand on ${branch} only (this run is on ${env.GITHUB_REF || 'no ref'}): visual review takes no other branch's mockup, so run it again on ${branch}`,
      );
    }
    const patch = decodePatch(env.MOCKUP_PATCH ?? '');
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'mockup-')), 'mockup.patch');
    writeFileSync(file, patch);
    const git = (args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
    git(['apply', '--check', file]);
    const problem = patchProblem({
      files: numstatFiles(git(['apply', '--numstat', '-z', file])),
      summary: git(['apply', '--summary', file]),
      s,
    });
    if (problem) throw new Error(problem);
    git(['apply', file]);
    // For collect, in a later step of the job; run outside Actions (a
    // test), nothing follows.
    if (env.GITHUB_ENV) appendFileSync(env.GITHUB_ENV, `VISUAL_SHOTS_MOCKUP=${issue}\n`);
    return 'mockup patch applied';
  }
  throw new Error('usage: shots.ts collect <out dir> | shots.ts mockup');
}

if (isMain(import.meta.url)) {
  console.log(main(process.argv.slice(2), process.env));
}
