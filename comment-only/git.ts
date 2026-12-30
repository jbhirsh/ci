/**
 * Which of the files changed between two commits changed only their comments, read with git.
 * An added, removed or renamed file always counts as a change of code.
 */
import { execFileSync } from 'node:child_process';
import type ts from 'typescript';
import { commentOnly } from './code.ts';
import { requireFromApp } from '../lib/app.ts';
import { createRequire } from 'node:module';
import path from 'node:path';
import { must } from '../lib/must.ts';

/**
 * The TypeScript of the app at `root`, else this repo's, else null (scripts then count as changed). Jobs that must
 * not run PR code give no `root`.
 */
export function typescriptFor(root?: string): typeof ts | null {
  for (const load of [
    () => root && requireFromApp('typescript', path.resolve(root)),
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

/** The files whose mode changed, as a script losing its executable bit. */
function modeChanges(git: (args: string[]) => string, from: string, to: string): Set<string> {
  // `:100755 100644 <blob> <blob> M`, then the path.
  const raw = git(['diff', '--raw', '--no-renames', '-z', from, to]);
  const entries = [...raw.matchAll(/:(\d+) (\d+) [^\0]*\0([^\0]*)/g)];
  return new Set(entries.filter(([, before, after]) => before !== after).map(([, , , file]) => must(file)));
}

/** The changed files that change more than comments. */
export function codeChanges(root: string, from: string, to: string, api = typescriptFor(root)): string[] {
  const git = gitIn(root);
  // git can't show an added or removed file on both sides, so it counts as changed.
  const files = git(['diff', '--name-only', '--no-renames', '-z', from, to]).split('\0').filter(Boolean);
  const modes = modeChanges(git, from, to);
  return files.filter((file) => modes.has(file) || !onlyComments(git, api, from, to, file));
}
