import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { committed, noProgram, program } from '../lib/test-programs.ts';
import { runAsScript } from '../lib/test-script.ts';
import { semgrepArgs } from './scan.ts';
import { cli, nosemFiles, selftest } from './selftest.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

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
  it('names the tracked files with a nosemgrep comment, and the self-test warns of them', () => {
    const root = committed({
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

  it('runs semgrep in the app’s checkout, and exits with its code', async () => {
    const ran: string[] = [];
    program('semgrep', (args, { cwd }) => {
      ran.push([cwd, ...args].join(' '));
      return { status: 3 };
    });
    const root = app({ paths: ['src'] });
    expect(await runAsScript(script, [], { APP_ROOT: root })).toBe(3);
    const args = semgrepArgs({ paths: ['src'] }, path.join(root, 'reports', 'semgrep.json'));
    expect(ran).toEqual([[root, ...args].join(' ')]);
  });

  it('fails for a semgrep that is not there, rather than passing for want of one', async () => {
    noProgram('semgrep');
    await expect(runAsScript(script, [], { APP_ROOT: app({}) })).rejects.toThrow(/ENOENT/);
  });
});
