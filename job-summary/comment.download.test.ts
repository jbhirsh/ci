// comment.ts's own download: how it runs `gh run download`, with the child
// process stood in for, so nothing leaves the machine.

import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { main } from './comment.ts';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));

describe('main, downloading the run’s job summaries', () => {
  it('asks gh for the job-summary artifacts of the run, quietly, and gives up after two minutes', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const api = vi.fn(() => ({ name: 'CI', head_sha: 'a'.repeat(40), jobs: [] }));
    main({ GITHUB_REPOSITORY: 'o/r', RUN_ID: '42' }, api);
    expect(execFileSync).toHaveBeenCalledTimes(1);
    const [command, args, options] = vi.mocked(execFileSync).mock.calls[0] as unknown as [
      string,
      string[],
      { stdio: string[]; timeout: number },
    ];
    expect(command).toBe('gh');
    expect(args.slice(0, 5)).toEqual(['run', 'download', '42', '--repo', 'o/r']);
    expect(args.slice(5, 7)).toEqual(['--pattern', 'job-summary-*']);
    expect(args[7]).toBe('--dir');
    expect(options).toEqual({ stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
  });
});
