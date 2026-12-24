// The PR description action's check (ci#79, ci#112), reading env PR_BODY, PR_AUTHOR, PR_STATE,
// PR_HEAD_REF, PR_HEAD_SHA, PR_ACTION. No setting turns it off, and drafts are checked too. It
// passes, saying why: closed PRs (rewrites edit them), and Dependabot's and `bot/` PRs (a tool's
// text).

import { bodyProblems } from './body.ts';
import { isMain } from '../lib/entry.ts';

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
};

/**
 * The check's exit code and what to print.
 */
export function report(pr: Pr): { code: number; message: string } {
  const pass = (why: string) => ({
    code: 0,
    message: `PR description: ok (${why}).`,
  });
  if (pr.author === 'dependabot[bot]') return pass("Dependabot's PR");
  if (pr.headRef?.startsWith('bot/')) return pass("a bot's PR");
  if (pr.state === 'closed') return pass('closed PR');
  const problems = bodyProblems(pr.body, pr.headSha, {
    pushed: pr.action === 'synchronize',
  });
  if (problems.length === 0) return pass('in the shared shape');
  return {
    code: 1,
    message: [
      "::error::This PR's description isn't in the shared shape.",
      ...problems.map((p) => `  - ${p}`),
      "The template is the app's `.github/pull_request_template.md` (jbhirsh/ci's `.github/pull_request_template.md` is the master). Editing the description re-runs this check.",
    ].join('\n'),
  };
}

/**
 * The check for the PR in `env`.
 */
export function run(env: Record<string, string | undefined>) {
  return report({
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
export function main(env: Record<string, string | undefined>, log: (line: string) => void = console.log): number {
  const { code, message } = run(env);
  log(message);
  return code;
}

if (isMain(import.meta.url)) {
  process.exitCode = main(process.env);
}
