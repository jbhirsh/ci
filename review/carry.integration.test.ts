import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { copyInto } from '../lib/test-copy.ts';
import { runAsScript, stepOutputs } from '../lib/test-script.ts';
import { changedFiles, currentContext, main, nextRecord, parseRecord, patchId, plan, readPlan } from './carry.ts';
import { appGit, testApp, writeFiles } from './testApp.ts';

const SHA1 = 'a'.repeat(40);
const CONTEXT = 'c'.repeat(64);
const lines = (n: number, changes: Record<number, string> = {}) =>
  Array.from({ length: n }, (_, i) => changes[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';

const git = appGit;

/**
 * Commits files on the current branch.
 */
function commit(root: string, files: Record<string, string>) {
  writeFiles(root, files);
  git(root, 'add', '--', ...Object.keys(files));
  git(root, 'commit', '-q', '--no-gpg-sign', '-m', 'c');
}

/**
 * An app whose origin/main holds 30-line a.ts and b.ts, with a PR branch changing line 25 of both.
 */
function prApp(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'pr-app-'));
  copyInto(root, 'prApp', (dir) => {
    cpSync(testApp({ 'a.ts': lines(30), 'b.ts': lines(30), 'c.ts': lines(3) }), dir, { recursive: true });
    git(dir, 'checkout', '-q', '-b', 'pr');
    commit(dir, { 'a.ts': lines(30, { 25: 'a changed' }) });
    commit(dir, { 'b.ts': lines(30, { 25: 'b changed' }) });
  });
  return root;
}

const ids = (root: string) =>
  Object.fromEntries(changedFiles({ root, base: 'main' }).map((f) => [f, patchId(f, { root, base: 'main' })]));

/**
 * Moves origin/main on by one commit, from main.
 */
function moveBase(root: string, files: Record<string, string>) {
  git(root, 'checkout', '-q', 'main');
  commit(root, files);
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(root, 'checkout', '-q', 'pr');
}

/**
 * The files a run after `before` carries over.
 */
function carriedAfter(before: Record<string, string | null>, after: Record<string, string | null>): string[] {
  const record = nextRecord(plan(before, null, CONTEXT), SHA1);
  return Object.keys(plan(after, parseRecord(JSON.stringify(record)), CONTEXT).carried);
}

