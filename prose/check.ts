/**
 * The writing check (ci#406). The limits are in `rules.ts`.
 *
 *   node prose/check.ts               the repo it runs in: its docs, and the words its app shows
 *   node prose/check.ts <file.md> …   these files only, such as a draft plan or a PR's description
 *
 * A repo's docs are its tracked Markdown files, but for fixtures, snapshots and the synced GitHub
 * templates. Its app text is what `source.ts` reads in `src/`, tests and generated code left out;
 * a repo with no `src/` has none. It has no settings: every app is held to the same limits.
 *
 * It exits 1 when it finds something, and each finding says how to fix it. The hooks
 * (`claude-rules/flow-hook.ts`, `pr-template/hook.ts`) hold issues, plans and descriptions to it.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type ts from 'typescript';
import { appRoot, requireFromApp } from '../lib/app.ts';
import { isMain } from '../lib/entry.ts';
import { markdownFindings } from './markdown.ts';
import { findings, lineOf, type Finding } from './rules.ts';
import { textsOf } from './source.ts';

export interface Placed extends Finding {
  file: string;
  /** the line, for app text */
  line?: number;
}

/** Folders and files, by name, that hold no prose of the repo's own. */
const NOT_DOCS = ['fixtures', '__snapshots__', 'ISSUE_TEMPLATE', 'pull_request_template.md'];
const NOT_APP = ['__tests__', '__mocks__', 'gql', 'generated'];

const under = (file: string, names: string[]) => file.split('/').some((part) => names.includes(part));
const isDoc = (file: string) => file.endsWith('.md') && !under(file, NOT_DOCS);
const isApp = (file: string) =>
  file.startsWith('src/') &&
  ['.ts', '.tsx'].includes(path.extname(file)) &&
  !under(file, NOT_APP) &&
  !/\.(?:test|spec|d)\./.test(path.basename(file));

/** The repo's tracked files that are still there. */
export function trackedFiles(root: string): string[] {
  return execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 26 })
    .split('\0')
    .filter((f) => f !== '' && existsSync(path.join(root, f)));
}

/** What is wrong in these Markdown files. */
export function docFindings(root: string, files: string[]): Placed[] {
  return files.flatMap((file) =>
    markdownFindings(readFileSync(path.resolve(root, file), 'utf8')).map((f) => ({ ...f, file })),
  );
}

/** What is wrong in the words the app shows. */
export function appFindings(root: string, files: string[]): Placed[] {
  if (files.length === 0) return [];
  const api = requireFromApp('typescript', root) as typeof ts;
  return files.flatMap((file) =>
    textsOf(api, file, readFileSync(path.join(root, file), 'utf8')).flatMap(({ text, line }) =>
      findings([text], { doc: false }).map((f) => ({ ...f, file, line })),
    ),
  );
}

/** What is wrong in the repo at `root`. */
export function repoFindings(root: string): Placed[] {
  const files = trackedFiles(root);
  return [...docFindings(root, files.filter(isDoc)), ...appFindings(root, files.filter(isApp))];
}

/** What a hook says about a text it is about to let out: a line for each finding. `before` is the text it replaces. */
export function proseProblems(markdown: string, before = ''): string[] {
  return markdownFindings(markdown, before).map((f) => `Writing: ${lineOf(f)}`);
}

/** Runs the check and returns the exit code. */
export function cli(argv: string[], root = appRoot(), log: (line: string) => void = console.log): number {
  const found = argv.length > 0 ? docFindings(process.cwd(), argv) : repoFindings(root);
  for (const f of found) log(`${f.file}${f.line === undefined ? '' : `:${f.line}`}: ${lineOf(f)}`);
  log(
    found.length === 0
      ? 'prose: nothing to fix.'
      : `prose: ${found.length} to fix. The writing guide is in jbhirsh/ci's claude-rules/CLAUDE.md.`,
  );
  return found.length === 0 ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = cli(process.argv.slice(2));
