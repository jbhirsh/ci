import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAsScript, stepOutputs } from '../../lib/test-script.ts';
import { sha256 } from './recheck.ts';

const PATCH = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n';
const SHA = sha256(PATCH);
const tmp = () => mkdtempSync(path.join(tmpdir(), 'recheck-'));

describe('main', () => {
  it("reads the check's own count from the log, never one the tests print later", () => {
    const action = readFileSync(path.join(import.meta.dirname, 'recheck/action.yml'), 'utf8');
    const script = /remaining=\$\(sed -n '([^']+)'/.exec(action)?.[1] as string;
    const count = (log: string) => {
      const file = path.join(tmp(), 'recheck.log');
      writeFileSync(file, log);
      return execFileSync('sed', ['-n', script, file], { encoding: 'utf8' }).trim().split('\n')[0];
    };
    expect(count('Findings: 10 in the audit, 0 now (10 gone).\nProved.\n')).toBe('0');
    expect(count('Findings: 10 in the audit, 3 now (7 gone).\nFindings: 9 in the audit, 0 now\n')).toBe('3');
    expect(count('Tests passed\n')).toBe('');
  });
});

describe('the command line', () => {
  it('applies a patch with the real git, and sets its outputs', async () => {
    const root = tmp();
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', root, '-c', 'user.email=a@b', '-c', 'user.name=x', ...args], {
        encoding: 'utf8',
      });
    git('init', '-q');
    mkdirSync(path.join(root, 'src'));
    writeFileSync(path.join(root, 'src/a.ts'), 'a\n');
    git('add', '.');
    git('commit', '-qm', 'a');
    const dir = tmp();
    writeFileSync(path.join(dir, 'fix.patch'), PATCH);
    const out = stepOutputs();
    const code = await runAsScript(path.join(import.meta.dirname, 'recheck.ts'), ['apply'], {
      DIR: dir,
      ALLOWED: 'src/**',
      APP_ROOT: root,
      GITHUB_OUTPUT: out.file,
      PATH: process.env.PATH ?? '',
    });
    expect(code).toBe(0);
    expect(out.read()).toEqual({ applied: 'true', sha: SHA });
    expect(readFileSync(path.join(root, 'src/a.ts'), 'utf8')).toBe('b\n');
  });
});
