// The screenshot job's side of visual review (ci#64): what it uploads to compare, and the mockup
// patch it builds.
//
//     node shots.ts collect <out dir>   PNGs, sidecars and visual-shots.json
//     node shots.ts mockup              checks and applies MOCKUP_PATCH (base64)
//     node shots.ts part <out dir> <n>   one shard's shots
//     node shots.ts join <parts dir> <count>   merges the shards
//
// `join` needs every part and copies only shots and sidecars. The run's own code writes parts and
// the manifest, so visual-review rechecks.

import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { summary } from '../lib/actions.ts';
import { appConfig, appRoot } from '../lib/app.ts';
import { mockupMayChange, settings } from '../visual-review/settings.ts';
import type { Settings } from '../visual-review/settings.ts';
import { isMain } from '../lib/entry.ts';
import { linesOf, LIST } from '../visual-review/layout-lint/passed.ts';
import { must } from '../lib/must.ts';

/** The manifest's file name, beside the shots. */
export const MANIFEST = 'visual-shots.json';
/** Where a part keeps what isn't a shot: its mockup's issue. */
export const PARTS = 'visual-shots-parts';
/**
 * The coverage check's sidecars (visual-coverage/record.ts) and the layout lint's record
 * (layout-lint/passed.ts). Both are data a PR's code wrote.
 */
const SIDECARS = 'visual-shots/{coverage/*.{json,jsonl},layout-passed/*.txt}';
/** The most a dispatch's inputs hold together, so a patch can't be more. */
export const MAX_PATCH_CHARS = 65_535;
const SHA = /^[0-9a-f]{40}$/;
const EVENTS = ['pull_request', 'push', 'workflow_dispatch'];

/**
 * collect takes `visual-review.folders`, coverage JSON and the layout lint's record. The manifest has
 * the commit (PR head: merge's second parent), base, event and mockup issue.
 */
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
  /** the checked-out files' git tree, which reuse.ts matches main's against */
  tree?: string;
  /** when the shots were taken, in epoch milliseconds, whichever run took them */
  taken?: number;
};

/**
 * The manifest, checked where it's read: it comes from an artifact a PR's
 * code wrote.
 */
export function parseManifest(value: unknown): Manifest {
  const m = (typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}) as Record<
    string,
    unknown
  >;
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
    ...(typeof m.tree === 'string' && SHA.test(m.tree) ? { tree: m.tree } : {}),
    ...(Number.isSafeInteger(m.taken) ? { taken: m.taken as number } : {}),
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
    throw new Error(`mockup_patch is ${compact.length} characters; a dispatch holds at most ${MAX_PATCH_CHARS}`);
  }
  if (compact === '' || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 !== 0) {
    throw new Error('mockup_patch must be base64 (git diff --binary | base64 -w0)');
  }
  return Buffer.from(compact, 'base64');
}

/**
 * Why a patch mustn't be applied, or null when it may. A mockup touches only `mockupPaths`: no
 * lockfile, rename, copy, link or mode change.
 *
 * @param options `files`: the paths `git apply --numstat -z` lists; `summary`:
 *   `git apply --summary`'s output
 */
export function patchProblem({ files, summary, s }: { files: string[]; summary: string; s: Settings }) {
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
    const m = /^(?:-|\d+)\t(?:-|\d+)\t(.*)$/s.exec(must(parts[i]));
    if (!m) continue;
    if (m[1] === '') files.push(parts[++i] ?? '', parts[++i] ?? '');
    else files.push(must(m[1]));
  }
  return files.filter((f) => f !== '');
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
  const rev = (r: string) => execFileSync('git', ['rev-parse', r], { cwd: root, encoding: 'utf8' }).trim();
  if (event !== 'pull_request') return { sha: rev('HEAD'), base: rev('HEAD') };
  try {
    return { sha: rev('HEAD^2'), base: rev('HEAD^1') };
  } catch {
    throw new Error("this PR run's checkout has no merge parents: check out with `fetch-depth: 2` before visual-shots");
  }
}

