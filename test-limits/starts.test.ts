import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { watch } from './starts.ts';

const calls = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const;

describe('watch', () => {
  it('notes the program of every call that starts one, and makes the call', () => {
    const target = Object.fromEntries(calls.map((name) => [name, vi.fn(() => name)])) as never as Parameters<
      typeof watch
    >[0];
    const note = vi.fn();
    watch(target, note);
    for (const name of calls) expect(target[name](`${name}-program`, 1)).toBe(name);
    expect(note.mock.calls.flat()).toEqual(calls.map((name) => `${name}-program`));
  });

  it('keeps what a call promisifies to, and notes that too', async () => {
    const exec = Object.assign(vi.fn(), { [promisify.custom]: vi.fn(() => Promise.resolve({ stdout: 'out' })) });
    const target = Object.fromEntries(calls.map((name) => [name, vi.fn()])) as never as Parameters<typeof watch>[0];
    target.exec = exec;
    const note = vi.fn();
    watch(target, note);
    const run = promisify(target.exec as (command: string, done: () => void) => void);
    await expect(run('git log')).resolves.toEqual({ stdout: 'out' });
    expect(note).toHaveBeenCalledWith('git log');
  });

  it('gives a call that promisifies to nothing of its own none', () => {
    const target = Object.fromEntries(calls.map((name) => [name, vi.fn()])) as never as Parameters<typeof watch>[0];
    watch(target, vi.fn());
    expect(promisify.custom in target.spawn).toBe(false);
  });
});
