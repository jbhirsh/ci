// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { cli } from './check.ts';
import { codeChanges, onlyComments, typescriptFor } from './git.ts';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import { cli as selftest } from './selftest.ts';

/** A repo with one commit, and a function that commits the next one. */
function repo() {
  const root = mkdtempSync(path.join(tmpdir(), 'comment-only-'));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { env, encoding: 'utf8' });
  const commit = (files: Record<string, string | null>) => {
    for (const [file, text] of Object.entries(files)) {
      if (text === null) rmSync(path.join(root, file));
      else writeFileSync(path.join(root, file), text);
    }
    git('add', '-A');
    git('commit', '-qm', 'x');
    return git('rev-parse', 'HEAD').trim();
  };
  git('init', '-q');
  return { root, commit };
}

describe('the changes between two commits', () => {
  const start = { 'a.ts': '// long\nconst a = 1;\n', 'b.yml': 'b: 1\n', 'c.sh': '# a\n' };

  it('passes a change of comments', () => {
    const { root, commit } = repo();
    const from = commit(start);
    const to = commit({ 'a.ts': '// short\nconst a = 1;\n', 'b.yml': '# why\nb: 1\n' });
    expect(codeChanges(root, from, to)).toEqual([]);
    const said: string[] = [];
    expect(cli([from], root, (line) => said.push(line))).toBe(0);
    expect(said).toEqual(['comment-only: only comments changed.']);
  });

  it('names a changed, a new and a removed file', () => {
    const { root, commit } = repo();
    const from = commit(start);
    const to = commit({ 'a.ts': 'const a = 2;\n', 'd.ts': '// new\n', 'b.yml': null, 'c.sh': '# b\n' });
    expect(codeChanges(root, from, to).sort()).toEqual(['a.ts', 'b.yml', 'c.sh', 'd.ts']);
    const said: string[] = [];
    expect(cli([from, to], root, (line) => said.push(line))).toBe(1);
    expect(said.sort()).toEqual([
      'a.ts: changes more than comments',
      'b.yml: changes more than comments',
      'c.sh: changes more than comments',
      'comment-only: 4 file(s) change code.',
      'd.ts: changes more than comments',
    ]);
  });

  it('counts a changed mode, whatever else changed', () => {
    const { root, commit } = repo();
    const from = commit(start);
    chmodSync(path.join(root, 'b.yml'), 0o755);
    const to = commit({ 'a.ts': '// short\nconst a = 1;\n' });
    expect(codeChanges(root, from, to)).toEqual(['b.yml']);
  });

  it('counts a script as changed with no TypeScript', () => {
    const { root, commit } = repo();
    const from = commit(start);
    const to = commit({ 'a.ts': 'const a = 1;\n' });
    expect(codeChanges(root, from, to, null)).toEqual(['a.ts']);
  });

  it('asks for a base', () => {
    const said: string[] = [];
    expect(cli([], '.', (line) => said.push(line))).toBe(2);
    expect(said).toEqual(['Usage: check.ts <base> [head]']);
  });

  it('reads a repo in its self-test, and fails on no repo', () => {
    const { root, commit } = repo();
    commit(start);
    const said: string[] = [];
    expect(selftest([root], (line) => said.push(line))).toBe(0);
    expect(said).toEqual(['comment-only: read 2 of 2 files.']);
    expect(selftest([mkdtempSync(path.join(tmpdir(), 'none-'))], () => {})).toBe(1);
    expect(typescriptFor(root)).not.toBe(null);
  });
});

describe('the TypeScript used', () => {
  /** An app whose own `typescript` is `source`. */
  const app = (source: string) => {
    const root = mkdtempSync(path.join(tmpdir(), 'comment-only-ts-'));
    const dir = path.join(root, 'node_modules', 'typescript');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), '{"main":"index.js"}');
    writeFileSync(path.join(dir, 'index.js'), source);
    return root;
  };

  it('is the app’s, when it can parse', () => {
    expect(typescriptFor(app('exports.createSourceFile = () => 0; exports.mine = true;'))).toMatchObject({
      mine: true,
    });
  });

  it('is this repo’s for an app’s that cannot, and with no app', () => {
    expect(typescriptFor(app('exports.mine = true;'))).toHaveProperty('createSourceFile');
    expect(typescriptFor(app('exports.mine = true;'))).not.toHaveProperty('mine');
    expect(typescriptFor()).toHaveProperty('createSourceFile');
  });

  it('counts a file git cannot show as changed', () => {
    const git = () => {
      throw new Error('no such file');
    };
    expect(onlyComments(git, typescriptFor(), 'a', 'b', 'a.ts')).toBe(false);
  });
});

describe('node comment-only/check.ts', () => {
  const file = path.resolve(import.meta.dirname, 'check.ts');

  it('runs nothing when it is only imported', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await importOnly(file)).toBeUndefined();
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('gives the arguments after the script', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await runAsScript(file, [], {})).toBe(2);
    expect(log.mock.calls).toEqual([['Usage: check.ts <base> [head]']]);
    log.mockRestore();
  });
});
