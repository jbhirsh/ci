import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { gh } from './rerun.ts';

describe('gh', () => {
  it('runs as the job, or with the token it is given and the rest of the environment', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rerun-'));
    const stub = path.join(dir, 'gh');
    writeFileSync(stub, '#!/bin/sh\necho "$GH_TOKEN $KEPT $1"\n');
    chmodSync(stub, 0o755);
    vi.stubEnv('PATH', `${dir}:${process.env.PATH ?? ''}`);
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
