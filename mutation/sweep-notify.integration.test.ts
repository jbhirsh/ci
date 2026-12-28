import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { gh } from './sweep-notify.ts';

describe('gh', () => {
  const withStub = (script: string, run: () => void) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gh-'));
    const stub = path.join(dir, 'gh');
    writeFileSync(stub, `#!/bin/sh\n${script}\n`);
    chmodSync(stub, 0o755);
    const was = process.env.PATH;
    process.env.PATH = `${dir}:${was}`;
    try {
      run();
    } finally {
      process.env.PATH = was;
    }
  };

  it('returns what gh printed, passing its input on', () => {
    withStub('cat; echo " $1"', () => expect(gh(['api'], 'body')).toBe('body api\n'));
  });

  it('names only the first three arguments in its failure message', () => {
    withStub('exit 1', () => {
      expect(() => gh(['api', '-X', 'POST', 'secret-path'])).toThrow(/^gh api -X POST failed: /);
    });
  });

  it("throws with gh's own message when it fails", () => {
    withStub('echo nope >&2; exit 1', () => expect(() => gh(['api', 'x'])).toThrow(/nope/));
  });
});
