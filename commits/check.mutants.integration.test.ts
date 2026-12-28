import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import './check.ts';

afterEach(() => vi.restoreAllMocks());

describe('the command line', () => {
  it("reads the PR's commits through gh, all of them, and prints the verdict", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'commits-cli-'));
    const bin = path.join(dir, 'bin');
    mkdirSync(bin);
    const commit = JSON.stringify({ sha: 'abc1234', login: 'u', parents: 1, message: 's\n\nwhy' });
    // A long PR: more than the default buffer holds.
    writeFileSync(path.join(dir, 'commits.txt'), `${`${commit}\n`.repeat(30_000)}`);
    writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\ncat "${dir}/commits.txt"\n`);
    chmodSync(path.join(bin, 'gh'), 0o755);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const file = new URL('./check.ts', import.meta.url).pathname;
    const code = await runAsScript(file, [], {
      PATH: `${bin}:${process.env.PATH}`,
      GITHUB_REPOSITORY: 'o/r',
      PR_NUMBER: '3',
    });
    expect(code).toBe(0);
    expect(log).toHaveBeenCalledWith('All commit messages pass.');
  });
});
