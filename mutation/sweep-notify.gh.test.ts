import { describe, expect, it, vi } from 'vitest';
import { program } from '../lib/test-programs.ts';
import { gh } from './sweep-notify.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

describe('gh', () => {
  it('returns what gh printed, passing its input on', () => {
    program('gh', (args, { input }) => `${input} ${args[0]}\n`);
    expect(gh(['api'], 'body')).toBe('body api\n');
  });

  it('names only the first three arguments in its failure message', () => {
    program('gh', () => ({ status: 1 }));
    expect(() => gh(['api', '-X', 'POST', 'secret-path'])).toThrow(/^gh api -X POST failed: /);
  });

  it("throws with gh's own message when it fails", () => {
    program('gh', () => ({ status: 1, stderr: 'nope\n' }));
    expect(() => gh(['api', 'x'])).toThrow(/nope/);
  });
});
