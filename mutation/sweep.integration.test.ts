// The sweep's plan, which asks git for the files it may mutate.

import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { stepOutputs } from '../lib/test-script.ts';
import { main } from './sweep.ts';
import { cleanRepos, isolateGit, repo, writeFiles } from './test-repo.ts';
import { config, mutant, SOURCES, STATIC, sweepApp } from './test-sweep.ts';

// A config whose PR runs skip static mutants, as one testing them in the sweep needs.
const skipsStatic = { ...config, ignoreStatic: true };

const TWO = { 'src/a.ts': 'a\nb\nc', 'src/b.ts': 'a' };

describe('main', () => {
  let restore: () => void;
  let out: ReturnType<typeof stepOutputs>;
  let summaryFile: string;
  beforeAll(() => {
    restore = isolateGit();
  });
  afterAll(() => restore());
  afterEach(() => {
    cleanRepos();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function app(
    mutation: Record<string, unknown> = {},
    stryker: Record<string, unknown> = config,
    sources: Record<string, string> = SOURCES,
  ) {
    const made = sweepApp((files) => repo(files).root, { mutation, stryker, sources });
    ({ out, summaryFile } = made);
    return made.root;
  }

  it('plans, writing the matrix and count for Actions', () => {
    const root = app();
    writeFiles(root, {
      'last.json': JSON.stringify({ files: { 'src/c.ts': { mutants: [{ status: 'Killed' }] } } }),
    });
    expect(main(['plan', 'last.json'], root)).toBe(0);
    // c.ts is 1 over its 2 lines: a.ts (3 lines) weighs 2, b.ts 1.
    expect(out.read()).toEqual({
      matrix: '{"include":[{"shard":1,"mutate":"src/a.ts"},{"shard":2,"mutate":"src/b.ts,src/c.ts"}]}',
      count: '2',
    });
    expect(main(['plan'], root)).toBe(0);
    expect(main(['plan', 'missing.json'], root)).toBe(0);
  });

  it('plans static mutants as the tests loading their file only when the sweep tests them', () => {
    // a.ts's static mutant, ignored last time, runs the one test loading it: 2 more,
    // 4 against b.ts's 3. Ignored it weighs nothing, leaving b.ts heavier.
    const last = {
      files: {
        'src/a.ts': {
          mutants: [
            { status: 'Ignored', static: true, statusReason: STATIC },
            { status: 'Killed', coveredBy: ['0'] },
          ],
        },
        'src/b.ts': { mutants: [{ status: 'Killed', coveredBy: ['0', '1'] }] },
        'src/c.ts': { mutants: [] },
      },
      testFiles: {
        't.ts': {
          tests: [
            { id: '0', name: 'x' },
            { id: '1', name: 'y' },
          ],
        },
      },
    };
    const split = (root: string) => {
      writeFiles(root, { 'last.json': JSON.stringify(last) });
      expect(main(['plan', 'last.json'], root)).toBe(0);
      return out.read().matrix;
    };
    expect(split(app({ sweep: { shards: 2, ignoreStatic: false } }, skipsStatic))).toBe(
      '{"include":[{"shard":1,"mutate":"src/a.ts"},{"shard":2,"mutate":"src/b.ts,src/c.ts"}]}',
    );
    expect(split(app())).toBe('{"include":[{"shard":1,"mutate":"src/b.ts"},{"shard":2,"mutate":"src/a.ts,src/c.ts"}]}');
  });

  it('logs the table and each shard, and writes the table to the summary', () => {
    const root = app({}, config, TWO);
    expect(main(['plan'], root)).toBe(0);
    const table = '| Shard | Files | Weight (lines) |\n| --- | --- | --- |\n| 1 | 1 | 3 |\n| 2 | 1 | 1 |\n';
    expect(console.log).toHaveBeenCalledWith(table);
    expect(console.log).toHaveBeenCalledWith('Shard 1: src/a.ts');
    expect(console.log).toHaveBeenCalledWith('Shard 2: src/b.ts');
    expect(readFileSync(summaryFile, 'utf8')).toContain(`### Mutation sweep shards\n\n${table}`);
  });

  it('names static ones in the table only when the sweep tests them', () => {
    const last = {
      files: { 'src/a.ts': { mutants: [mutant('1', 'Killed')] } },
      testFiles: {},
    };
    const apart = app({ sweep: { shards: 2, ignoreStatic: false } }, skipsStatic);
    writeFiles(apart, { 'last.json': JSON.stringify(last) });
    main(['plan', 'last.json'], apart);
    expect(vi.mocked(console.log).mock.calls[0]![0]).toContain('static ones as the tests loading the file');
    const plain = app();
    writeFiles(plain, { 'last.json': JSON.stringify(last) });
    vi.mocked(console.log).mockClear();
    main(['plan', 'last.json'], plain);
    expect(vi.mocked(console.log).mock.calls[0]![0]).not.toContain('static ones');
    expect(vi.mocked(console.log).mock.calls[0]![0]).toContain('mutants plus covering tests');
  });

  it('plans lines for results that name no file, and the table says lines', () => {
    const root = app();
    writeFiles(root, { 'last.json': JSON.stringify({ files: {} }) });
    main(['plan', 'last.json'], root);
    expect(vi.mocked(console.log).mock.calls[0]![0]).toContain('Weight (lines)');
  });
});
