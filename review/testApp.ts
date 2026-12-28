// Test helper (not a test): throwaway git app with `origin/main`, for tree and ref settings.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { copyInto, NO_TIDYING } from '../lib/test-copy.ts';

/**
 * @param files repo-relative path → content
 * @returns the checkout's root
 */
export function testApp(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'app-'));
  const all = { 'package.json': '{}', ...files };
  copyInto(root, JSON.stringify(all), (dir) => {
    writeFiles(dir, all);
    const git = (...args: string[]) => appGit(dir, ...args);
    git('init', '-q', '--template=', '-b', 'main');
    git('add', '--', ...Object.keys(all));
    git('commit', '-q', '--no-gpg-sign', '-m', 'app');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  });
  return root;
}

/** The same files in a folder with no repository, for a test whose code reads only files. */
export function testFolder(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'app-'));
  writeFiles(root, { 'package.json': '{}', ...files });
  return root;
}

/**
 * git in a test app as a fixed author, without hooks' GIT_* variables (they'd hit this repo).
 * Returns its output. Commits use `--no-gpg-sign`.
 */
export function appGit(root: string, ...args: string[]): string {
  return execFileSync('git', ['-C', root, ...NO_TIDYING, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      ...gitEnv(),
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    },
  });
}

/**
 * Writes files under a root, making their folders.
 */
export function writeFiles(root: string, files: Record<string, string>) {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
}

/** The environment less any GIT_* a hook running the tests left behind. */
function gitEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
}
