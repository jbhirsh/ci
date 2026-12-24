// Whether a pull request can change what a screen shows, for the jobs that
// only matter then (the screenshots visual review compares, the end-to-end
// browser tests): `node ui-scope/scope.ts` writes the step output `ui`,
// "true" or "false". A job that reads "false" is skipped, and a skipped job
// passes its required check, so a PR that touches only the API, a script,
// a unit test or a document no longer waits for twenty minutes of browsers.
//
// A file whose change is comments alone leaves every screen as it was, too
// (../comment-only/code.ts). Telling that takes both versions of the file, so
// the action first lists the files, and only when comments could decide it
// (the output `compare`) checks out the PR as data and runs this again with
// COMMENTS set.
//
// No setting of an app's: the rule is the same in every app and fails open.
// A PR is UI-free only when EVERY file it changes (a rename counts both its
// old and new path) is one of NOT_UI below and none is one of KEEP; any other
// file, a list GitHub can't give whole, a push or a run by hand, an error:
// "true", so the jobs run. A file nobody listed is a UI file until it is
// listed here, in jbhirsh/ci, for every app at once.
//
// It reads the event, the PR's file list through the API with the Actions
// token and, to compare, the files with git: none of the PR's code runs.

import { setOutput } from '../lib/actions.ts';
import { ghApi } from '../lib/comment.ts';
import { pages } from '../lib/github.ts';
import { isMain } from '../lib/entry.ts';
import { matchesAny } from '../lib/match.ts';
import { readable } from '../comment-only/code.ts';
import { gitIn, onlyComments, typescriptFor } from '../comment-only/git.ts';
import type { Api } from '../lib/comment.ts';

/**
 * Files no browser ever loads or a screen is built from: the API's own code
 * (the browser reaches it only through stubbed calls in the tests), the
 * database's migrations, the repo's scripts and evals, unit tests, the
 * documents, and the repo's own settings for Claude. Dot-folders are named
 * outright, as a wildcard skips them (lib/match.ts).
 */
const NOT_UI = [
  'api/**',
  'drizzle/**',
  'scripts/**',
  'eval/**',
  'docs/**',
  '**/__tests__/**',
  '**/*.test.*',
  '**/*.md',
  'LICENSE',
  '.github/**',
  '.claude/**',
];

/**
 * What NOT_UI would let past that still changes how the jobs run: the
 * workflows and actions that take the screenshots and run the browsers (and
 * the CI settings they read), so a PR that edits them runs them.
 */
const KEEP = ['.github/workflows/**', '.github/actions/**', '.github/ci.json'];

/** Whether one changed path leaves every screen as it was. */
export function leavesScreens(file: string): boolean {
  return matchesAny(file, NOT_UI) && !matchesAny(file, KEEP);
}

/**
 * Whether the changed paths may change a screen: any that is not
 * `leavesScreens`, or none at all (a diff nobody can read is not proof).
 *
 * @param files the PR's changed paths, a rename's old path too
 */
export function touchesUi(files: string[]): boolean {
  return files.length === 0 || files.some((file) => !leavesScreens(file));
}

/** The paths a PR changes, or null when the list may be cut short. */
export function changedPaths(api: Api, repo: string, number: number): string[] | null {
  let cut = false;
  const list = pages(api, `repos/${repo}/pulls/${number}/files`, undefined, () => {
    cut = true;
  }) as { filename: string; previous_filename?: string }[];
  if (cut) return null;
  return list.flatMap((f) => (f.previous_filename ? [f.filename, f.previous_filename] : [f.filename]));
}

/** Whether comments alone could make this PR one that leaves every screen. */
export function worthComparing(files: string[]): boolean {
  const blockers = files.filter((file) => !leavesScreens(file));
  return blockers.length > 0 && blockers.every(readable);
}

/** The files that stay as they were but for their comments, read from a checkout at `root`. */
export function commented(root: string, base: string, head: string, files: string[]): string[] {
  const git = gitIn(root);
  const from = git(['merge-base', base, head]).trim();
  const modified = new Set(
    git(['diff', '--name-only', '--diff-filter=M', '--no-renames', '-z', from, head]).split('\0'),
  );
  // This repo's TypeScript only: `root` is the PR's checkout.
  const api = typescriptFor();
  return files.filter((file) => modified.has(file) && onlyComments(git, api, from, head, file));
}

/**
 * The step output, from the environment: EVENT_NAME, REPO, PR (the number).
 * Only a pull_request's run can be UI-free: its own, or one its job started by
 * hand with its number (visual-shots/start).
 *
 * @returns "true" or "false"
 */
export function decide(
  env: Record<string, string | undefined>,
  api: Api,
  same: (files: string[]) => string[] = () => [],
): { ui: boolean; why: string; compare?: boolean } {
  const number = Number(env.PR);
  const ofPr = env.EVENT_NAME === 'pull_request' || env.EVENT_NAME === 'workflow_dispatch';
  if (!ofPr || !Number.isInteger(number) || number < 1) {
    return { ui: true, why: `a ${env.EVENT_NAME ?? 'run'}, not a pull request: everything runs` };
  }
  try {
    const files = changedPaths(api, env.REPO ?? '', number);
    if (files === null) return { ui: true, why: 'too many files to list: everything runs' };
    const comments = new Set(same(files.filter((f) => !leavesScreens(f))));
    const rest = files.filter((f) => !comments.has(f));
    const ui = files.length === 0 || (rest.length > 0 && touchesUi(rest));
    return {
      ui,
      ...(ui && comments.size === 0 && worthComparing(files) && { compare: true }),
      why: ui
        ? `${
            rest
              .filter((f) => !leavesScreens(f))
              .slice(0, 3)
              .join(', ') || 'no files'
          } can change a screen: everything runs`
        : `${files.length} file(s), none that can change a screen: the screenshot and browser jobs skip`,
    };
  } catch (error) {
    return { ui: true, why: `the file list failed (${(error as Error).message}): everything runs` };
  }
}

/** The step: decides, says why, and writes the outputs `ui` and `compare`. */
export function main(
  env: Record<string, string | undefined>,
  api: Api,
  log: (line: string) => void = console.log,
): void {
  const same = (files: string[]) => {
    const route = `repos/${env.REPO}/pulls/${Number(env.PR)}`;
    const pull = api('GET', route) as { base: { sha: string }; head: { sha: string } };
    return commented(env.HEAD_DIR ?? '', pull.base.sha, pull.head.sha, files);
  };
  const { ui, why, compare } = decide(env, api, env.COMMENTS ? same : undefined);
  log(`ui-scope: ${why}`);
  setOutput('ui', String(ui));
  setOutput('compare', String(!env.COMMENTS && compare === true));
}

if (isMain(import.meta.url)) main(process.env, ghApi);