describe('patch-ids across pushes', () => {
  it("lists the PR's changed files and gives each a patch-id", () => {
    const root = prApp();
    const before = ids(root);
    expect(Object.keys(before)).toEqual(['a.ts', 'b.ts']);
    expect(before['a.ts']).toMatch(/^[0-9a-f]{40}$/);
    expect(before['a.ts']).not.toBe(before['b.ts']);
  });

  it('carries every file over a rebase that keeps the change, squashed and force-pushed', () => {
    const root = prApp();
    const before = ids(root);
    moveBase(root, { 'c.ts': lines(3, { 1: 'main moved' }) });
    // A new branch from the moved base, both changes in one commit: the old
    // head is not its ancestor.
    git(root, 'checkout', '-q', '-B', 'pr', 'origin/main');
    commit(root, {
      'a.ts': lines(30, { 25: 'a changed' }),
      'b.ts': lines(30, { 25: 'b changed' }),
    });
    expect(carriedAfter(before, ids(root))).toEqual(['a.ts', 'b.ts']);
  });

  it('re-reads a file whose hunk changed, and only that one', () => {
    const root = prApp();
    const before = ids(root);
    commit(root, { 'a.ts': lines(30, { 25: 'a changed again' }) });
    expect(carriedAfter(before, ids(root))).toEqual(['b.ts']);
  });

  it("carries a file over when the base moves without touching its diff's lines", () => {
    const root = prApp();
    const before = ids(root);
    // Main edits a.ts far from the PR's hunk; the PR is rebased onto it.
    moveBase(root, { 'a.ts': lines(30, { 1: 'main edit' }) });
    git(root, 'rebase', '-q', 'origin/main');
    expect(git(root, 'show', 'HEAD:a.ts')).toContain('main edit');
    expect(carriedAfter(before, ids(root))).toEqual(['a.ts', 'b.ts']);
  });

  it("re-reads a file when the base changes the lines around the PR's hunk", () => {
    const root = prApp();
    const before = ids(root);
    moveBase(root, { 'a.ts': lines(30, { 23: 'main edit' }) });
    git(root, 'rebase', '-q', 'origin/main');
    expect(carriedAfter(before, ids(root))).toEqual(['b.ts']);
  });

  it('gives no patch-id to a file with no diff, which is never carried', () => {
    const root = prApp();
    expect(patchId('c.ts', { root, base: 'main' })).toBeNull();
    expect(carriedAfter({ 'c.ts': null }, { 'c.ts': null })).toEqual([]);
  });

  it('keeps git’s own complaints off the log when it fails', () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const nowhere = mkdtempSync(path.join(tmpdir(), 'not-a-repo-'));
    expect(() => changedFiles({ root: nowhere, base: 'main' })).toThrow();
    expect(write).not.toHaveBeenCalled();
    write.mockRestore();
  });

  it('re-reads a file whose change differs only in whitespace', () => {
    const root = testApp({ 'ci.yml': 'a:\n  b: 1\n', 'b.ts': lines(30) });
    git(root, 'checkout', '-q', '-b', 'pr');
    commit(root, { 'ci.yml': 'a:\n  b: 2\n', 'b.ts': lines(30, { 25: 'b changed' }) });
    const before = ids(root);
    commit(root, { 'ci.yml': 'a:\n    b: 2\n', 'b.ts': lines(30, { 25: 'b changed' }) });
    expect(carriedAfter(before, ids(root))).toEqual(['b.ts']);
  });

  it('takes a path literally, not as a glob', () => {
    const root = prApp();
    commit(root, { 'x[1].ts': 'one\n' });
    expect(patchId('x[1].ts', { root, base: 'main' })).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe('main', () => {
  it('plans, saves, and on the next push carries over what was read', () => {
    const root = prApp();
    const dir = mkdtempSync(path.join(tmpdir(), 'carry-'));
    const env = {
      RECORD: path.join(dir, 'r', 'record.json'),
      PLAN: path.join(dir, 'p', 'plan.json'),
      BASE_REF: 'main',
      CONFIG_REF: 'origin/main',
      HEAD_SHA: git(root, 'rev-parse', 'HEAD').trim(),
    };
    expect(main('plan', env, root)).toEqual({
      note: 'Claude Review: all 2 changed file(s) to be read.',
      carried: [],
      removed: [],
    });
    main('save', env, root);
    const saved = parseRecord(readFileSync(env.RECORD, 'utf8'));
    expect(Object.keys(saved?.files ?? {})).toEqual(['a.ts', 'b.ts']);

    commit(root, { 'b.ts': lines(30, { 25: 'b changed again' }), 'package-lock.json': '{}' });
    const second = main('plan', env, root);
    expect(second.carried).toEqual(['a.ts']);
    expect(second.note).toContain(`- \`a.ts\`, read at ${env.HEAD_SHA.slice(0, 7)}`);
  });

  it("carries over still after the app's CLAUDE.md, guide and review settings change on the base", () => {
    // The owner's choice (the header): new wording applies to what changes
    // next, never to a file already read.
    const root = prApp();
    const dir = mkdtempSync(path.join(tmpdir(), 'carry-'));
    const env = {
      RECORD: path.join(dir, 'record.json'),
      PLAN: path.join(dir, 'plan.json'),
      BASE_REF: 'main',
      CONFIG_REF: 'origin/main',
      HEAD_SHA: git(root, 'rev-parse', 'HEAD').trim(),
    };
    main('plan', env, root);
    main('save', env, root);
    moveBase(root, {
      'CLAUDE.md': '# App, edited',
      'g.md': '## Auth',
      '.github/ci.json': '{"review": {"instructions": "g.md", "advisor": "opus"}}',
    });
    expect(main('plan', env, root).carried).toEqual(['a.ts', 'b.ts']);
  });

  it('reads everything when the record is corrupt', () => {
    const root = prApp();
    const dir = mkdtempSync(path.join(tmpdir(), 'carry-'));
    const env = { RECORD: path.join(dir, 'record.json'), PLAN: path.join(dir, 'plan.json') };
    writeFileSync(env.RECORD, '{"version": 1, "context": "x", "files": {}}garbage');
    expect(main('plan', env, root).carried).toEqual([]);
  });

  it('leaves out the files the PR deletes, which a listing covers', () => {
    const root = prApp();
    git(root, 'rm', '-q', '--', 'c.ts');
    git(root, 'commit', '-q', '--no-gpg-sign', '-m', 'rm');
    // A rename isn't a deletion: its new path is read as any other file.
    git(root, 'mv', 'a.ts', 'moved.ts');
    git(root, 'commit', '-q', '--no-gpg-sign', '-m', 'mv');
    expect(changedFiles({ root, base: 'main', deleted: true })).toEqual(['c.ts']);
    expect(changedFiles({ root, base: 'main' })).toContain('c.ts');
    const dir = mkdtempSync(path.join(tmpdir(), 'carry-'));
    const env = { RECORD: path.join(dir, 'record.json'), PLAN: path.join(dir, 'plan.json') };
    expect(main('plan', env, root)).toEqual({
      note: 'Claude Review: all 2 changed file(s) to be read (and 1 deleted, which a listing of the diff covers).',
      carried: [],
      removed: ['c.ts'],
    });
    expect(Object.keys(readPlan(env.PLAN)?.patchIds ?? {})).toEqual(['b.ts', 'moved.ts']);
  });

  it("leaves out the app's skip globs", () => {
    const root = prApp();
    commit(root, { '.github/ci.json': '{"review": {"skip": ["b.ts"]}}' });
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(root, 'checkout', '-q', '-b', 'pr2');
    commit(root, { 'a.ts': lines(30, { 2: 'x' }), 'b.ts': lines(30, { 2: 'x' }) });
    const dir = mkdtempSync(path.join(tmpdir(), 'carry-'));
    const env = {
      RECORD: path.join(dir, 'record.json'),
      PLAN: path.join(dir, 'plan.json'),
      CONFIG_REF: 'origin/main',
    };
    main('plan', env, root);
    expect(Object.keys(readPlan(env.PLAN)?.patchIds ?? {})).toEqual(['a.ts']);
    // The PR's own settings don't count: CONFIG_REF's do, and with none,
    // the checkout's.
    commit(root, { '.github/ci.json': '{"review": {"skip": ["a.ts"]}}' });
    main('plan', env, root);
    expect(readPlan(env.PLAN)).toMatchObject({
      context: currentContext({ base: 'main' }),
    });
    expect(Object.keys(readPlan(env.PLAN)?.patchIds ?? {})).toEqual(['.github/ci.json', 'a.ts']);
    main('plan', { ...env, CONFIG_REF: '' }, root);
    expect(Object.keys(readPlan(env.PLAN)?.patchIds ?? {})).toEqual(['.github/ci.json', 'b.ts']);
  });
});

describe('the command line', () => {
  // Run in process, so Stryker sees its lines run (lib/test-script.ts).
  const script = path.join(import.meta.dirname, 'carry.ts');

  it('plans with the summary note and outputs, then saves with neither', async () => {
    const root = prApp();
    git(root, 'rm', '-q', '--', 'c.ts');
    git(root, 'commit', '-q', '--no-gpg-sign', '-m', 'rm');
    const dir = mkdtempSync(path.join(tmpdir(), 'carry-cli-'));
    const summaryFile = path.join(dir, 'summary.md');
    writeFileSync(summaryFile, '');
    const out = stepOutputs();
    const env = {
      PATH: process.env.PATH,
      APP_ROOT: root,
      RECORD: path.join(dir, 'record.json'),
      PLAN: path.join(dir, 'plan.json'),
      HEAD_SHA: git(root, 'rev-parse', 'HEAD').trim(),
      GITHUB_OUTPUT: out.file,
      GITHUB_STEP_SUMMARY: summaryFile,
    };
    expect(await runAsScript(script, ['plan'], env)).toBe(0);
    const note = 'Claude Review: all 2 changed file(s) to be read (and 1 deleted, which a listing of the diff covers).';
    expect(readFileSync(summaryFile, 'utf8')).toBe(`${note}\n`);
    expect(out.read()).toEqual({ carried: '', removed: 'c.ts' });

    expect(await runAsScript(script, ['save'], env)).toBe(0);
    expect(readFileSync(summaryFile, 'utf8')).toBe(`${note}\n`);
    expect(out.read()).toEqual({ carried: '', removed: 'c.ts' });

    // The next push carries both files over, and says so.
    writeFileSync(summaryFile, '');
    expect(await runAsScript(script, ['plan'], env)).toBe(0);
    expect(out.read()).toEqual({ carried: 'a.ts\nb.ts', removed: 'c.ts' });
    expect(readFileSync(summaryFile, 'utf8')).toContain('2 of 2 changed file(s) carried over');
  });
});
