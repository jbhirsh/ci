import { afterEach, describe, expect, it, vi } from 'vitest';
import { program } from '../lib/test-programs.ts';
import { runAsScript } from '../lib/test-script.ts';
import './check.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

afterEach(() => vi.restoreAllMocks());

describe('the command line', () => {
  it("reads the PR's commits through gh, all of them, and prints the verdict", async () => {
    const commit = JSON.stringify({ sha: 'abc1234', login: 'u'.repeat(1000), parents: 1, message: 's\n\nwhy' });
    // A long PR: more than the default buffer holds.
    program('gh', () => `${commit}\n`.repeat(1100));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const file = new URL('./check.ts', import.meta.url).pathname;
    const code = await runAsScript(file, [], {
      GITHUB_REPOSITORY: 'o/r',
      PR_NUMBER: '3',
    });
    expect(code).toBe(0);
    expect(log).toHaveBeenCalledWith('All commit messages pass.');
  });
});
