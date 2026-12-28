import { describe, expect, it } from 'vitest';
import { spawn } from './run.ts';

describe('spawn', () => {
  it('returns status, stdout and stderr, and passes input on', () => {
    const run = spawn(
      process.execPath,
      ['-e', 'process.stdin.pipe(process.stdout);process.stderr.write("e");process.exitCode=3'],
      process.cwd(),
      'in',
    );
    expect(run).toEqual({ status: 3, stdout: 'in', stderr: 'e' });
  });

  it('holds output well past the default buffer', () => {
    const run = spawn(process.execPath, ['-e', 'process.stdout.write("x".repeat(3e6))'], process.cwd());
    expect(run.status).toBe(0);
    expect(run.stdout).toHaveLength(3e6);
  });

  it('throws when the command cannot start', () => {
    expect(() => spawn('definitely-not-a-command-xyz', [], process.cwd())).toThrow(/ENOENT/);
  });
});
