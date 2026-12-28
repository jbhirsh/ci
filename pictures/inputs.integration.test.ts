import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { env } from './test-inputs.ts';

describe('node pictures/inputs.ts', () => {
  const script = path.join(import.meta.dirname, 'inputs.ts');
  const run = (values: Record<string, string>) =>
    spawnSync(process.execPath, [script], {
      env: { PATH: process.env.PATH, NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE, ...values },
      encoding: 'utf8',
    });

  it('exits 0 for good inputs', () => {
    expect(run(env).status).toBe(0);
  });

  it('exits 1 saying what is wrong', () => {
    const bad = run({ ...env, HOST_PR: '' });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('pictures: HOST_PR is the number of a PR');
  });
});
