// Keeps autofix's trigger list honest, in each app's CI and autofix's
// self-test. A missing pull-request workflow would leave fixes waiting forever.
// It fails on:
//
// - `pull_request` workflows neither listed nor exempt (`autofix.exempt`);
// - unknown names, or both listed and exempt;
// - non-exempt `pull_request_target`-only workflows;
// - unlisted ci.yml or claude-review.yml;
// - a pull-request workflow missing from review-when-green.yml's list (ci#464), where the app has it.
//   One that runs only on close needn't be listed.
//
// Autofix is exempt.
//
// Run `node check-triggers.ts` from the app after `npm ci` (APP_ROOT
// overrides).

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { appRoot, importFromApp } from '../lib/app.ts';
import { autofixSettings } from './settings.ts';
import { isMain } from '../lib/entry.ts';

export const STUB = 'claude-autofix.yml';
/** It reviews a draft once every workflow has finished, so it must hear each one. */
export const GREEN = 'review-when-green.yml';

/** A workflow as this check reads it. */
export type Workflow = {
  /** its file name in `.github/workflows/` */
  file: string;
  /** its `name:`, or its path when it has none */
  name: string;
  /** what triggers it */
  events: string[];
  /** whether its `pull_request` trigger runs only when a PR closes */
  closeOnly: boolean;
  /** the workflows its `workflow_run` trigger lists, if it has one */
  workflowRun: string[] | undefined;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param value a string or a list of strings
 */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.filter((v) => typeof v === 'string');
  return [];
}

// A workflow's name is `name:`, or its path, as GitHub matches it.

/**
 * Reads one parsed workflow. A YAML 1.1 parser turns the `on` key into
 * `true`; both are read.
 *
 * @param file
 * @param doc the parsed YAML
 */
export function describeWorkflow(file: string, doc: unknown): Workflow {
  const workflow = isObject(doc) ? doc : {};
  const name =
    typeof workflow.name === 'string' && workflow.name.trim() !== '' ? workflow.name : `.github/workflows/${file}`;
  const on = workflow.on ?? workflow.true;
  const events = isObject(on) ? Object.keys(on) : strings(on);
  const run = isObject(on) && isObject(on.workflow_run) ? on.workflow_run : undefined;
  const pull = strings(isObject(on) && isObject(on.pull_request) ? on.pull_request.types : undefined);
  const closeOnly = pull.length > 0 && pull.every((type) => type === 'closed');
  return { file, name, events, closeOnly, workflowRun: run ? strings(run.workflows) : undefined };
}

/** Names the stub's list or the exemptions give that don't fit the workflows. */
function nameProblems(workflows: Workflow[], listed: ReadonlySet<string>, exempt: Record<string, string>) {
  const names = new Set(workflows.map((w) => w.name));
  const problems = [...listed]
    .filter((name) => !names.has(name))
    .map((name) => `${STUB} lists "${name}", which no workflow is named`);
  for (const name of Object.keys(exempt)) {
    // "PR" was the name several synced workflows shared. An app keeps its entry after the last goes.
    if (!names.has(name) && name !== 'PR') problems.push(`autofix.exempt names "${name}", which no workflow is named`);
    if (listed.has(name)) problems.push(`"${name}" is both in ${STUB}'s list and exempt`);
  }
  return problems;
}

/** Workflows of pull requests that would never start autofix. */
function unheard(workflows: Workflow[], stub: Workflow, exempt: Record<string, string>, listed: ReadonlySet<string>) {
  const problems: string[] = [];
  for (const w of workflows) {
    if (w === stub || w.name in exempt) continue;
    const pr = w.events.includes('pull_request');
    if (!pr && w.events.includes('pull_request_target')) {
      problems.push(
        `${w.file} ("${w.name}") runs on pull_request_target, whose runs can't start autofix: exempt it in .github/ci.json (autofix.exempt) with the reason`,
      );
    } else if (pr && !listed.has(w.name)) {
      problems.push(
        `${w.file} ("${w.name}") runs on pull requests but isn't in ${STUB}'s workflow_run list: add it, or exempt it in .github/ci.json (autofix.exempt) with the reason`,
      );
    }
  }
  return problems;
}

/** Workflows of pull requests the green-draft workflow doesn't wait for. */
function greenProblems(workflows: Workflow[]) {
  const green = workflows.find((w) => w.file === GREEN);
  if (!green) return [];
  const heard = new Set(green.workflowRun);
  // A closed PR has no draft left to review.
  return workflows
    .filter((w) => w.events.includes('pull_request') && !w.closeOnly && !heard.has(w.name))
    .map(
      (w) =>
        `${w.file} ("${w.name}") runs on pull requests but isn't in ${GREEN}'s workflow_run list, so a draft it finishes last is never reviewed: add it in jbhirsh/ci`,
    );
}

/**
 * Everything wrong with the trigger list, given the app's workflows and its
 * exemptions; empty when it's right.
 *
 * @param workflows
 * @param exempt workflow name → why
 */
export function triggerProblems(workflows: Workflow[], exempt: Record<string, string>): string[] {
  const stub = workflows.find((w) => w.file === STUB);
  if (!stub || !stub.workflowRun || stub.workflowRun.length === 0) {
    return [`.github/workflows/${STUB} must list the workflows that wake it under on.workflow_run.workflows`];
  }
  const listed = new Set(stub.workflowRun);
  const problems = [...nameProblems(workflows, listed, exempt), ...unheard(workflows, stub, exempt, listed)];
  for (const file of ['ci.yml', 'claude-review.yml']) {
    const w = workflows.find((x) => x.file === file);
    if (w && !listed.has(w.name)) {
      problems.push(`${STUB} must list "${w.name}" (${file}): the review fixer waits for it`);
    }
  }
  problems.push(...greenProblems(workflows));
  return [...new Set(problems)];
}

// YAML is read with the app's `yaml` package (all three have it through knip), as GitHub reads it. Problems
// become error annotations.

/**
 * Reads an app's workflows and exemptions and checks them.
 *
 * @param root the app's checkout
 * @param options `parse` instead of the app's `yaml` package; `ref` to read the
 *   exemptions from (default: the working tree)
 */
export async function checkTriggers(
  root: string,
  { parse, ref }: { parse?: (text: string) => unknown; ref?: string } = {},
): Promise<{ workflows: Workflow[]; problems: string[] }> {
  const read = parse ?? ((await importFromApp('yaml', root)) as { parse: (text: string) => unknown }).parse;
  const dir = path.join(root, '.github', 'workflows');
  const workflows = readdirSync(dir)
    .filter((file) => /\.ya?ml$/.test(file))
    .sort()
    .map((file) => describeWorkflow(file, read(readFileSync(path.join(dir, file), 'utf8'))));
  const { exempt } = autofixSettings({ root, ref });
  return { workflows, problems: triggerProblems(workflows, exempt) };
}

/* c8 ignore start: the CLI's lines, run by check-triggers/action.yml */
if (isMain(import.meta.url)) {
  const { workflows, problems } = await checkTriggers(appRoot());
  for (const problem of problems) console.log(`::error::${problem}`);
  if (problems.length > 0) process.exit(1);
  const stub = workflows.find((w) => w.file === STUB);
  console.log(`autofix triggers: ${stub?.workflowRun?.join(', ')} (every pull-request workflow listed or exempt)`);
}
/* c8 ignore stop */
