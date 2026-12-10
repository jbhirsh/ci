import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const script = join(import.meta.dirname, 'typecov.sh');

/** Runs `body` in sh with the helper sourced and an `npm` that exits `status` after printing `says`. */
function run(status: number, says: string, body: string) {
  const bin = mkdtempSync(join(tmpdir(), 'typecov-'));
  writeFileSync(join(bin, 'npm'), `#!/bin/sh\necho "${says}"\nexit ${status}\n`);
  chmodSync(join(bin, 'npm'), 0o755);
  return spawnSync('sh', ['-c', `. "${script}"\n${body}`], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
}

describe('typecov.sh', () => {
  it('passes when type coverage passes', () => {
    const r = run(0, 'ok', 'typecov_start; typecov_wait; typecov_stop');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('✔ pre-push: type coverage');
  });

  it('prints the findings and fails when type coverage fails', () => {
    const r = run(1, 'src/a.ts:1:1: foo', 'typecov_start; typecov_wait || exit 7; typecov_stop');
    expect(r.status).toBe(7);
    expect(r.stdout).toContain('src/a.ts:1:1: foo');
    expect(r.stdout).toContain('✖ pre-push: type coverage failed');
  });

  it('waits for nothing when it was never started', () => {
    expect(run(1, 'x', 'typecov_wait').status).toBe(0);
  });

  it('is plain sh', () => {
    expect(() => execFileSync('sh', ['-n', script])).not.toThrow();
  });
});
