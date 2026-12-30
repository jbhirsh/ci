// Self-test of visual review against an app's checkout: `node visual-review/selftest.ts <app dir>`.
// No `visual-review` key is reported, not failed. With one, it checks that
// - the settings parse (settings.ts);
// - the named screenshot workflow exists and calls visual-shots;
// - a visual-review.yml calls visual review on that workflow's runs.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { appConfig } from '../lib/app.ts';
import { motionWired, wired } from './axe/wired.ts';
import { settings } from './settings.ts';
import { isMain } from '../lib/entry.ts';

/**
 * A workflow's `name:`, or null. Workflows are read as text, as no YAML parser ships here.
 */
const nameOf = (text: string) => {
  const name = /^name:(.*)/m
    .exec(text)?.[1]
    ?.trim()
    .replace(/^["']|["']$/g, '');
  return name === undefined || name === '' ? null : name;
};

/**
 * @returns what to print; throws on the first problem
 */
export function selftest(root: string): string[] {
  const s = settings(appConfig('visual-review', root));
  if (!s)
    return ['visual-review: no settings; the app uses no visual review yet.', ...wired(root), ...motionWired(root)];
  const workflows = path.join(root, '.github', 'workflows');
  const shots = path.join(workflows, s.workflow);
  if (!existsSync(shots)) throw new Error(`visual-review.workflow: no .github/workflows/${s.workflow}`);
  const text = readFileSync(shots, 'utf8');
  if (!text.includes('jbhirsh/ci/visual-shots@')) {
    throw new Error(`${s.workflow} doesn't upload its shots (jbhirsh/ci/visual-shots)`);
  }
  if (/cancel-in-progress:\s*true\s*$/m.test(text)) {
    throw new Error(
      `${s.workflow} cancels runs in progress, which can cancel a push run on main and leave its commit without shots: set cancel-in-progress to false for push`,
    );
  }
  const name = nameOf(text) ?? s.workflow;
  const stub = path.join(workflows, 'visual-review.yml');
  if (!existsSync(stub)) throw new Error('no .github/workflows/visual-review.yml calls visual review');
  const caller = readFileSync(stub, 'utf8');
  // The reusable workflow is the old caller (unmoved apps); the composite action is the one-job
  // Screens Check caller (ci#230).
  if (
    !caller.includes('jbhirsh/ci/.github/workflows/visual-review.yml@') &&
    !caller.includes('jbhirsh/ci/visual-review/all@')
  ) {
    throw new Error("visual-review.yml doesn't call jbhirsh/ci's visual review");
  }
  const listed =
    /workflows:\s*\[([^\]]*)\]/
      .exec(caller)?.[1]
      .split(',')
      .map((w) => w.trim().replace(/^["']|["']$/g, '')) ?? [];
  if (!listed.includes(name)) {
    throw new Error(`visual-review.yml's workflow_run doesn't list ${name}, the screenshot workflow`);
  }
  const own = nameOf(caller);
  if (own && listed.includes(own)) throw new Error('visual-review.yml lists itself among its triggers');
  return [
    `visual-review: ${s.workflow} (${s.job}) takes the shots of ${s.folders.join(', ')}; visual-review.yml wakes on ${listed.join(', ')}.`,
    ...wired(root),
    ...motionWired(root),
  ];
}

if (isMain(import.meta.url)) {
  for (const line of selftest(path.resolve(process.argv[2] ?? '.'))) console.log(line);
}
