// Throwaway app checkouts for mutation tests: temporary git repositories, node_modules linked so
// scripts find Prettier.
//
// Git runs without outside GIT_* variables, since a hook's GIT_DIR would point every command at the
// repository being committed to. Nor does it see the user's config (signing, hooks, aliases).
// `isolateGit` clears them from this process; `repo` does the same for its own git.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyInto, NO_TIDYING } from '../lib/test-copy.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IDENTITY = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};

/**
 * Clears inherited GIT_* variables from this process and sets an identity;
 * returns a function putting them back.
 */
export function isolateGit() {
  const saved = { ...process.env };
  for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) Reflect.deleteProperty(process.env, key);
  Object.assign(process.env, IDENTITY);
  return () => {
    for (const key of Object.keys(process.env)) Reflect.deleteProperty(process.env, key);
    Object.assign(process.env, saved);
  };
}

const made: string[] = [];

/** Removes every repository `repo` made. */
export function cleanRepos() {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/**
 * Writes files under `root`, making their directories.
 */
export function writeFiles(root: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
}

/** A folder that holds `files` and no repository, for code that runs no git. */
export function folder(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'mutation-folder-'));
  made.push(root);
  writeFiles(root, files);
  return root;
}

/**
 * A repository on `main` whose first commit holds `files`, with functions to commit more and run
 * git in it.
 */
export function repo(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'mutation-app-'));
  made.push(root);
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
    ...IDENTITY,
  };
  const gitIn = (cwd: string) => (args: string[]) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const git = (...args: string[]) => gitIn(root)(args);
  const first = { ...files, '.gitignore': 'node_modules\n' };
  copyInto(root, JSON.stringify(first), (dir) => {
    writeFiles(dir, first);
    const inDir = gitIn(dir);
    inDir(['init', '-q', '--template=', '-b', 'main']);
    inDir(['add', '--', ...Object.keys(first)]);
    inDir([...NO_TIDYING, 'commit', '-q', '-m', 'change']);
  });
  symlinkSync(path.join(HERE, '..', 'node_modules'), path.join(root, 'node_modules'));
  const commit = (more: Record<string, string>, remove: string[] = []) => {
    writeFiles(root, more);
    for (const file of remove) git('rm', '-q', file);
    if (Object.keys(more).length > 0) git('add', '--', ...Object.keys(more));
    git('commit', '-q', '--allow-empty', '-m', 'change');
  };
  return { root, git, commit };
}
