/**
 * Which of the files changed between two commits changed only their comments, read with git.
 * An added, removed or renamed file always counts as a change of code.
 */
import { execFileSync } from 'node:child_process';
import type ts from 'typescript';
import { commentOnly } from './code.ts';
import { requireFromApp } from '../lib/app.ts';
import { createRequire } from 'node:module';

/**
 * The TypeScript of the app at `root`, else this repo's, else null: a script then counts as
 * changed. With no `root`, this repo's alone: a job that must run none of a PR's code gives none,
 * as loading a package from the PR's checkout would run it.
 */
export function typescriptFor(root?: string): typeof ts | null {
  for (const load of [
    ...(root === undefined ? [] : [() => requireFromApp('typescript', root)]),
    () => createRequire(import.meta.url)('typescript') as unknown,
  ]) {
    try {
      const api = load() as typeof ts;
      if (typeof api.createSourceFile === 'function') return api;
    } catch {
      // Not installed there.
    }
  }
  return null;
}

export function gitIn(root: string) {
  return (args: string[]) =>
    execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
}

/** Whether `file` differs between the two commits only in comments. */
export function onlyComments(
  git: (args: string[]) => string,
  api: typeof ts | null,
  from: string,
  to: string,
  file: string,
): boolean {
  try {
    return commentOnly(api, file, git(['show', `${from}:${file}`]), git(['show', `${to}:${file}`]));
  } catch {
    return false;
  }
}

/** The changed files that change more than comments. */
export function codeChanges(root: string, from: string, to: string, api = typescriptFor(root)): string[] {
  const git = gitIn(root);
  // git can't show an added or removed file on both sides, so it counts as changed.
  const files = git(['diff', '--name-only', '--no-renames', '-z', from, to]).split('\0').filter(Boolean);
  return files.filter((file) => !onlyComments(git, api, from, to, file));
}
