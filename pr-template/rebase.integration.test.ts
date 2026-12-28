import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { shIn } from './describe.ts';
import { needlessRebase } from './rebase.ts';

/** A clone whose main moved on by `theirs`, after a branch's commits each wrote one of `mine` to `a.txt`. */
function moved(theirs: { file: string; text: string }, mine = [LINES.with(4, 'mine').join('\n')]) {
  const root = mkdtempSync(path.join(tmpdir(), 'rebase-'));
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'a',
    GIT_AUTHOR_EMAIL: 'a@b.c',
    GIT_COMMITTER_NAME: 'a',
    GIT_COMMITTER_EMAIL: 'a@b.c',
  };
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const commit = (file: string, text: string) => {
    writeFileSync(path.join(root, file), text);
    git('add', file);
    git('commit', '-qm', file);
  };
  git('init', '-qb', 'main');
  git('remote', 'add', 'origin', root);
  commit('a.txt', LINES.join('\n'));
  git('checkout', '-qb', 'feature');
  for (const text of mine) commit('a.txt', text);
  const old = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  commit(theirs.file, theirs.text);
  git('fetch', '-q', 'origin', 'main:refs/remotes/origin/main');
  git('checkout', '-q', 'feature');
  const api = (_: string, route: string) =>
    route.includes('/pulls?')
      ? [{ number: 7, base: { ref: 'main' }, head: { sha: old }, user: { login: 'j' } }]
      : route.includes('/check-runs?')
        ? { check_runs: [] }
        : route.includes('/status?')
          ? { statuses: [] }
          : [];
  return { git, commit, ask: () => needlessRebase({ sh: shIn(root, env), api }, 'o/r', 'feature') };
}

const LINES = Array.from({ length: 12 }, (_, i) => `line ${i}`);

describe('needlessRebase, on a real checkout', () => {
  it('refuses a rebase onto a main that moved the same lines down', () => {
    const { git, commit, ask } = moved({ file: 'a.txt', text: ['new', ...LINES].join('\n') });
    expect(ask()).toBeNull();
    git('rebase', '-q', 'main');
    expect(ask()).toMatch(/only moves #7/);
    commit('b.txt', 'more');
    expect(ask()).toBeNull();
  });

  it('lets a rebase that solved a conflict go', () => {
    const { git, ask } = moved({ file: 'a.txt', text: LINES.with(4, 'theirs').join('\n') });
    git('rebase', '-q', '-X', 'theirs', 'main');
    expect(ask()).toBeNull();
  });

  it('lets a rebase go when one commit conflicts, though the whole diff merges', () => {
    const { git, commit, ask } = moved({ file: 'a.txt', text: LINES.with(7, 'theirs').join('\n') }, [
      LINES.with(7, 'tried').join('\n'),
      LINES.with(0, 'mine').join('\n'),
    ]);
    expect(git('merge-tree', '--write-tree', 'main', 'feature')).toMatch(/^[0-9a-f]{40}$/);
    // As someone solving it by hand would leave it: the same diff, on the new main.
    git('checkout', '-qB', 'feature', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'a.txt');
    commit('a.txt', LINES.with(7, 'theirs').with(0, 'mine').join('\n'));
    expect(ask()).toBeNull();
  });
});
