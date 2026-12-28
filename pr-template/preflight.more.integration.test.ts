// More preflight.ts cases: what `realRun` returns for a program's output, failure and timeout.

import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { realRun } from './preflight.ts';

describe('realRun', () => {
  const node = process.execPath;

  it('runs a program in a directory and returns its status and both outputs', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'run-'));
    const out = await realRun(
      node,
      ['-e', 'console.log(process.cwd()); console.error("err"); process.exitCode = 3'],
      dir,
      30_000,
    );
    expect(out.status).toBe(3);
    expect(out.output).toMatch(/\n?err\n$/);
    expect(out.output.split('\n')[0]).toBe(realpathSync(dir));
  });

  it('takes more than a megabyte of output', async () => {
    const out = await realRun(node, ['-e', 'process.stdout.write("x".repeat(2e6))'], tmpdir(), 30_000);
    expect(out.status).toBe(0);
    expect(out.output).toHaveLength(2e6);
  });

  it('gives no status for a program that cannot start', async () => {
    const missing = await realRun('/nonexistent/program', [], tmpdir(), 30_000);
    expect(missing.status).toBeNull();
    expect(missing.output).toContain('ENOENT');
    expect(missing.output).not.toContain('null');
  });

  it('gives no status for a program stopped by its timeout', async () => {
    const slow = await realRun(node, ['-e', 'setInterval(() => {}, 1000)'], tmpdir(), 50);
    expect(slow.status).toBeNull();
    expect(slow.output).toContain('Command failed');
  });
});
