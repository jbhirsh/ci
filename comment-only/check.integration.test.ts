// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli } from './check.ts';
import { codeChanges, typescriptFor } from './git.ts';
import { cli as selftest } from './selftest.ts';

/** A repo with one commit, and a function that commits the next one. */
function repo() {
  const root = mkdtempSync(path.join(tmpdir(), 'comment-only-'));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) Reflect.deleteProperty(env, key);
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
