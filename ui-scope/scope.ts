// Whether a pull request can change what a screen shows, for jobs that only matter then.
// It writes the step output `ui`. A skipped job passes its required check, so UI-free PRs skip the
// browsers.
//
// With SCREENSHOTS (a workflow's file name) it also writes `screens`, for the screenshot run.
//
// No app setting: one rule for every app, and it fails open. None of the PR's code runs.

import { setOutput } from '../lib/actions.ts';
import { ghApi } from '../lib/comment.ts';
import { pages } from '../lib/github.ts';
import { isMain } from '../lib/entry.ts';
import { matchesAny } from '../lib/match.ts';
import { readable } from '../comment-only/code.ts';
import { gitIn, onlyComments, typescriptFor } from '../comment-only/git.ts';
import { SETTINGS_FILE } from '../lib/app.ts';
import { sameScreens } from './settings.ts';
import type { Api } from '../lib/comment.ts';

/**
 * Files no browser loads and no screen is built from. The browser reaches the API only through
 * stubbed calls in tests. Dot-folders are named outright, as a wildcard skips them (lib/match.ts).
 */
function notUi() {
  return [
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
}

/**
 * These change how jobs run, though notUi() would skip them. Editing an action or CI settings runs
 * the jobs, but for settings.ts's edits. A workflow edit counts for the workflow asked about.
 */
function keep() {
  return ['.github/workflows/**', '.github/actions/**', '.github/ci.json'];
}

/**
 * Playwright specs under e2e/ that no screenshot project runs. Those projects run `visual.spec.ts`
 * and `coverage.spec.ts` names. ui-scope/selftest.ts holds each app to that.
 */
function unshot() {
  return /^e2e\/(?!.*(?:visual|coverage)\.spec\.ts$).*\.spec\.ts$/;
}

/** What a question is about, when the answer can be narrower than "any browser job". */
export type Target = {
  /**
   * The path of the one workflow whose jobs are asked about. Another workflow's change can't change
   * what they do. Without it, every workflow counts.
   */
  workflow?: string;
  /** Whether only the screenshots matter, not the other browser tests. */
  shots?: boolean;
};

/** Whether one changed path leaves every screen as it was. */
export function leavesScreens(file: string, { workflow, shots }: Target = {}): boolean {
  if (workflow && workflow !== file && matchesAny(file, ['.github/workflows/**'])) return true;
  if (shots && unshot().test(file)) return true;
  return matchesAny(file, notUi()) && !matchesAny(file, keep());
}

/** The running workflow's path, from GITHUB_WORKFLOW_REF. */
export function workflowOf(ref: string | undefined): string | undefined {
  return /\/(\.github\/workflows\/[^@]+)@/.exec(ref ?? '')?.[1];
}

/**
 * Whether the changed paths may change a screen: any that is not `leavesScreens`, or none at all. A
 * diff nobody can read is not proof.
 *
 * @param files the PR's changed paths, a rename's old path too
 */
export function touchesUi(files: string[], target?: Target): boolean {
  return files.length === 0 || files.some((file) => !leavesScreens(file, target));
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

/** Whether a look inside the files could make this PR one that leaves every screen. */
export function worthComparing(files: string[], target?: Target): boolean {
  const blockers = files.filter((file) => !leavesScreens(file, target));
  return blockers.length > 0 && blockers.every((file) => readable(file) || file === SETTINGS_FILE);
}

/** The files whose edit is only comments, or settings no screen depends on, read from a checkout at `root`. */
export function harmless(root: string, base: string, head: string, files: string[]): string[] {
  const git = gitIn(root);
  const from = git(['merge-base', base, head]).trim();
  const modified = new Set(
    git(['diff', '--name-only', '--diff-filter=M', '--no-renames', '-z', from, head]).split('\0'),
  );
  // This repo's TypeScript only: `root` is the PR's checkout.
  const api = typescriptFor();
  const at = (commit: string, file: string) => () => git(['show', `${commit}:${file}`]);
  return files.filter(
    (file) =>
      modified.has(file) &&
      (onlyComments(git, api, from, head, file) || sameScreens(file, at(from, file), at(head, file))),
  );
}

/** The targets a run asks about: its own browser jobs, and the screenshot run when named. */
function targets(env: Record<string, string | undefined>): { ui: Target; screens?: Target } {
  return {
    ui: { workflow: workflowOf(env.GITHUB_WORKFLOW_REF) },
    ...(env.SCREENSHOTS && { screens: { workflow: `.github/workflows/${env.SCREENSHOTS}`, shots: true } }),
  };
}

type Answer = { ui: boolean; why: string; screens?: boolean; compare?: boolean };

/**
 * The step outputs, from the environment: EVENT_NAME, REPO, PR (the number), GITHUB_WORKFLOW_REF
 * and SCREENSHOTS. Only a pull_request's run can be UI-free: its own, or one its job started by
 * hand with its number (visual-shots/start).
 */
export function decide(
  env: Record<string, string | undefined>,
  api: Api,
  same: (files: string[]) => string[] = () => [],
): Answer {
  const asked = targets(env);
  const all = (why: string): Answer => ({ ui: true, ...(asked.screens && { screens: true }), why });
  const number = Number(env.PR);
  const ofPr = env.EVENT_NAME === 'pull_request' || env.EVENT_NAME === 'workflow_dispatch';
  if (!ofPr || !Number.isInteger(number) || number < 1) {
    return all(`a ${env.EVENT_NAME ?? 'run'}, not a pull request: everything runs`);
  }
  try {
    const files = changedPaths(api, env.REPO ?? '', number);
    if (files === null) return all('too many files to list: everything runs');
    const either = Object.values(asked);
    const left = new Set(same(files.filter((f) => either.some((t) => !leavesScreens(f, t)))));
    const rest = files.filter((f) => !left.has(f));
    const changes = (t: Target) => files.length === 0 || rest.some((f) => !leavesScreens(f, t));
    const ui = changes(asked.ui);
    const screens = asked.screens && changes(asked.screens);
    const compare = left.size === 0 && either.some((t) => worthComparing(files, t));
    const named = rest
      .filter((f) => !leavesScreens(f, asked.ui))
      .slice(0, 3)
      .join(', ');
    return {
      ui,
      ...(screens !== undefined && { screens }),
      ...(compare && { compare }),
      why:
        (ui
          ? `${named || 'no files'} can change a screen: everything runs`
          : `${files.length} file(s), none that can change a screen: the ${screens ? 'browser jobs skip, the screenshots run' : 'screenshot and browser jobs skip'}`) +
        (screens === false && ui ? '; no screenshot can differ' : ''),
    };
  } catch (error) {
    return all(`the file list failed (${(error as Error).message}): everything runs`);
  }
}

/** The step: decides, says why, and writes the outputs `ui`, `screens` and `compare`. */
export function main(
  env: Record<string, string | undefined>,
  api: Api,
  log: (line: string) => void = console.log,
): void {
  const same = (files: string[]) => {
    const route = `repos/${env.REPO}/pulls/${Number(env.PR)}`;
    const pull = api('GET', route) as { base: { sha: string }; head: { sha: string } };
    return harmless(env.HEAD_DIR ?? '', pull.base.sha, pull.head.sha, files);
  };
  const { ui, screens, why, compare } = decide(env, api, env.COMMENTS ? same : undefined);
  log(`ui-scope: ${why}`);
  setOutput('ui', String(ui));
  if (screens !== undefined) setOutput('screens', String(screens));
  setOutput('compare', String(!env.COMMENTS && compare === true));
}

if (isMain(import.meta.url)) main(process.env, ghApi);
