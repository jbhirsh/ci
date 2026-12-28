import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import { semgrepArgs } from './scan.ts';
import { cli, nosemFiles, selftest } from './selftest.ts';
import { cleanRepos, isolateGit, repo } from '../mutation/test-repo.ts';

function app(semgrep: unknown) {
  const root = mkdtempSync(path.join(tmpdir(), 'semgrep-'));
  mkdirSync(path.join(root, '.github'));
  mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, '.github', 'ci.json'), JSON.stringify({ semgrep }));
  return root;
}

describe('selftest', () => {
  it('prints the command for good settings', () => {
    expect(selftest(app({ paths: ['src'] }))[0]).toMatch(/^semgrep: would run semgrep scan .* src$/);
  });
});

describe('nosemFiles', () => {
  let restore: () => void;
  beforeAll(() => {
    restore = isolateGit();
  });
  afterAll(() => {
    cleanRepos();
    restore();
  });

  it('names the tracked files with a nosemgrep comment, and the self-test warns of them', () => {
    const { root } = repo({
      '.github/ci.json': '{}',
      'a.ts': 'x(); // nosemgrep: rule',
      'b.py': 'x()  # nosem',
      'c.ts': 'const nosemgrep = 1;',
      'd.md': 'say nosemgrep here',
    });
    expect(nosemFiles(root)).toEqual(['a.ts', 'b.py']);
    expect(selftest(root)).toContain('semgrep: warn: a.ts has a nosemgrep comment, ignored');
  });

  it('finds none outside a repository', () => {
    expect(nosemFiles(app({}))).toEqual([]);
  });
});

describe('cli', () => {
  it('prints the self-test and returns its exit code', () => {
    const lines = [] as string[];
    expect(cli([app({})], (l) => lines.push(l))).toBe(0);
    expect(cli([app({ paths: ['gone'] })], (l) => lines.push(l))).toBe(1);
    expect(lines.at(-1)).toMatch(/^semgrep self-test failed: .*gone/);
  });
});

describe('scan.ts, run in this process', () => {
  const script = fileURLToPath(new URL('./scan.ts', import.meta.url));

  /** A folder with a semgrep first on PATH that notes where it ran and with what, and exits `code`. */
  function fakeSemgrep(code: number) {
    const bin = mkdtempSync(path.join(tmpdir(), 'bin-'));
    const log = path.join(bin, 'calls.log');
    writeFileSync(path.join(bin, 'semgrep'), `#!/bin/sh\necho "$PWD $@" >> '${log}'\nexit ${code}\n`);
    chmodSync(path.join(bin, 'semgrep'), 0o755);
    return { bin, log };
  }

  it('runs semgrep in the app’s checkout, and exits with its code', async () => {
    const { bin, log } = fakeSemgrep(3);
    const root = app({ paths: ['src'] });
    expect(await runAsScript(script, [], { PATH: bin, APP_ROOT: root })).toBe(3);
    expect(readFileSync(log, 'utf8')).toBe(
      `${root} ${semgrepArgs({ paths: ['src'] }, path.join(root, 'reports', 'semgrep.json')).join(' ')}\n`,
    );
  });

  it('fails for a semgrep that is not there, rather than passing for want of one', async () => {
    const empty = mkdtempSync(path.join(tmpdir(), 'bin-'));
    await expect(runAsScript(script, [], { PATH: empty, APP_ROOT: app({}) })).rejects.toThrow(/ENOENT/);
  });
});
