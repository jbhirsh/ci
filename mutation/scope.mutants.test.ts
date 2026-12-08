import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { stepOutputs } from '../lib/test-script.ts';
import {
  addedRanges,
  formatOnly,
  gitScope,
  loadPrettier,
  main,
  scopeEntries,
  subjects,
} from './scope.ts';
import { cleanRepos, isolateGit, repo } from './test-repo.ts';
import type { ScopeIo } from './scope.ts';

describe('subjects, on its edges', () => {
  it('strips only the last dotted part of a test name, never an earlier one', () => {
    const exists = (file: string) => file === 'src/x.a.ts';
    expect(subjects('src/x.a.b.test.ts', exists)).toEqual(['src/x.a.ts']);
  });
});

describe('addedRanges, on its edges', () => {
  it('reads a hunk header whose counts have several digits', () => {
    expect(addedRanges('@@ -10,25 +30,12 @@ fn\n@@ -100 +200,100 @@\n')).toEqual([
      [30, 41],
      [200, 299],
    ]);
  });
});

describe('formatOnly, on its edges', () => {
  const io = (before: string | null, now: string | null, formatted: string | null) => {
    const format = vi.fn(async () => formatted);
    return { before: () => before, now: () => now, format } as const;
  };
  it('does not format a file the base lacks', async () => {
    const parts = io(null, 'x', 'x');
    expect(await formatOnly('a.ts', parts)).toBe(false);
    expect(parts.format).not.toHaveBeenCalled();
  });
  it('counts a file nothing formats as changed, even when the head holds nothing either', async () => {
    expect(await formatOnly('a.ts', io('x', null, null))).toBe(false);
  });
});

describe('scopeEntries, on its edges', () => {
  it('keeps a source whole once its test is changed, whichever is listed first', async () => {
    const files = {
      base: { 'src/s.ts': 'a', 'src/s.test.ts': 'x' },
      head: { 'src/s.ts': 'b', 'src/s.test.ts': 'y' },
    };
    const io: ScopeIo = {
      before: (file) => files.base[file as keyof typeof files.base] ?? null,
      now: (file) => files.head[file as keyof typeof files.head] ?? null,
      format: async (text) => text,
      exists: () => true,
      ranges: () => [[1, 1]],
    };
    const rules = {
      mutate: ['src/**/*.ts', '!src/**/*.test.ts'],
      testSubjects: true,
      formatCheck: true,
    };
    const both = ['src/s.test.ts', 'src/s.ts'];
    expect(await scopeEntries(both, rules, io)).toEqual(['src/s.ts']);
    expect(await scopeEntries([...both].reverse(), rules, io)).toEqual(['src/s.ts']);
  });
});

describe("the app's Prettier, on its edges", () => {
  const prettier = (index: string) => {
    const parent = mkdtempSync(path.join(tmpdir(), 'prettier-parent-'));
    const dir = path.join(parent, 'node_modules', 'prettier');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), '{"name":"prettier","main":"index.cjs"}');
    writeFileSync(path.join(dir, 'index.cjs'), index);
    const app = path.join(parent, 'app');
    mkdirSync(app);
    return { parent, app };
  };
  it('reads only the Prettier the app itself holds, not one in a folder above it', async () => {
    const { app } = prettier('exports.format = () => ""; exports.getFileInfo = () => ({});');
    expect(await loadPrettier(app)).toBeNull();
  });
  it('takes a module only with both functions it calls, named or in a default export', async () => {
    const own = (index: string) => {
      const { parent } = prettier(index);
      return loadPrettier(parent);
    };
    expect(
      await own('exports.format = () => ""; exports.getFileInfo = () => ({});'),
    ).not.toBeNull();
    expect(await own('exports.format = () => ""; exports.getFileInfo = 1;')).toBeNull();
    expect(await own('exports.format = 1; exports.getFileInfo = () => ({});')).toBeNull();
    expect(await own('exports.getFileInfo = () => ({});')).toBeNull();
    expect(await own('exports.format = () => "";')).toBeNull();
    expect(await own('exports.default = {};')).toBeNull();
    expect(await own('module.exports = {};')).toBeNull();
  });
});

describe('against git, on its edges', () => {
  let restore: () => void;
  beforeAll(() => {
    restore = isolateGit();
  });
  afterAll(() => restore());
  afterEach(() => {
    cleanRepos();
    delete process.env.GITHUB_OUTPUT;
    vi.restoreAllMocks();
  });

  const base = {
    'stryker.config.json': '{"mutate":["src/**/*.ts"]}',
    'src/kept.ts': 'export const a = 1;\n',
    'src/gone.ts': 'export const g = 1;\n',
  };

  it('lists the changed files without a blank one, and the touched ones with the removed', () => {
    const app = repo(base);
    app.git('checkout', '-q', '-b', 'pr');
    app.commit({ 'src/kept.ts': 'export const a = 2;\n', 'src/new.ts': 'export const n = 1;\n' }, [
      'src/gone.ts',
    ]);
    const { changed, touched, io } = gitScope(app.root, 'main', null);
    expect(changed).toEqual(['src/kept.ts', 'src/new.ts']);
    expect(touched).toEqual(['src/gone.ts', 'src/kept.ts', 'src/new.ts']);
    expect(io.ranges('src/new.ts')).toBeNull();
    expect(io.ranges('src/kept.ts')).toEqual([[1, 1]]);
  });

  it('writes run=false when nothing is to be mutated', async () => {
    const app = repo(base);
    app.git('checkout', '-q', '-b', 'pr');
    app.commit({ 'README.md': 'x' });
    const out = stepOutputs();
    process.env.GITHUB_OUTPUT = out.file;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await main(['main'], app.root)).toBe(0);
    expect(log).toHaveBeenCalledWith(
      'No mutable lines and nothing in the Stryker setup changed: Stryker is skipped.',
    );
    expect(out.read()).toEqual({ run: 'false', mutate: '', reason: 'none' });
  });
});
