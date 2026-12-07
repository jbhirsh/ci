import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript, stepOutputs } from '../lib/test-script.ts';
import {
  RECORD_VERSION,
  changedFiles,
  contextHash,
  currentContext,
  main,
  nextRecord,
  parseRecord,
  patchId,
  plan,
  readPlan,
  summaryNote,
} from './carry.ts';
import { appGit, testApp, writeFiles } from './testApp.ts';

const SHA1 = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);
const SHA256 = 'd'.repeat(64);
/** Strings that look like a commit or patch-id but aren't one, and a list holding one. */
const NOT_IDS: unknown[] = [
  `z${SHA1}`,
  `${SHA1}z`,
  `z${SHA256}`,
  `${SHA256}z`,
  `${SHA256}0`,
  'z'.repeat(64),
  'a',
  [SHA1],
];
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
 * An app whose origin/main holds a.ts and b.ts (30 lines each), and a PR
 * branch, checked out, changing line 25 of both.
 */
function prApp(): string {
  const root = testApp({ 'a.ts': lines(30), 'b.ts': lines(30), 'c.ts': lines(3) });
  git(root, 'checkout', '-q', '-b', 'pr');
  commit(root, { 'a.ts': lines(30, { 25: 'a changed' }) });
  commit(root, { 'b.ts': lines(30, { 25: 'b changed' }) });
  return root;
}

const ids = (root: string) =>
  Object.fromEntries(
    changedFiles({ root, base: 'main' }).map((f) => [f, patchId(f, { root, base: 'main' })]),
  );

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
function carriedAfter(
  before: Record<string, string | null>,
  after: Record<string, string | null>,
): string[] {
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

describe('the record', () => {
  const record = {
    version: RECORD_VERSION,
    context: CONTEXT,
    files: { 'a.ts': { patchId: SHA1, sha: SHA2 } },
  };

  it('round-trips', () => {
    expect(parseRecord(JSON.stringify(record))).toEqual(record);
  });

  it.each([
    ['missing', null],
    ['not JSON', '{"version": 1,'],
    ['an array', '[]'],
    ['another version', JSON.stringify({ ...record, version: 2 })],
    ['a short context', JSON.stringify({ ...record, context: 'abc' })],
    ['files not an object', JSON.stringify({ ...record, files: [] })],
    ['an entry not an object', JSON.stringify({ ...record, files: { 'a.ts': 'x' } })],
    [
      'a patch-id that is not hex',
      JSON.stringify({
        ...record,
        files: { 'a.ts': { patchId: `$(rm -rf /)${SHA1}`, sha: SHA2 } },
      }),
    ],
    ['a sha missing', JSON.stringify({ ...record, files: { 'a.ts': { patchId: SHA1 } } })],
    ['an empty path', JSON.stringify({ ...record, files: { '': { patchId: SHA1, sha: SHA2 } } })],
  ])('is thrown away whole when %s, so everything is read', (_, text) => {
    expect(parseRecord(text)).toBeNull();
    expect(plan({ 'a.ts': SHA1 }, parseRecord(text), CONTEXT).carried).toEqual({});
  });

  it('is thrown away when it has more entries than any PR', () => {
    const files = (n: number) =>
      Object.fromEntries(
        Array.from({ length: n }, (_, i) => [`f${i}`, { patchId: SHA1, sha: SHA2 }]),
      );
    expect(parseRecord(JSON.stringify({ ...record, files: files(20001) }))).toBeNull();
    expect(
      Object.keys(parseRecord(JSON.stringify({ ...record, files: files(20000) }))?.files ?? {}),
    ).toHaveLength(20000);
  });

  it('takes a SHA-256 patch-id and commit as well as a SHA-1 one', () => {
    const both = { ...record, files: { 'a.ts': { patchId: SHA256, sha: SHA256 } } };
    expect(parseRecord(JSON.stringify(both))).toEqual(both);
  });

  it.each(NOT_IDS)('is thrown away for a patch-id or a commit of %j', (bad) => {
    for (const entry of [
      { patchId: bad, sha: SHA2 },
      { patchId: SHA1, sha: bad },
    ]) {
      expect(parseRecord(JSON.stringify({ ...record, files: { 'a.ts': entry } }))).toBeNull();
    }
  });

  it('is thrown away when its files are a number', () => {
    expect(parseRecord(JSON.stringify({ ...record, files: 5 }))).toBeNull();
  });

  it('never throws on any input, and keeps only well-formed records', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.json()), (text) => {
        const parsed = parseRecord(text);
        if (parsed) expect(parsed.version).toBe(RECORD_VERSION);
      }),
    );
  });

  it("doesn't let a prototype key stand in for a file", () => {
    const parsed = parseRecord(JSON.stringify(record));
    expect(plan({ toString: SHA1 }, parsed, CONTEXT).carried).toEqual({});
  });
});

