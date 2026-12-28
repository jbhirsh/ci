import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TOOLS, findSelftests } from './selftests.ts';
import { checkout, made, root } from './test-selftests.ts';

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the command line, as CI runs it', () => {
  const run = (dir: string) =>
    spawnSync(process.execPath, [path.join(dir, 'lib', 'selftests.ts')], { encoding: 'utf8' });

  it('prints the self-tests to run', () => {
    const result = run(root);
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split('\n')).toEqual(findSelftests(root).files);
  });

  it('fails, printing nothing to run, when a listed self-test is missing', () => {
    // Every tool's self-test but sync's, as after a rename the list missed.
    const dir = checkout(TOOLS.filter((t) => t !== 'sync').map((t) => `${t}/selftest.ts`));
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(/^selftests: sync: no selftest\.ts/);
  });
});
