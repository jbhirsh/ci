// cli.ts's command line run as a child process: failure becomes a message and exit 1, and main gets
// the arguments. cli.entry.test.ts checks runEntry in process.

import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ENTRY = fileURLToPath(new URL('./cli.ts', import.meta.url));

describe('cli.ts as a script', () => {
  /** The script's run in an app of its own. */
  const runIn = (...args: string[]) => {
    const app = mkdtempSync(path.join(tmpdir(), 'gif-entry-'));
    const env = { ...process.env, APP_ROOT: app };
    return spawnSync(process.execPath, [ENTRY, ...args], { cwd: app, env, encoding: 'utf8' });
  };

  it('fails with its message and exit code 1', () => {
    const result = runIn();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('one scenario, please');
    expect(result.stderr).toContain('usage: gif <scenario>');
  });

  it('runs main on the arguments after the script', () => {
    // The scenario is taken, so main got the arguments after the script.
    const option = runIn('flow.ts', '--nope');
    expect(option.status).toBe(1);
    expect(option.stderr).toContain("Unknown option '--nope'");
  });
});
