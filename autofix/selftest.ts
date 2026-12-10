// Claude autofix's self-test against an app checkout, run by this repo's CI
// for each app (`node autofix/selftest.ts <app checkout>`). Offline, it
// checks that the app's `autofix` settings parse (settings.ts; an app with
// no key is checked against the defaults), that every validation command
// they list is one the app can run (commands.ts), that both prompts render
// with nothing left unfilled and the app's checks in them, and that the
// stub's trigger list holds every pull-request workflow the app doesn't
// exempt (check-triggers.ts, reading YAML with the app's `yaml` package, so
// the app's dependencies must be installed), and that each workflow calling
// the scheduled mode (scheduled/action.yml) names a task file that renders. Prints what it checked; exits
// 1 on the first problem.

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { checkTriggers, STUB } from './check-triggers.ts';
import { appFacts, entryProblem } from './commands.ts';
import { renderPrompt } from './render.ts';
import { renderPrompt as renderScheduled } from './scheduled/prompt.ts';
import { DEFAULT_CHECKS, autofixSettings } from './settings.ts';
import type { AutofixSettings } from './settings.ts';
import { isMain } from '../lib/entry.ts';

const USES = 'jbhirsh/ci/autofix@';

function readOrNull(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

const SCHEDULED =
  /jbhirsh\/ci\/(?:autofix\/scheduled|\.github\/workflows\/scheduled-autofix\.yml)@/;
/** This repo's root, for a task file of its own (`task_from: ci`). */
const CI_ROOT = path.resolve(import.meta.dirname, '..');

/**
 * Each workflow calling the scheduled mode (the action, or the workflow
 * .github/workflows/scheduled-autofix.yml) names a task file the app holds,
 * or this repo with `task_from: ci`, and its prompt renders with it. Read by
 * pattern: the call's `task:` and `task_from:` are the first after its
 * `uses:`.
 */
export function scheduledTasks(root: string, settings: AutofixSettings): string[] {
  const dir = path.join(root, '.github', 'workflows');
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  } catch {
    // No workflows folder: nothing calls it.
  }
  const log: string[] = [];
  for (const file of files) {
    const text = readFileSync(path.join(dir, file), 'utf8');
    for (const part of text.split(SCHEDULED).slice(1)) {
      const call = part.split(/\buses:/)[0];
      const task = /^\s*task:\s*["']?([^"'\s]+)/m.exec(call)?.[1];
      if (!task) throw new Error(`${file}: a scheduled autofix call names no task`);
      const fromCi = /^\s*task_from:\s*["']?ci\b/m.test(call);
      const body = readOrNull(path.join(fromCi ? CI_ROOT : root, task));
      if (body === null) throw new Error(`${file}: the scheduled task ${task} doesn't exist`);
      const prompt = renderScheduled(settings, {
        repo: 'jbhirsh/app',
        name: 'check',
        base: 'main',
        repoDir: root,
        outDir: '/tmp/out',
        task: body,
        report: 'The report.',
      });
      log.push(`scheduled (${file}): ${task} renders, ${prompt.length} characters`);
    }
  }
  return log;
}

/**
 * Runs every check; returns the lines to print, throwing on a failure.
 *
 * @param root
 * @param options a YAML parser instead of the app's
 */
export async function selftest(
  root: string,
  options: { parse?: (text: string) => unknown } = {},
): Promise<string[]> {
  const settings = autofixSettings({ root });
  const log = [
    `settings: ${settings.ciFixChecks.length} CI-fix check(s), ${settings.reviewFixChecks.length} review-fix check(s), can't run: ${settings.cannotRun.join(', ')}`,
  ];
  const facts = appFacts(root);
  for (const entry of new Set([...settings.ciFixChecks, ...settings.reviewFixChecks])) {
    if (DEFAULT_CHECKS.includes(entry)) continue;
    const problem = entryProblem(entry, facts);
    if (problem) throw new Error(`autofix check ${entry}: ${problem}`);
  }
  log.push('commands: every listed check runs in the app');
  const run = {
    repo: 'jbhirsh/app',
    pr: '1',
    base: 'main',
    repoDir: root,
    branch: 'dependabot/npm_and_yarn/x-1.0.0',
    head: '0123456789abcdef0123456789abcdef01234567',
    failedChecks: 'ci',
  };
  for (const fixer of ['ci-fix', 'review-fix'] as const) {
    const prompt = renderPrompt(fixer, settings, run);
    const checks = fixer === 'ci-fix' ? settings.ciFixChecks : settings.reviewFixChecks;
    const missing = checks.find((check) => !prompt.includes(`- ${check}`));
    if (missing) throw new Error(`the ${fixer} prompt is missing the check ${missing}`);
    log.push(`${fixer} prompt: renders, ${prompt.length} characters`);
  }
  log.push(...scheduledTasks(root, settings));
  // Only an app whose autofix is this action's has the list it checks: one
  // still on its own workflow (an app's main before it moves) is skipped.
  if (!(readOrNull(path.join(root, '.github', 'workflows', STUB)) ?? '').includes(USES)) {
    log.push(`triggers: not checked (${STUB} doesn't use ${USES} yet)`);
    return log;
  }
  const { workflows, problems } = await checkTriggers(root, options);
  if (problems.length > 0) throw new Error(problems.join('; '));
  const stub = workflows.find((w) => w.file === STUB);
  log.push(
    `triggers: ${stub?.workflowRun?.join(', ')}; exempt: ${Object.keys(settings.exempt).join(', ') || 'none'}`,
  );
  return log;
}

/* c8 ignore start: the CLI's lines, run by CI */
if (isMain(import.meta.url)) {
  const root = path.resolve(process.argv[2] ?? '.');
  try {
    for (const line of await selftest(root)) console.log(`autofix: ${line}`);
  } catch (error) {
    console.error(`autofix: FAILED: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
/* c8 ignore stop */
