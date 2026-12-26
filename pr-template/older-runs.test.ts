import { describe, expect, it, vi } from 'vitest';
import { deleteOlder, older } from './older-runs.ts';

const run = (id: number, status = 'completed', head_branch = 'mine') => ({ id, status, head_branch });
const env = { GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '30', HEAD_SHA: 'abc', HEAD_REF: 'mine' };

/** An API holding these runs; `refuse` names ids whose delete fails. */
const api = (runs: ReturnType<typeof run>[], refuse: number[] = []) =>
  vi.fn((method: string, route: string) => {
    if (method === 'DELETE') {
      if (refuse.includes(Number(route.split('/').at(-1)))) throw new Error('403');
      return null;
    }
    return route.includes('/workflows/') ? { workflow_runs: runs } : { workflow_id: 7 };
  });

describe('older', () => {
  it('keeps this run, newer ones, unfinished ones and another branch', () => {
    const runs = [run(10), run(20, 'in_progress'), run(21, 'completed', 'other'), run(30), run(40)];
    expect(older(runs, 30, 'mine')).toEqual([10]);
  });
});

describe('deleteOlder', () => {
  it("deletes this workflow's older runs for the head", () => {
    const calls = api([run(10), run(20), run(30)]);
    expect(deleteOlder(calls, env, () => {})).toEqual([10, 20]);
    expect(calls).toHaveBeenCalledWith(
      'GET',
      'repos/o/r/actions/workflows/7/runs?head_sha=abc&event=pull_request&per_page=100&page=1',
    );
    expect(calls).toHaveBeenCalledWith('DELETE', 'repos/o/r/actions/runs/10');
  });

  it('warns about a run it cannot delete and deletes the rest', () => {
    const log = vi.fn();
    expect(deleteOlder(api([run(10), run(20)], [10]), env, log)).toEqual([20]);
    expect(log).toHaveBeenCalledWith('::warning::older-runs: run 10 stays: Error: 403');
  });

  it('warns rather than failing when the runs cannot be read', () => {
    const log = vi.fn();
    const down = () => {
      throw new Error('502');
    };
    expect(deleteOlder(down, env, log)).toEqual([]);
    expect(log).toHaveBeenCalledWith('::warning::older-runs: the older runs stay: Error: 502');
  });

  it('refuses a missing input', () => {
    expect(() => deleteOlder(api([]), { ...env, HEAD_SHA: '' })).toThrow('HEAD_SHA');
  });
});
