// workflow.ts edges with real git: exact messages, outputs and arguments.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { main, readManifest } from './workflow.ts';
import { HEAD, folder, saved } from './test-workflow-mutants.ts';

/** A real git checkout of `files`, committed; returns its root and the commit. */
function gitRepo(files: Record<string, string>) {
  const root = folder(files);
  const git = (...args: string[]) =>
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
      cwd: root,
      encoding: 'utf8',
    });
  git('init', '-q');
  const commit = (message: string) => {
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD').stdout.trim();
  };
  return { root, git, commit };
}

describe('main', () => {
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  describe('changed', () => {
    const base = 'b'.repeat(40);
    const pr = (output: string) => ({
      GITHUB_OUTPUT: output,
      EVENT_NAME: 'pull_request',
      PR: '12',
      BASE_SHA: base,
      HEAD_SHA: HEAD,
    });

    it("asks git in the app's checkout", async () => {
      const repo = gitRepo({
        '.github/ci.json': JSON.stringify({ gif: { scenarios: 'scripts/gif-scenarios' } }),
        'README.md': 'x',
      });
      const first = repo.commit('first');
      mkdirSync(path.join(repo.root, 'scripts/gif-scenarios'), { recursive: true });
      writeFileSync(path.join(repo.root, 'scripts/gif-scenarios/new.ts'), 'x');
      const second = repo.commit('second');
      process.env.APP_ROOT = repo.root;
      const out = path.join(repo.root, '..', `out-${path.basename(repo.root)}`);
      await main(['changed'], {
        env: { ...pr(out), BASE_SHA: first, HEAD_SHA: second },
        log: () => {},
      });
      expect(readFileSync(out, 'utf8')).toBe(
        `pr=12\nscenarios=scripts/gif-scenarios/new.ts\nhead=${second}\nautomatic=true\nrecord=true\ncompare=true\n`,
      );
    });

    it('says which command failed and how, from the end of what it printed', async () => {
      const repo = gitRepo({ '.github/ci.json': JSON.stringify({ gif: { scenarios: 's' } }) });
      repo.commit('first');
      process.env.APP_ROOT = repo.root;
      await expect(main(['changed'], { env: pr(path.join(repo.root, 'o')), log: () => {} })).rejects.toThrow(
        /^pr-gif: git merge-base b{40} a{40} failed: .+/,
      );
    });
  });

  describe('record', () => {
    const env = { PR: '7', SCENARIOS: 'a.ts' };

    it("takes the checkout's own commit when no head is given", async () => {
      const repo = gitRepo({ '.github/ci.json': '{}' });
      const commit = repo.commit('first');
      process.env.APP_ROOT = repo.root;
      await main(['record'], { env, run: () => 0, log: () => {} });
      expect(readManifest(readFileSync(path.join(repo.root, 'pr-gif', 'pr-gif.json'))).head).toBe(commit);
    });
  });
});
