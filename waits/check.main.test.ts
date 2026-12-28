import { describe, expect, it, vi } from 'vitest';
import { committed } from '../lib/test-programs.ts';
import { annotation, cli, treeFindings } from './check.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

describe('cli', () => {
  it('scans tracked files and fails on a finding', () => {
    const root = committed({ 'scripts/a.sh': 'sleep 1\n', 'b.md': 'sleep 1\n' });
    expect(treeFindings(root)).toMatchObject([{ file: 'scripts/a.sh', line: 1 }]);
    const out: string[] = [];
    vi.stubEnv('APP_ROOT', root);
    expect(cli(['--all'], {}, (l) => out.push(l))).toBe(1);
    expect(out).toEqual([annotation(treeFindings(root)[0]!), 'waits: 1 fixed wait(s).']);
    vi.unstubAllEnvs();
  });
});

describe('cli, on a PR', () => {
  it('reads a file GitHub gave no patch for from the checkout', () => {
    vi.stubEnv('APP_ROOT', committed({ 'a.sh': 'sleep 1\n' }));
    const env = { GITHUB_REPOSITORY: 'o/r', PR_NUMBER: '7' };
    expect(
      cli(
        [],
        env,
        () => {},
        () => [{ filename: 'a.sh', status: 'added' }],
      ),
    ).toBe(1);
    vi.unstubAllEnvs();
  });
});
