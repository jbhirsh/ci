import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { annotation, cli, prFiles, treeFindings } from './check.ts';

/** A throwaway checkout with these files tracked. */
function checkout(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'waits-'));
  execFileSync('git', ['init', '-q', root]);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  execFileSync('git', ['-C', root, 'add', ...Object.keys(files)]);
  return root;
}

describe('treeFindings and cli', () => {
  it('opens only the files it scans', () => {
    const root = checkout({ 'gone.md': 'x', 'a.sh': 'true\n' });
    unlinkSync(path.join(root, 'gone.md'));
    expect(treeFindings(root)).toEqual([]);
  });

  it('scans tracked files and fails on a finding', () => {
    const root = checkout({ 'scripts/a.sh': 'sleep 1\n', 'b.md': 'sleep 1\n' });
    expect(treeFindings(root)).toMatchObject([{ file: 'scripts/a.sh', line: 1 }]);
    const out: string[] = [];
    vi.stubEnv('APP_ROOT', root);
    expect(cli(['--all'], {}, (l) => out.push(l))).toBe(1);
    expect(out).toEqual([annotation(treeFindings(root)[0]!), 'waits: 1 fixed wait(s).']);
    vi.unstubAllEnvs();
  });
});

describe('the command line', () => {
  const run = (args: string[], env: Record<string, string>, cwd: string) =>
    spawnSync(process.execPath, [path.join(import.meta.dirname, 'check.ts'), ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, APP_ROOT: cwd, ...env },
    });

  it('exits 1 on a finding', () => {
    const result = run(['--all'], {}, checkout({ 'a.sh': 'sleep 1\n' }));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('waits: 1 fixed wait(s).');
  });

  it("reads the PR's files with gh", () => {
    const bin = mkdtempSync(path.join(tmpdir(), 'waits-gh-'));
    const patch = JSON.stringify([{ filename: 'a.sh', status: 'added', patch: '@@ -0,0 +1 @@\n+sleep 1' }]);
    writeFileSync(
      path.join(bin, 'gh'),
      `#!/bin/sh\n[ "$1 $2" = "api repos/o/r/pulls/7/files?per_page=100&page=1" ] || exit 2\ncat <<'END'\n${patch}\nEND\n`,
    );
    chmodSync(path.join(bin, 'gh'), 0o755);
    const env = { PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r', PR_NUMBER: '7' };
    expect(run([], env, bin).stdout).toContain('::error file=a.sh,line=1');
    vi.stubEnv('PATH', env.PATH);
    expect(prFiles('o/r', '7')).toMatchObject([{ filename: 'a.sh' }]);
    // Past Node's 1 MiB default for a child's output, as a large PR's patches are.
    const big = JSON.stringify([{ filename: 'b'.repeat(1 << 21), status: 'added' }]);
    writeFileSync(path.join(bin, 'big.json'), big);
    writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\ncat '${path.join(bin, 'big.json')}'\n`);
    expect(prFiles('o/r', '7')).toHaveLength(1);
    vi.unstubAllEnvs();
  });
});

describe('cli, on a PR', () => {
  it('reads a file GitHub gave no patch for from the checkout', () => {
    vi.stubEnv('APP_ROOT', checkout({ 'a.sh': 'sleep 1\n' }));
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
