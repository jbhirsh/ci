// cli.ts started as a child process, through a symlink: it still runs. cli.entry.test.ts checks its
// output and exit codes in process.

import { mkdtempSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url));

describe('cli.ts as a command', () => {
  it('runs when started through a symlink to it, instead of silently doing nothing', () => {
    const link = path.join(mkdtempSync(path.join(tmpdir(), 'cli-link-')), 'cli.ts');
    symlinkSync(CLI, link);
    const run = spawnSync(process.execPath, [link], { encoding: 'utf8' });
    expect(run.stderr).toContain('usage: node visual-review/mock-check/cli.ts');
    expect(run.status).toBe(2);
  });
});
