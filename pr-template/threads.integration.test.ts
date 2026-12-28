import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('threads.ts as a script', () => {
  it('prints a usage message and exits 1 under node itself', () => {
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'threads.ts');
    const run = spawnSync(process.execPath, [file, 'frob', 'o/r', '7'], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('usage: threads.ts');
  });
});
