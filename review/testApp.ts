// Test helper (not a test): a throwaway app checkout with the files given,
// committed to a git repo whose `origin/main` holds them, so tests can read
// settings both from the working tree and from a ref.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * @param files repo-relative path → content
 * @returns the checkout's root
 */
export function testApp(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'app-'));
  const all = { 'package.json': '{}', ...files };
  writeFiles(root, all);
  const git = (...args: string[]) => appGit(root, ...args);
  git('init', '-q', '-b', 'main');
  git('add', '--', ...Object.keys(all));
  git('commit', '-q', '--no-gpg-sign', '-m', 'app');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return root;
}

/**
 * git in a test app, as a fixed author, with none of the GIT_* variables a
 * hook running the tests left behind (they would point it at this repo).
 * Returns what it printed. A commit takes `--no-gpg-sign`, as a signing
 * setting in the user's own config would otherwise apply.
 */
export function appGit(root: string, ...args: string[]): string {
  return execFileSync('git', ['-C', root, ...args], {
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