describe('plan and nextRecord', () => {
  it('carries a file read under the same context with the same patch-id, keeping when it was read', () => {
    const first = nextRecord(plan({ 'a.ts': SHA1, 'b.ts': SHA2 }, null, CONTEXT), SHA1);
    expect(first.files['a.ts']).toEqual({ patchId: SHA1, sha: SHA1 });
    const second = plan({ 'a.ts': SHA1, 'b.ts': SHA1 }, first, CONTEXT);
    expect(second.carried).toEqual({ 'a.ts': { patchId: SHA1, sha: SHA1 } });
    // The next review reads b.ts at SHA2; a.ts keeps SHA1, when it was read.
    expect(nextRecord(second, SHA2).files).toEqual({
      'a.ts': { patchId: SHA1, sha: SHA1 },
      'b.ts': { patchId: SHA1, sha: SHA2 },
    });
  });

  it('carries nothing under another context', () => {
    const record = nextRecord(plan({ 'a.ts': SHA1 }, null, CONTEXT), SHA1);
    expect(plan({ 'a.ts': SHA1 }, record, 'd'.repeat(64)).carried).toEqual({});
  });

  it('drops a file the PR no longer changes, and one with no patch-id', () => {
    const record = nextRecord(plan({ 'a.ts': SHA1, 'gone.ts': SHA2 }, null, CONTEXT), SHA1);
    const next = nextRecord(plan({ 'a.ts': SHA1, 'mode.sh': null }, record, CONTEXT), SHA2);
    expect(Object.keys(next.files)).toEqual(['a.ts']);
  });
});

describe('the context', () => {
  const parts = {
    prompt: 'p',
    followup: 'f',
    system: 's',
    rules: 'r',
    settings: { instructions: 'g.md', guide: 'G', skip: [] },
    claudeMd: '# app',
    base: 'main',
  };

  it.each([
    ['the prompt', { prompt: 'p2' }],
    ['the follow-up prompt', { followup: 'f2' }],
    ["the reviewer's system prompt", { system: 's2' }],
    ['the bots whose PRs are skipped', { settings: { ...parts.settings, skipBots: ['x[bot]'] } }],
    ['the advisor', { settings: { ...parts.settings, advisor: 'opus' } }],
    ['the shared Claude rules', { rules: 'r2' }],
    ["the app's instructions", { settings: { ...parts.settings, guide: 'G2' } }],
    ["the app's CLAUDE.md", { claudeMd: '# app, edited' }],
    ['the base branch', { base: 'develop' }],
  ])('changes with %s, voiding every carry-over', (_, change) => {
    const before = contextHash(parts);
    const after = contextHash({ ...parts, ...change });
    expect(after).not.toBe(before);
    const record = nextRecord(plan({ 'a.ts': SHA1 }, null, before), SHA1);
    expect(plan({ 'a.ts': SHA1 }, record, after).carried).toEqual({});
  });

  it("reads the app's guide and CLAUDE.md from the base branch", () => {
    const root = testApp({
      '.github/ci.json': '{"review": {"instructions": "g.md"}}',
      'g.md': '## Auth',
      'CLAUDE.md': '# App',
    });
    const where = { root, ref: 'origin/main', base: 'main' };
    const before = currentContext(where);
    expect(before).toMatch(/^[0-9a-f]{64}$/);
    // The working tree (a PR's own edit) doesn't count; the base does.
    writeFiles(root, { 'g.md': '## Auth, edited' });
    expect(currentContext(where)).toBe(before);
    commit(root, { 'g.md': '## Auth, edited' });
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    const afterGuide = currentContext(where);
    expect(afterGuide).not.toBe(before);
    commit(root, { 'CLAUDE.md': '# App, edited' });
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    expect(currentContext(where)).not.toBe(afterGuide);
    expect(currentContext({ ...where, base: 'develop' })).not.toBe(currentContext(where));
  });
});

