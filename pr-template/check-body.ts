// The PR description action's check (ci#79, ci#112). It reads the PR from env PR_BODY, PR_AUTHOR,
// PR_STATE, PR_HEAD_REF, PR_HEAD_SHA and PR_ACTION. It reads the PR's test files too (test-limits/),
// given PR_NUMBER, GITHUB_REPOSITORY and GH_TOKEN.
//
// No setting turns it off, and drafts are checked too. It passes, saying why: closed PRs (rewrites
// edit them), and Dependabot's and `bot/` PRs (a tool's text). A bot's PR that excuses a slow test
// still needs the owner's box. Anyone can name a branch that way.

import { bodyProblems } from './body.ts';
import { ghApi } from '../lib/comment.ts';
import type { Api } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { prTarget } from '../lib/github.ts';
import { boxProblems } from '../test-limits/box.ts';
import type { Exception } from '../test-limits/exceptions.ts';
import { newExceptions } from '../test-limits/pr.ts';

export type Pr = {
  body: string | undefined;
  author?: string;
  /** open or closed */
  state?: string;
  headRef?: string;
  /** Revisions' current row must name it */
  headSha?: string;
  /** the event's action: `synchronize` is a push */
  action?: string;
  /** the slow tests the PR excuses (test-limits/pr.ts) */
  slow?: readonly Exception[];
};

/**
 * The check's exit code and what to print.
 */
export function report(pr: Pr): { code: number; message: string } {
  const pass = (why: string) => ({
    code: 0,
    message: `PR description: ok (${why}).`,
  });
  if (pr.state === 'closed') return pass('closed PR');
  const dependabot = pr.author === 'dependabot[bot]';
  const bot = dependabot || pr.headRef?.startsWith('bot/') === true;
  const shape = bot ? [] : bodyProblems(pr.body, pr.headSha, { pushed: pr.action === 'synchronize' });
  const problems = [...shape, ...boxProblems(pr.body ?? '', pr.slow ?? [])];
  if (problems.length === 0) return pass(dependabot ? "Dependabot's PR" : bot ? "a bot's PR" : 'in the shared shape');
  return {
    code: 1,
    message: [
      "::error::This PR's description isn't in the shared shape.",
      ...problems.map((p) => `  - ${p}`),
      "The template is the app's `.github/pull_request_template.md` (jbhirsh/ci's `.github/pull_request_template.md` is the master). Editing the description re-runs this check.",
    ].join('\n'),
  };
}

/** The slow tests the PR in `env` excuses; none without a PR to ask about. */
function slowTests(env: Record<string, string | undefined>, api: Api): Exception[] {
  if (!env.PR_NUMBER || env.PR_STATE === 'closed') return [];
  const { repo, number } = prTarget({ ...env, NUMBER: env.PR_NUMBER });
  return newExceptions(api, repo, number);
}

/**
 * The check for the PR in `env`.
 */
export function run(env: Record<string, string | undefined>, api: Api = ghApi) {
  let slow: Exception[];
  try {
    slow = slowTests(env, api);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { code: 1, message: `::error::Could not read this PR's test files: ${why}` };
  }
  return report({
    slow,
    body: env.PR_BODY,
    author: env.PR_AUTHOR,
    state: env.PR_STATE,
    headRef: env.PR_HEAD_REF,
    headSha: env.PR_HEAD_SHA,
    action: env.PR_ACTION,
  });
}

/**
 * Runs the check for the PR in `env` and returns the exit code.
 */
export function main(
  env: Record<string, string | undefined>,
  log: (line: string) => void = console.log,
  api: Api = ghApi,
): number {
  const { code, message } = run(env, api);
  log(message);
  return code;
}

if (isMain(import.meta.url)) {
  process.exitCode = main(process.env);
}