/** Copies `from` to `to`, making its folder. */
function copy(from: string, to: string) {
  mkdirSync(path.dirname(to), { recursive: true });
  copyFileSync(from, to);
}

/** Puts the layout lint's counts in the job summary. Writes its list to `out`, for main's runs. */
function layoutList(root: string, out: string | undefined) {
  const lines = globSync('visual-shots/layout-passed/*.txt', { cwd: root }).flatMap((file) =>
    linesOf(readFileSync(path.join(root, file), 'utf8')),
  );
  // no `out` is visual-coverage's own collect, which would count the same screens twice
  if (!out || lines.length === 0) return;
  const skipped = lines.filter((line) => line.startsWith('skipped ')).length;
  summary(`Layout lint: ${lines.length - skipped} screen(s) passed the lint, ${skipped} skipped as unchanged.`);
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, LIST), `${lines.join('\n')}\n`);
}

/** Copies a download's shots and sidecars, and nothing else, into the checkout; returns how many shots. */
export function take(from: string, root: string, s: Settings) {
  const files = shotsUnder(from, s.folders);
  for (const file of [...files, ...globSync(SIDECARS, { cwd: from })]) {
    copy(path.join(from, file), path.join(root, file));
  }
  return files.length;
}

/** The number of a part, or of all the parts: digits, from 1. */
function partNumber(text: string | undefined) {
  if (!/^[1-9]\d?$/.test(text ?? '')) throw new Error(`a part is numbered from 1 to 99, not '${text ?? ''}'`);
  return Number(text);
}

/**
 * One part of a split screenshot job, ready to upload. It marks sidecar names, as every machine
 * numbers workers from 0, and keeps the mockup issue.
 */
function part(root: string, s: Settings, out: string, n: number, env: Record<string, string | undefined>) {
  const files = shotsUnder(root, s.folders);
  for (const file of files) copy(path.join(root, file), path.join(out, file));
  for (const file of globSync(SIDECARS, { cwd: root })) {
    const { dir, name, ext } = path.parse(file);
    copy(path.join(root, file), path.join(out, dir, `${name}-p${n}${ext}`));
  }
  mkdirSync(path.join(out, PARTS), { recursive: true });
  const mockup = mockupIssue(env.VISUAL_SHOTS_MOCKUP);
  writeFileSync(path.join(out, PARTS, `${n}.json`), `${JSON.stringify({ mockup })}\n`);
  return `${files.length} shot(s) in part ${n}`;
}

/**
 * The parts' downloads, copied into the checkout as one run's.
 *
 * Downloaded, not yet in the checkout: only its shots and sidecars are copied.
 */
function join(root: string, s: Settings, from: string, count: number, env: Record<string, string | undefined>) {
  const issues = new Set<number>();
  for (let n = 1; n <= count; n++) {
    const file = path.join(from, PARTS, `${n}.json`);
    if (!existsSync(file)) throw new Error(`part ${n} of ${count} uploaded no shots: re-run its job`);
    const { mockup } = JSON.parse(readFileSync(file, 'utf8')) as { mockup?: string | number | null };
    const issue = mockupIssue(mockup === null || mockup === undefined ? '' : String(mockup));
    if (issue !== null) issues.add(issue);
  }
  if (issues.size > 1) throw new Error(`the parts name different mockup issues: ${[...issues].join(', ')}`);
  const taken = take(from, root, s);
  // For collect, later in this job, as `mockup` leaves it in the job that applied the patch.
  const [issue] = issues;
  if (issue !== undefined && env.GITHUB_ENV) appendFileSync(env.GITHUB_ENV, `VISUAL_SHOTS_MOCKUP=${issue}\n`);
  return `${taken} shot(s) from ${count} part(s)`;
}

