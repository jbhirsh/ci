// Reads many of a repository's files at once with git, which makes no API requests. Read one
// request each, a big PR's test files used up the job token's 1,000 an hour.
//
// It fetches into an empty repository of its own and checks nothing out.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** git's output, run in `dir`. */
export type Git = (dir: string, args: string[]) => string;

/** git, signed in as GH_TOKEN. The token goes by environment, as a command line shows in errors. */
export const git: Git = (dir, args) => {
  const token = process.env.GH_TOKEN;
  const auth = token
    ? {
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
      }
    : {};
  // A hook's GIT_DIR would outrank `-C`, and write into the repository it runs in.
  const inherited: NodeJS.ProcessEnv = { ...process.env };
  delete inherited.GIT_DIR;
  delete inherited.GIT_WORK_TREE;
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 120_000,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...inherited, ...auth, GIT_TERMINAL_PROMPT: '0' },
  });
};

/** A file to read: a blob by its sha, or a path at a commit. */
export type Want = { sha: string } | { commit: string; path: string };

/**
 * The text of each file wanted, in order. Fetches the commits without their files, then only the
 * blobs wanted.
 */
export function texts(repo: string, wants: readonly Want[], run: Git = git): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), 'test-files-'));
  try {
    const url = `https://github.com/${repo}.git`;
    const fetch = (objects: string[]) => {
      if (objects.length === 0) return;
      run(dir, ['fetch', '-q', '--no-tags', '--depth=1', '--filter=blob:none', url, ...objects]);
    };
    run(dir, ['init', '-q', '--bare']);
    fetch([...new Set(wants.flatMap((w) => ('commit' in w ? [w.commit] : [])))]);
    const shas = wants.map((w) => ('commit' in w ? run(dir, ['rev-parse', `${w.commit}:${w.path}`]).trim() : w.sha));
    fetch([...new Set(shas)]);
    return shas.map((sha) => run(dir, ['cat-file', 'blob', sha]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
