// The stand-in programs answer as Node's own `node:child_process` and git do.
import * as real from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { childProcess, committed, program } from './test-programs.ts';

/** What a call returned or threw, without the parts that name a process. */
function ended(call: () => unknown) {
  try {
    return { returned: call() };
  } catch (error) {
    const { code, status, stdout, stderr, message } = error as Record<string, unknown>;
    return { code, status, stdout, stderr, message };
  }
}

describe('the stand-in programs', () => {
  it.each([
    ['prints text', 'printf hi', { encoding: 'utf8' }],
    ['prints bytes', 'printf hi', {}],
    ['fails, saying why', 'printf part; printf broke >&2; exit 3', { encoding: 'utf8', stdio: 'pipe' }],
    ['prints as much as Node takes', 'head -c 1048576 /dev/zero', { encoding: 'utf8' }],
  ] as const)('end as a real one that %s', (_, script, options) => {
    const said = real.spawnSync('sh', ['-c', script], { encoding: 'utf8' });
    program('sh', () => ({ status: said.status!, stdout: said.stdout, stderr: said.stderr }));
    const args = ['-c', script];
    expect(ended(() => childProcess.execFileSync('sh', args, options))).toEqual(
      ended(() => real.execFileSync('sh', args, options)),
    );
  });

  it.each([
    // One that never ends by itself: any other can exit before Node kills it.
    ['prints more than Node takes', 'sh', ['-c', 'exec cat /dev/zero'], 'ENOBUFS', undefined],
    ['is missing', 'no-such-program', [], 'ENOENT', undefined],
    ['starts in a folder that is gone', 'sh', ['-c', ''], 'ENOENT', { cwd: '/no/such/folder' }],
  ])('fail as a real one that %s', (_, name, args, code, options) => {
    program('sh', () => '\0'.repeat(1024 * 1024 + 1));
    for (const { execFileSync, spawnSync } of [real, childProcess]) {
      expect(() => execFileSync(name, args, options)).toThrow(`spawnSync ${name} ${code}`);
      const { error, status, stdout } = spawnSync(name, args, options);
      expect(error).toMatchObject({ code });
      expect([status, stdout === undefined]).toEqual([null, code === 'ENOENT']);
    }
  });

  it('answer a promise as text, or refuse it', async () => {
    program('sh', (args) => (args[1] === 'exit 3' ? { status: 3 } : 'hi'));
    for (const { execFile } of [real, childProcess]) {
      const run = promisify(execFile as typeof real.execFile);
      expect((await run('sh', ['-c', 'printf hi'])).stdout).toBe('hi');
      await expect(run('sh', ['-c', 'exit 3'])).rejects.toMatchObject({
        message: 'Command failed: sh -c exit 3\n',
        code: 3,
        stdout: '',
      });
      await expect(run('no-such-program', [])).rejects.toMatchObject({
        message: 'spawn no-such-program ENOENT',
        code: 'ENOENT',
      });
    }
  });

  it('list and show committed files as git does', () => {
    const root = committed({ 'b.txt': 'two\n', 'a/a.txt': 'one\n' });
    const git = (...args: string[]) => real.execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
    git('init', '-q');
    git('add', 'b.txt', 'a/a.txt');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'files');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    for (const args of [
      ['ls-files', '-z'],
      ['show', 'origin/main:a/a.txt'],
    ]) {
      expect(childProcess.execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' })).toBe(git(...args));
    }
    const elsewhere = mkdtempSync(path.join(tmpdir(), 'no-repo-'));
    for (const { spawnSync } of [real, childProcess]) {
      expect(spawnSync('git', ['-C', root, 'show', 'origin/main:none']).status).toBe(128);
      expect(spawnSync('git', ['-C', elsewhere, 'ls-files', '-z']).status).toBe(128);
    }
  });
});
