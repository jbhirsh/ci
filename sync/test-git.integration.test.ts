// The fake git against real git. One script of every command it answers runs on both. Each answer
// must match. Real git runs once, before the tests.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gitIn } from './sync.ts';
import { fakeGitWorld, PERSON } from './test-git.ts';
import type { Git } from './sync.ts';

type World = {
  /** git in the bare remote, and in an empty repository that fetches from it */
  remote: Git;
  local: Git;
  url: string;
  /** puts these commits on the remote's main */
  seed: () => void;
};

const env = PERSON;

/** Every command, its answers in order, with a refused one as its stderr's reason. */
function script({ remote, local, url, seed }: World): string[] {
  const answers: string[] = [];
  const say = (git: Git, args: string[], options: Parameters<Git>[1] = {}) => {
    try {
      const out = git(args, { env, ...options });
      answers.push(`${args.join(' ').replaceAll(url, 'URL')} → ${out}`);
      return out.trim();
    } catch (error) {
      const why = /\((stale info|non-fast-forward)\)/.exec(String((error as { stderr?: unknown }).stderr));
      const reason = why ? `: ${why[1]}` : '';
      answers.push(`${args[0]} refused${reason}`);
      return '';
    }
  };
  seed();
  const base = say(remote, ['rev-parse', 'main']);
  say(local, ['init', '-q']);
  say(local, ['config', 'remote.origin.url', url]);
  say(local, ['ls-remote', url, 'refs/heads/main']);
  say(local, ['ls-remote', url, 'refs/heads/none']);
  say(local, ['fetch', '-q', 'origin', base]);
  say(local, ['cat-file', 'blob', `${base}:w/a.yml`]);
  say(local, ['cat-file', 'blob', `${base}:w/none.yml`]);
  say(local, ['read-tree', base]);
  const blob = say(local, ['hash-object', '-w', '--stdin'], { input: 'new\n' });
  say(local, ['ls-tree', base, '--', 'w/a.yml']);
  say(local, ['ls-tree', base, '--', 'none']);
  say(local, ['ls-tree', base, '--', 'w']);
  say(local, ['ls-tree', base, '--', 'w-b/none']);
  say(local, ['update-index', '--add', '--cacheinfo', `100755,${blob},w/a.yml`]);
  say(local, ['update-index', '--add', '--cacheinfo', `100644,${blob},w.yml`]);
  say(local, ['update-index', '--add', '--cacheinfo', `100644,${blob},link`]);
  say(local, ['update-index', '--force-remove', 'w-b']);
  const tree = say(local, ['write-tree', '--missing-ok']);
  const head = say(local, ['commit-tree', tree, '-p', base, '-m', 'subject', '-m', 'body']);
  say(local, ['push', '--atomic', '--force-with-lease=refs/heads/side:', url, `${head}:refs/heads/side`]);
  say(local, ['push', '--atomic', '--force-with-lease=refs/heads/side:', url, `${base}:refs/heads/side`]);
  // A lease on another ref covers nothing: only a fast-forward moves this one.
  say(local, ['push', '--atomic', '--force-with-lease=refs/heads/other:', url, `${base}:refs/heads/side`]);
  say(remote, ['rev-parse', 'refs/heads/side']);
  say(remote, ['rev-parse', `${head}^{tree}`]);
  say(remote, ['merge-base', 'main', head]);
  say(remote, ['rev-list', '--count', `${base}..${head}`]);
  say(remote, ['rev-list', '--count', `${head}..${base}`]);
  say(remote, ['diff', '--raw', '--no-renames', '--abbrev=40', base, head]);
  say(remote, ['diff', '--raw', '--no-renames', '--abbrev=40', head, base]);
  say(remote, ['diff', '--name-status', base, head]);
  say(remote, ['ls-tree', tree]);
  say(remote, ['ls-tree', base]);
  say(remote, ['show', `${head}:w/a.yml`]);
  say(remote, ['show', '--name-only', '--format=', head]);
  say(remote, ['log', '--reverse', '--format=%P|%s', `${base}..refs/heads/side`]);
  say(remote, ['update-ref', 'refs/heads/other', base]);
  say(remote, ['rev-parse', 'refs/heads/other']);
  say(remote, ['update-ref', '-d', 'refs/heads/other']);
  say(remote, ['rev-parse', 'refs/heads/other']);
  say(local, ['push', '--atomic', `--force-with-lease=refs/heads/side:${head}`, url, ':refs/heads/side']);
  say(local, ['ls-remote', url, 'refs/heads/side']);
  return answers;
}

const FILES = { 'w/a.yml': 'old\n', 'w-b': 'b\n', link: { mode: '120000', content: 'w-b' } };

let dir = '';
let real: string[] = [];
let fake: string[] = [];

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'test-git-'));
  const [bare, work, local] = ['bare', 'work', 'local'].map((name) => path.join(dir, name));
  const run = gitIn(dir);
  run(['init', '-q', '--bare', '-b', 'main', bare]);
  run(['init', '-q', '-b', 'main', work]);
  run(['init', '-q', '-b', 'main', local]);
  const url = `file://${bare}`;
  const realLocal = gitIn(local);
  real = script({
    remote: gitIn(bare),
    local: (args, options) => realLocal(['-c', 'protocol.file.allow=always', ...args], options),
    url,
    seed: () => {
      writeFileSync(path.join(work, 'w-b'), 'b\n');
      const inWork = gitIn(work);
      const link = inWork(['hash-object', '-w', '--stdin'], { input: 'w-b' }).trim();
      const old = inWork(['hash-object', '-w', '--stdin'], { input: 'old\n' }).trim();
      inWork(['add', '-f', 'w-b']);
      inWork(['update-index', '--add', '--cacheinfo', `120000,${link},link`]);
      inWork(['update-index', '--add', '--cacheinfo', `100644,${old},w/a.yml`]);
      inWork(['commit', '-q', '--no-gpg-sign', '-m', 'app'], { env });
      inWork(['push', '-q', url, 'main']);
    },
  });
  const world = fakeGitWorld();
  fake = script({
    remote: world.gitIn('fake://bare'),
    local: world.gitIn('local'),
    url: 'fake://bare',
    seed: () => world.repo('fake://bare').commit(FILES),
  });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the fake git', () => {
  it('answers each command as git does, ids and all', () => {
    expect(fake).toEqual(real);
  });

  it('compared answers that were not empty or all refusals', () => {
    expect(real.filter((answer) => answer.includes(' refused'))).toEqual([
      'cat-file refused',
      'push refused: stale info',
      'push refused: non-fast-forward',
      'rev-parse refused',
    ]);
    expect(real).toHaveLength(42);
  });

  it('refuses a command it has no answer for', () => {
    expect(() => fakeGitWorld().gitIn('x')(['gc'])).toThrow('the fake git has no gc');
  });
});