describe('readPlan', () => {
  it('reads back a plan, and nothing from a missing or malformed one', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'plan-'));
    const file = path.join(dir, 'plan.json');
    const p = plan({ 'a.ts': SHA1, 'b.ts': null }, null, CONTEXT);
    writeFileSync(file, JSON.stringify(p));
    expect(readPlan(file)).toEqual(p);
    expect(readPlan(undefined)).toBeNull();
    expect(readPlan(path.join(dir, 'none.json'))).toBeNull();
    writeFileSync(file, JSON.stringify({ ...p, patchIds: { 'a.ts': 'not hex' } }));
    expect(readPlan(file)).toBeNull();
    for (const patchIds of [{ 'a.ts': SHA1, 'b.ts': 'not hex' }, { 'a.ts': 123 }, []]) {
      writeFileSync(file, JSON.stringify({ ...p, patchIds }));
      expect(readPlan(file)).toBeNull();
    }
    writeFileSync(file, JSON.stringify({ ...p, carried: [] }));
    expect(readPlan(file)).toBeNull();
    writeFileSync(file, '[]');
    expect(readPlan(file)).toBeNull();
  });
});

describe('summaryNote', () => {
  it('names each carried file and the commit it was read at', () => {
    const p = plan({ 'a.ts': SHA1, 'b.ts': SHA2 }, null, CONTEXT);
    expect(summaryNote(p)).toBe('Claude Review: all 2 changed file(s) to be read.');
    const carried = { ...p, carried: { 'a.ts': { patchId: SHA1, sha: SHA2 } } };
    expect(summaryNote(carried)).toBe(
      [
        'Claude Review: 1 of 2 changed file(s) carried over from earlier reviews (same patch-id), 1 to read:',
        '',
        '- `a.ts`, read at bbbbbbb',
      ].join('\n'),
    );
    expect(summaryNote(carried, 4)).toContain(
      '1 to read (and 4 deleted, which a listing of the diff covers):',
    );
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
      context: currentContext({ root, ref: 'origin/main', base: 'main' }),
    });
    expect(Object.keys(readPlan(env.PLAN)?.patchIds ?? {})).toEqual(['.github/ci.json', 'a.ts']);
    main('plan', { ...env, CONFIG_REF: '' }, root);
    expect(Object.keys(readPlan(env.PLAN)?.patchIds ?? {})).toEqual(['.github/ci.json', 'b.ts']);
  });

  it('saves the record into folders it makes, at a SHA-256 head too', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'carry-'));
    const env = {
      RECORD: path.join(dir, 'r', 's', 'record.json'),
      PLAN: path.join(dir, 'plan.json'),
      HEAD_SHA: SHA256,
    };
    writeFileSync(env.PLAN, JSON.stringify(plan({ 'a.ts': SHA1 }, null, CONTEXT)));
    expect(main('save', env, dir)).toEqual({ note: '', carried: [], removed: [] });
    expect(parseRecord(readFileSync(env.RECORD, 'utf8'))?.files).toEqual({
      'a.ts': { patchId: SHA1, sha: SHA256 },
    });
  });

  it('refuses to save without a plan or a head commit, and an unknown command', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'carry-'));
    const env = { RECORD: path.join(dir, 'record.json'), PLAN: path.join(dir, 'plan.json') };
    expect(() => main('save', { ...env, HEAD_SHA: SHA1 }, dir)).toThrow('no plan to save');
    writeFileSync(env.PLAN, JSON.stringify(plan({}, null, CONTEXT)));
    for (const head of ['HEAD', ...NOT_IDS.filter((id) => typeof id === 'string')]) {
      expect(() => main('save', { ...env, HEAD_SHA: head }, dir)).toThrow('no plan to save');
    }
    expect(existsSync(env.RECORD)).toBe(false);
    expect(() => main('push', env, dir)).toThrow('usage');
    expect(() => main('plan', {}, dir)).toThrow('RECORD and PLAN must be set');
    expect(() => main('plan', { RECORD: env.RECORD }, dir)).toThrow('RECORD and PLAN must be set');
    expect(() => main('plan', { PLAN: env.PLAN }, dir)).toThrow('RECORD and PLAN must be set');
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
    const note =
      'Claude Review: all 2 changed file(s) to be read (and 1 deleted, which a listing of the diff covers).';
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

  it('runs no command line when imported', async () => {
    expect(await importOnly(script)).toBe(undefined);
  });
});
