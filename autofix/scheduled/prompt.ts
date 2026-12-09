// Renders the scheduled fixer's prompt (prompt.md): the shared rules, the
// failed check's report, and the app's task for that check (a Markdown file
// in the app saying what the check reads, which files a fix may touch and
// how to prove one), with the app's own validation commands
// (../settings.ts, `ciFixChecks`).
//
// CLI: `node prompt.ts`, run from the app's checkout, with
//   REPO         owner/name
//   NAME         the check's short name (`instagram`)
//   TASK         the task file, relative to the app's root
//   REPORT_FILE  the check's report (Markdown)
//   OUT_DIR      where the pass leaves pr.md or findings.md
//   BASE_REF     the default branch (`main`)
// The settings are read from the working tree, which is the default branch.
// Step output: `prompt`.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setOutput } from '../../lib/actions.ts';
import { appRoot } from '../../lib/app.ts';
import { isMain } from '../../lib/entry.ts';
import { bullets, fill } from '../../review/template.ts';
import { autofixSettings } from '../settings.ts';
import type { AutofixSettings } from '../settings.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The longest report put in the prompt; a longer one is cut, saying so. */
export const MAX_REPORT = 20_000;

export function renderPrompt(
  settings: AutofixSettings,
  run: {
    repo: string;
    name: string;
    base: string;
    repoDir: string;
    outDir: string;
    task: string;
    report: string;
  },
): string {
  const report =
    run.report.length > MAX_REPORT
      ? `${run.report.slice(0, MAX_REPORT)}\n\n(cut at ${MAX_REPORT} characters)`
      : run.report;
  return fill(readFileSync(path.join(HERE, 'prompt.md'), 'utf8'), {
    repo: run.repo,
    name: run.name,
    base: run.base,
    repoDir: run.repoDir,
    outDir: run.outDir,
    task: run.task.trim(),
    report: report.trim(),
    checks: bullets(settings.ciFixChecks, '   '),
  });
}

function required(name: string, env: Record<string, string | undefined>): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** The check's short name: it names a branch and an artifact. */
export const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

/**
 * The CLI, minus process handling.
 */
export function main(env: Record<string, string | undefined>, root: string): string {
  const repo = required('REPO', env);
  if (!/^[^/]+\/[^/]+$/.test(repo)) throw new Error(`REPO must be owner/name, not ${repo}`);
  const name = required('NAME', env);
  if (!NAME.test(name))
    throw new Error(`NAME must be lowercase letters, digits and -, not ${name}`);
  const taskFile = path.resolve(root, required('TASK', env));
  if (!taskFile.startsWith(`${root}${path.sep}`)) {
    throw new Error(`TASK must be a file in the app, not ${env.TASK}`);
  }
  return renderPrompt(autofixSettings({ root }), {
    repo,
    name,
    base: env.BASE_REF || 'main',
    repoDir: root,
    outDir: required('OUT_DIR', env),
    task: readFileSync(taskFile, 'utf8'),
    report: readFileSync(required('REPORT_FILE', env), 'utf8'),
  });
}

/* c8 ignore start: the CLI's lines, run by action.yml */
if (isMain(import.meta.url)) {
  setOutput('prompt', main(process.env, appRoot()));
}
/* c8 ignore stop */
