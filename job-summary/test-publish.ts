// What the unit and integration tests of publish share.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stopTidying } from '../lib/test-copy.ts';
import { BRANCH } from './publish.ts';
import type { Run } from './publish.ts';

export const NOW = Date.parse('2026-10-29T12:00:00Z');

export const made: string[] = [];

export const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'publish-test-'));
  made.push(dir);
  return dir;
};

/**
 * A run's facts.
 */
export const meta = (id: number, created: string) => ({
  id,
  number: id,
  workflow: 'CI',
  branch: 'main',
  sha: 'abcdef1234',
  created,
  url: `https://gh/run/${id}`,
});

/**
 * A bare repo for GitHub, with gh faked and git passed through. `failPushes` throws before git. `fakeGit` skips
 * git (~250 ms a process), so only real-git tests cover failed fetches.
 */
export function setup(
  artifacts: Record<string, string | null>,
  opts: { failPushes?: number; noArtifacts?: boolean; fakeGit?: boolean } = {},
) {
  const remote = temp();
  if (!opts.fakeGit) {
    execFileSync('git', ['init', '-q', '--bare', remote]);
    stopTidying(remote);
  }
  let failures = opts.failPushes ?? 0;
  const calls: string[][] = [];
  const envs: Record<string, string>[] = [];
  const run: Run = (args, cwd, extra = {}) => {
    calls.push(args);
    envs.push(extra);
    if (args[0] === 'gh' && args[1] === 'run') {
      if (opts.noArtifacts) throw new Error('no valid artifacts found to download');
      const dir = args[args.indexOf('--dir') + 1];
      for (const [name, html] of Object.entries(artifacts)) {
        mkdirSync(path.join(dir, name), { recursive: true });
        if (html !== null) writeFileSync(path.join(dir, name, 'report.html'), html);
      }
      return '';
    }
    if (args[0] === 'gh') {
      return JSON.stringify({
        run_number: 77,
        name: 'CI',
        head_branch: 'feat',
        head_sha: 'abcdef1234',
        created_at: '2026-10-29T11:00:00Z',
        html_url: 'https://gh/run/77',
      });
    }
    if (args.includes('push') && failures > 0) {
      failures--;
      throw new Error('stale info');
    }
    if (opts.fakeGit) return '';
    return execFileSync(args[0], args.slice(1), {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, ...extra, GIT_TERMINAL_PROMPT: '0' },
    });
  };
  const env = {
    GITHUB_REPOSITORY: 'jbhirsh/sift',
    RUN_ID: '77',
    GH_TOKEN: 'token',
    REMOTE: remote,
  };
  const tree = () =>
    execFileSync('git', ['-C', remote, 'ls-tree', '-r', '--name-only', BRANCH], {
      encoding: 'utf8',
    })
      .split('\n')
      .filter(Boolean);
  const parents = () =>
    execFileSync('git', ['-C', remote, 'rev-list', '--count', BRANCH], {
      encoding: 'utf8',
    }).trim();
  return { env, run, calls, envs, tree, parents };
}
