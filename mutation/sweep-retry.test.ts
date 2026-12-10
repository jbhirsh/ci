import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stepOutputs } from '../lib/test-script.ts';
import { allLost, lost, main, MARKER, rerun, shardsIn } from './sweep-retry.ts';

/** A download directory holding one directory per name. */
function downloads(...names: string[]): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'retry-'));
  for (const name of names) mkdirSync(path.join(dir, name));
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('shardsIn', () => {
  it("reads the shard numbers of the prefix's directories, and nothing else", () => {
    const dir = downloads('stryker-sweep-log-1', 'stryker-sweep-log-12', 'mutation-results');
    expect(shardsIn(dir, 'stryker-sweep-log-')).toEqual(new Set([1, 12]));
  });

  it('is empty when nothing was downloaded', () => {
    expect(shardsIn(path.join(tmpdir(), 'never-made'), 'stryker-sweep-log-')).toEqual(new Set());
  });
});

describe('allLost', () => {
  it('holds when every shard missing its results also left no log', () => {
    expect(allLost(3, new Set([1, 3]), new Set([1, 3]))).toBe(true);
    expect(allLost(3, new Set([1]), new Set([1]))).toBe(true);
  });

  it('fails when a shard that ran Stryker failed, even beside a lost one', () => {
    expect(allLost(3, new Set([1, 2]), new Set([1]))).toBe(false);
    expect(allLost(3, new Set([2]), new Set([]))).toBe(false);
  });

  it('fails when every shard reported (a low score is never run again)', () => {
    expect(allLost(2, new Set([1, 2]), new Set([1, 2]))).toBe(false);
  });

  it('counts shards from 1 to the count', () => {
    expect(allLost(2, new Set([1, 2]), new Set([0, 1]))).toBe(false);
    expect(allLost(2, new Set([2, 3]), new Set([2, 3]))).toBe(true);
  });
});

describe('lost', () => {
  const logs = downloads('stryker-sweep-log-1');
  const results = downloads('stryker-sweep-results-1');

  it('asks for a re-run on the first attempt when the failed shards are lost', () => {
    expect(lost([logs, results, '2'], { RUN_ATTEMPT: '1' })).toBe(true);
  });

  it('never on a later attempt', () => {
    expect(lost([logs, results, '2'], { RUN_ATTEMPT: '2' })).toBe(false);
    expect(lost([logs, results, '2'], {})).toBe(false);
  });

  it('not when every shard reported', () => {
    expect(lost([logs, results, '1'], { RUN_ATTEMPT: '1' })).toBe(false);
  });

  it('not when it is given nothing', () => {
    expect(lost([], { RUN_ATTEMPT: '1' })).toBe(false);
  });
});

describe('rerun', () => {
  const env = { GITHUB_REPOSITORY: 'o/r', RUN_ID: '7', RUN_ATTEMPT: '1', CONCLUSION: 'failure' };
  const run = 'repos/o/r/actions/runs/7';

  it('re-runs the failed jobs of a first attempt that left the marker', () => {
    const call = vi.fn((args: string[]) => (args.includes('-X') ? '' : `${MARKER}\n`));
    expect(rerun(env, call)).toMatch(/run again/);
    expect(call.mock.calls).toEqual([
      [['api', `${run}/artifacts?name=${MARKER}`, '--jq', '.artifacts[].name']],
      [['api', '-X', 'POST', `${run}/rerun-failed-jobs`]],
    ]);
  });

  it('leaves a run without the marker', () => {
    const call = vi.fn(() => '');
    expect(rerun(env, call)).toMatch(/reason of its own/);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('only matches the marker whole', () => {
    const call = vi.fn(() => `${MARKER}-old\n`);
    expect(rerun(env, call)).toMatch(/reason of its own/);
  });

  it('leaves a later attempt, and a run that did not fail, without asking GitHub', () => {
    const call = vi.fn(() => MARKER);
    expect(rerun({ ...env, RUN_ATTEMPT: '2' }, call)).toBe('Not run again: attempt 2, failure.');
    expect(rerun({ ...env, CONCLUSION: 'cancelled' }, call)).toBe(
      'Not run again: attempt 1, cancelled.',
    );
    expect(rerun({}, call)).toBe('Not run again: attempt ?, no conclusion.');
    expect(call).not.toHaveBeenCalled();
  });

  it('names an empty repository and run when the environment lacks them', () => {
    const call = vi.fn<(args: string[]) => string>(() => '');
    rerun({ RUN_ATTEMPT: '1', CONCLUSION: 'failure' }, call);
    expect(call.mock.calls[0]?.[0]?.[1]).toBe(`repos//actions/runs//artifacts?name=${MARKER}`);
  });
});

describe('main', () => {
  it('writes the lost step output', () => {
    const out = stepOutputs();
    vi.stubEnv('GITHUB_OUTPUT', out.file);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const logs = downloads();
    expect(main(['lost', logs, logs, '1'], { RUN_ATTEMPT: '1' })).toBe(0);
    expect(out.read().retry).toBe('true');
    expect(log).toHaveBeenCalledWith('Every failed shard lost its runner: asking for a re-run.');
    expect(main(['lost', logs, logs, '1'], { RUN_ATTEMPT: '2' })).toBe(0);
    expect(out.read().retry).toBe('false');
    expect(log).toHaveBeenLastCalledWith('No re-run.');
    vi.unstubAllEnvs();
  });

  it('runs rerun with the call it is given', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(main(['rerun'], {}, () => '')).toBe(0);
    expect(log).toHaveBeenCalledWith('Not run again: attempt ?, no conclusion.');
  });

  it('refuses any other mode', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(main([], {})).toBe(2);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Usage: sweep-retry.ts'));
  });
});

describe('as a script', () => {
  it('runs main on the arguments after its own path', async () => {
    const argv = process.argv;
    const exitCode = process.exitCode;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('RUN_ATTEMPT', '2');
    vi.stubEnv('CONCLUSION', 'failure');
    // `rerun` only after the script's path: a run that took argv whole
    // would read argv[0] as the mode and refuse it.
    process.argv = ['node', fileURLToPath(new URL('./sweep-retry.ts', import.meta.url)), 'rerun'];
    try {
      vi.resetModules();
      await import('./sweep-retry.ts');
      expect(process.exitCode).toBe(0);
      expect(log).toHaveBeenCalledWith('Not run again: attempt 2, failure.');
    } finally {
      process.argv = argv;
      process.exitCode = exitCode;
      vi.unstubAllEnvs();
    }
  });
});
