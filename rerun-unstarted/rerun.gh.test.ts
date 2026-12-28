import { describe, expect, it, vi } from 'vitest';
import { program } from '../lib/test-programs.ts';
import { gh } from './rerun.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

describe('gh', () => {
  it('runs as the job, or with the token it is given and the rest of the environment', () => {
    program('gh', (args, { env }) => `${env.GH_TOKEN} ${env.KEPT} ${args[0]}\n`);
    vi.stubEnv('GH_TOKEN', 'job');
    vi.stubEnv('KEPT', 'kept');
    try {
      expect(gh(['api'])).toBe('job kept api\n');
      expect(gh(['api'], 'app')).toBe('app kept api\n');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