/** Copies the shots, their sidecars and the layout record into `out`, with a manifest. */
function collect(root: string, s: Settings, out: string, env: Record<string, string | undefined>) {
  const files = shotsUnder(root, s.folders);
  for (const file of files) copy(path.join(root, file), path.join(out, file));
  // The coverage check's sidecars and the layout lint's record go beside the shots, paths kept.
  // A PR's code wrote them, so they are read only as data.
  for (const file of globSync(SIDECARS, { cwd: root })) copy(path.join(root, file), path.join(out, file));
  // A run a PR's job started by hand (visual-shots/start) checks out the merge commit, like the
  // PR's own run. So its shots are a pull request's.
  const event = env.VISUAL_SHOTS_PR ? 'pull_request' : (env.GITHUB_EVENT_NAME ?? '');
  const issue = mockupIssue(env.MOCKUP_ISSUE);
  const patched = env.VISUAL_SHOTS_MOCKUP;
  if (patched && String(issue) !== patched) {
    throw new Error(
      `this job applied a mockup patch for #${patched}, but visual-shots' mockup-issue is ${env.MOCKUP_ISSUE ? `'${env.MOCKUP_ISSUE}'` : 'empty'}: pass it the dispatch's mockup_issue, or visual review would take the mockup's shots for main's`,
    );
  }
  const commits = commitsOf(root, event);
  // Pictures reused from a PR's earlier run are still built on the main it was.
  const base = env.VISUAL_SHOTS_BASE || commits.base;
  const manifest: Manifest = parseManifest({
    version: 1,
    ...commits,
    base,
    // Main has since moved, so these files aren't the ones that were shot.
    ...(base === commits.base && {
      tree: execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: root, encoding: 'utf8' }).trim(),
    }),
    event,
    mockupIssue: issue,
    // Reused shots (reuse.ts) are as old as the run that took them.
    taken: Number(env.VISUAL_SHOTS_TAKEN) || Date.now(),
  });
  writeFileSync(path.join(out, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  if (issue === null) layoutList(root, env.LAYOUT_PASSED_OUT);
  return `${files.length} shot(s) collected`;
}

/** Applies a plan's mockup patch to the checkout, on the default branch only. */
function mockup(root: string, s: Settings, env: Record<string, string | undefined>) {
  // A mockup's table goes to its issue, and visual-review takes only default-branch dispatches.
  // Anything else would post nowhere, so it is refused before the build.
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
  // For collect, in a later step of the job; run outside Actions (a test), nothing follows.
  // collect refuses a patched job whose MOCKUP_ISSUE doesn't match: an issueless main hand run
  // is main's reference.
  if (env.GITHUB_ENV) appendFileSync(env.GITHUB_ENV, `VISUAL_SHOTS_MOCKUP=${issue}\n`);
  return 'mockup patch applied';
}

/**
 * Run from the app's checkout. mockup reads MOCKUP_PATCH, MOCKUP_ISSUE, DEFAULT_BRANCH and
 * GITHUB_REF from env, never spliced into scripts. collect reads GITHUB_EVENT_NAME, MOCKUP_ISSUE,
 * VISUAL_SHOTS_PR, VISUAL_SHOTS_MOCKUP, VISUAL_SHOTS_TAKEN, VISUAL_SHOTS_BASE and
 * LAYOUT_PASSED_OUT (where main's list is written).
 */
export function main(argv: string[], env: Record<string, string | undefined>, root: string = appRoot()) {
  const s = settings(appConfig('visual-review', root));
  if (!s) throw new Error('.github/ci.json has no visual-review key: visual-shots has nothing to do');
  const [command, out] = argv;
  if (command === 'part') {
    if (!out) throw new Error('usage: shots.ts part <out dir> <n>');
    return part(root, s, out, partNumber(argv[2]), env);
  }
  if (command === 'join') {
    if (!out) throw new Error('usage: shots.ts join <parts dir> <count>');
    return join(root, s, out, partNumber(argv[2]), env);
  }
  if (command === 'collect') {
    if (!out) throw new Error('usage: shots.ts collect <out dir>');
    return collect(root, s, out, env);
  }
  if (command === 'mockup') return mockup(root, s, env);
  throw new Error('usage: shots.ts collect <out dir> | part <out dir> <n> | join <parts dir> <count> | mockup');
}

if (isMain(import.meta.url)) {
  console.log(main(process.argv.slice(2), process.env));
}
