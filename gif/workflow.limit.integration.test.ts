// A hung scenario once held a runner for over an hour.
// The record step ends it, with its processes, and says which.
import { spawn, type spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { SCENARIO_LIMIT_MS, runLimited } from './workflow.ts';

describe('runLimited', () => {
  it('gives a scenario five minutes', () => {
    expect(SCENARIO_LIMIT_MS).toBe(300_000);
  });

  it('fails a run past its limit and says so', () => {
    let stuck = 0;
    expect(runLimited('/bin/sh', ['-c', 'exec sleep 30'], process.env, 50, { stuck: () => stuck++ })).toBe(1);
    expect(stuck).toBe(1);
  });

  it('kills all that a stuck run started', async () => {
    // A group started here, so its child is known to be running before the limit is said to pass.
    const script = 'sleep 30 & echo up; wait';
    const run = spawn('/bin/sh', ['-c', script], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    await once(run.stdout, 'data');
    let asked: unknown;
    const timedOut = ((_command: string, _args: string[], options: unknown) => {
      asked = options;
      return { pid: run.pid, status: null, error: Object.assign(new Error(), { code: 'ETIMEDOUT' }) };
    }) as unknown as typeof spawnSync;
    runLimited('cli', [], {}, 50, { stuck: () => {}, spawn: timedOut });
    // closes only once the sleep, which holds the pipe too, has died
    await once(run, 'close');
    expect(asked).toMatchObject({ timeout: 50, killSignal: 'SIGKILL', detached: true });
  });

  it('passes on the exit code of a run that ends by itself, saying nothing', () => {
    let stuck = 0;
    expect(runLimited('/bin/sh', ['-c', 'exit 3'], process.env, undefined, { stuck: () => stuck++ })).toBe(3);
    expect(stuck).toBe(0);
  });
});
