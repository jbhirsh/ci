// cli.ts's command line, as `npm run gif` runs it: calls main, turns failure
// into message and exit 1; imported, runs nothing.

import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runEntry } from './cli.ts';

const ENTRY = fileURLToPath(new URL('./cli.ts', import.meta.url));

// A stand-in for cli.ts's main, so only the entry's own lines run.
const main = vi.fn();

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  main.mockReset();
});

describe('cli.ts as a script', () => {
  it('hands main the arguments after the script, and says why it failed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    main.mockRejectedValueOnce(new Error('no button', { cause: new Error('timed out') }));
    await runEntry(process.argv.slice(2), main);
    expect(process.exitCode).toBe(1);
    expect(main).toHaveBeenCalledWith(process.argv.slice(2));
    expect(error.mock.calls).toEqual([['no button'], ['timed out']]);
  });

  it('prints a failure that is no Error as it is', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    main.mockRejectedValueOnce('stopped');
    await runEntry([], main);
    expect(process.exitCode).toBe(1);
    expect(error.mock.calls).toEqual([['stopped']]);
  });

  it('prints the message alone for an Error with no cause', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    main.mockRejectedValueOnce(new Error('no button'));
    await runEntry([], main);
    expect(process.exitCode).toBe(1);
    expect(error.mock.calls).toEqual([['no button']]);
  });

  it('leaves the exit code alone when main succeeds', async () => {
    main.mockResolvedValueOnce(undefined);
    await runEntry(['flow.ts'], main);
    expect(process.exitCode).toBeUndefined();
  });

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
