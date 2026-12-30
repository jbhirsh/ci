// Self-test against an app's checkout: `node ui-scope/selftest.ts <app dir>`. It holds the app to
// what scope.ts takes for granted. A spec that scope.ts counts as taking no screenshot takes none,
// and no file imports a spec. No workflow calls another of the repo's own. A `screenshots:` input
// names visual review's workflow.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isMain } from '../lib/entry.ts';
import { visualSpecs } from '../visual-review/axe/wired.ts';
import { leavesScreens } from './scope.ts';

/** A call that writes a screenshot, the shared shooter included. */
const SHOOTS = /\b(?:toHaveScreenshot|shoot)\s*\(/;
/** A workflow that calls one of its own repo's. */
const CALLS_LOCAL = /^[ \t]*uses:\s*["']?\.\/\.github\/workflows\//m;

/** An import of a spec, whose change would then count for nothing. */
const IMPORTS_SPEC = /(?:\bfrom|\bimport(?:\s*\()?)\s*['"]\.[^'"]*\.spec(?:\.[jt]sx?)?['"]/;
/** What a workflow tells ui-scope takes the screenshots. */
const NAMED = /^[ \t]*screenshots:\s*["']?([^"'\s#]+)/gm;

/** The app's visual review workflow, from its settings. */
function reviewed(root: string): unknown {
  const file = path.join(root, '.github/ci.json');
  if (!existsSync(file)) return undefined;
  const config = JSON.parse(readFileSync(file, 'utf8')) as { 'visual-review'?: { workflow?: unknown } };
  return config['visual-review']?.workflow;
}

/** What in the app at `root` breaks an assumption, one line each. */
export function problems(root: string): string[] {
  const files = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 26 })
    .split('\0')
    .filter((f) => f !== '' && existsSync(path.join(root, f)));
  const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
  const workflow = reviewed(root);
  // A spec may shoot through a helper it imports, under any name.
  const shooting = new Set(visualSpecs(root));
  return [
    ...files
      .filter((f) => !leavesScreens(f) && leavesScreens(f, { shots: true }))
      .filter((f) => SHOOTS.test(read(f)) || shooting.has(f))
      .map((f) => `${f} takes a screenshot: end its name visual.spec.ts or coverage.spec.ts (ui-scope/scope.ts)`),
    ...files
      .filter((f) => /\.[jt]sx?$/.test(f) && IMPORTS_SPEC.test(read(f)))
      .map((f) => `${f} imports a spec: move what it shares into a module (ui-scope/scope.ts)`),
    ...files
      .filter((f) => f.startsWith('.github/workflows/') && CALLS_LOCAL.test(read(f)))
      .map((f) => `${f} calls a workflow of this repo: ui-scope/scope.ts would miss a change to it`),
    ...files
      .filter((f) => f.startsWith('.github/workflows/'))
      .flatMap((f) =>
        [...read(f).matchAll(NAMED)]
          .filter((m) => m[1] !== workflow)
          .map((m) => `${f} says screenshots: ${m[1]}, but visual-review.workflow is ${String(workflow)}`),
      ),
  ];
}

/** Runs the self-test on the app at `argv[0]` and returns the exit code. */
export function cli(argv: string[], log: (line: string) => void = console.log): number {
  try {
    const found = problems(path.resolve(argv[0] ?? '.'));
    for (const line of found) log(`ui-scope: ${line}`);
    if (found.length === 0) log('ui-scope: every screenshot spec and workflow is one the rules know.');
    return found.length === 0 ? 0 : 1;
  } catch (error) {
    log(`ui-scope self-test failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = cli(process.argv.slice(2));
