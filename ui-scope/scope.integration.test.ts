import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { copyInto, NO_TIDYING } from '../lib/test-copy.ts';
import { stepOutputs } from '../lib/test-script.ts';
import { harmless, main } from './scope.ts';
import type { Api } from '../lib/comment.ts';

describe('a change of comments alone', () => {
  /** A checkout whose second commit changes a comment in a.ts, the code of b.ts and a mutation setting. */
  function checkout() {
    const root = mkdtempSync(path.join(tmpdir(), 'ui-scope-'));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    const gitIn = (dir: string, ...args: string[]) =>
      execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...NO_TIDYING, ...args], {
        env,
        encoding: 'utf8',
      });
    copyInto(root, 'checkout', (dir) => {
      const commit = (a: string, b: string) => {
        writeFileSync(path.join(dir, 'a.ts'), a);
        writeFileSync(path.join(dir, 'b.ts'), b);
        mkdirSync(path.join(dir, '.github'), { recursive: true });
        writeFileSync(path.join(dir, '.github/ci.json'), JSON.stringify({ mutation: b, probe: {} }));
        gitIn(dir, 'add', '-A');
        gitIn(dir, 'commit', '-qm', 'x');
      };
      gitIn(dir, 'init', '-q', '--template=');
      commit('// long\nconst a = 1;\n', 'const b = 1;\n');
      commit('// short\nconst a = 1;\n', 'const b = 2;\n');
    });
    const [head, base] = gitIn(root, 'rev-list', 'HEAD').trim().split('\n');
    return { root, base, head };
  }

  it('is read from a checkout', () => {
    const { root, base, head } = checkout();
    expect(harmless(root, base, head, ['a.ts', 'b.ts', 'c.ts', '.github/ci.json'])).toEqual([
      'a.ts',
      '.github/ci.json',
    ]);
  });

  it('lets main skip the screenshots of a PR of comments alone', () => {
    const { root, base, head } = checkout();
    vi.stubEnv('GITHUB_OUTPUT', path.join(root, 'out'));
    const api: Api = (_method, route) =>
      route.endsWith('/7') ? { base: { sha: base }, head: { sha: head } } : [{ filename: 'a.ts' }];
    const said: string[] = [];
    const step = { EVENT_NAME: 'pull_request', REPO: 'o/r', PR: '7', COMMENTS: '1', HEAD_DIR: root };
    main(step, api, (line) => said.push(line));
    expect(readFileSync(path.join(root, 'out'), 'utf8')).toMatch(/^ui<<(\S+)\nfalse\n/);
    expect(said).toEqual(['ui-scope: 1 file(s), none that can change a screen: the screenshot and browser jobs skip']);
    vi.unstubAllEnvs();
  });
});

describe('the compare output', () => {
  const step = { EVENT_NAME: 'pull_request', REPO: 'o/r', PR: '7' };
  const ran = (env: Record<string, string>) => {
    const out = stepOutputs();
    vi.stubEnv('GITHUB_OUTPUT', out.file);
    const api: Api = (_method, route) =>
      route.endsWith('/7') ? { base: { sha: 'x' }, head: { sha: 'y' } } : [{ filename: 'src/a.ts' }];
    main({ ...step, ...env }, api, () => {});
    vi.unstubAllEnvs();
    return out.read();
  };

  it('asks for none on the second look, even when it cannot compare', () => {
    expect(ran({ COMMENTS: '1', HEAD_DIR: '/nowhere' })).toEqual({ ui: 'true', compare: 'false' });
  });
});
