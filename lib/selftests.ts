// Self-tests CI's "Against <app>" jobs run on each app's `main`:
// `<tool>/selftest.ts` for every tool in TOOLS. Listed, so a renamed or deleted
// one fails instead of passing unseen (ci#155).
//
//     node lib/selftests.ts
//
// Only built-ins: no devDependencies there.

import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './entry.ts';

/** The tools with a self-test, by directory. */
export const TOOLS = [
  'audit',
  'autofix',
  'comment-only',
  'commits',
  'gif',
  'mutation',
  'pins',
  'pr-changes',
  'pr-template',
  'probe',
  'prose',
  'readme-screenshots',
  'review',
  'semgrep',
  'sync',
  'test-limits',
  'ui-scope',
  'unmeasured',
  'visual-review',
  'waits',
];

const LIST = 'lib/selftests.ts';

/**
 * Every `selftest.<ext>` under a folder (node_modules and dot folders
 * aside), relative to it.
 */
function selftestsUnder(root: string, dir = ''): string[] {
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' || entry.name.startsWith('.') ? [] : selftestsUnder(root, rel);
    }
    return dir && /^selftest\.[^.]+$/.test(entry.name) ? [rel] : [];
  });
}

/**
 * The self-tests in a checkout of this repo, and what's wrong with them.
 *
 * @param root this repo's checkout
 * @param tools
 * @returns `files` relative to root
 */
export function findSelftests(root: string, tools: readonly string[] = TOOLS): { files: string[]; problems: string[] } {
  const files: string[] = [];
  const problems: string[] = [];
  for (const tool of tools) {
    const file = `${tool}/selftest.ts`;
    if (existsSync(path.join(root, file))) files.push(file);
    else {
      problems.push(
        `${tool}: no selftest.ts, so CI would run no self-test for it: restore it, or take ${tool} out of TOOLS in ${LIST}`,
      );
    }
  }
  for (const file of selftestsUnder(root).sort()) {
    const [tool = '', ...rest] = file.split('/');
    if (path.extname(file) !== '.ts') {
      problems.push(`${file}: CI runs only selftest.ts: rename it`);
    } else if (rest.length > 1) {
      problems.push(`${file}: CI runs only a tool's own <tool>/selftest.ts: move it there`);
    } else if (!tools.includes(tool)) {
      problems.push(`${file}: ${tool} is not in TOOLS in ${LIST}: add it, so CI runs it`);
    }
  }
  return { files, problems };
}

/* c8 ignore start: the CLI's lines, run by CI */
if (isMain(import.meta.url)) {
  const { files, problems } = findSelftests(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
  for (const problem of problems) console.error(`selftests: ${problem}`);
  if (problems.length === 0) console.log(files.join('\n'));
  process.exitCode = problems.length === 0 ? 0 : 1;
}
/* c8 ignore stop */
