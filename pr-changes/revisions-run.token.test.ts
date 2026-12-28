import { describe, expect, it, vi } from 'vitest';
import { main } from './revisions-run.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

const REPO = 'o/r';
const A = 'a'.repeat(40);

describe('main', () => {
  it('takes the person’s token out of the environment before anything is called', () => {
    const env: Record<string, string | undefined> = {
      GITHUB_REPOSITORY: REPO,
      NUMBER: '5',
      UPLOAD_TOKEN: 'secret',
      BEFORE: A,
    };
    // No gh here: the first call fails, after the token has gone.
    expect(() => main(env)).toThrow('ENOENT');
    expect(env.UPLOAD_TOKEN).toBeUndefined();
  });
});
