import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { stepOutputs } from '../lib/test-script.ts';
import { main, plan, shardConfig } from './sweep.ts';
import { cleanRepos, folder, writeFiles } from './test-repo.ts';
import { config, mutant, sweepApp } from './test-sweep.ts';
import type { Json } from '../lib/test-json.ts';

const STATIC = 'Static mutant (and "ignoreStatic" was enabled)';

describe('plan without testsStatic', () => {
  it('weighs an ignored static mutant as nothing unless asked to run the suite', () => {
    const results = {
      files: {
        'src/a.ts': {
          mutants: [
            { status: 'Ignored', static: true, statusReason: STATIC },
            { status: 'Killed', coveredBy: ['0'] },
          ],
        },
        'src/b.ts': { mutants: [{ status: 'Killed', coveredBy: ['0', '1'] }] },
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
    const base = {
      tracked: ['src/b.ts', 'src/a.ts'],
      mutate: ['src/**/*.ts'],
      results,
      lines: () => 1,
      count: 2,
      cwd: '/x',
    };
    expect(plan(base).shards.map((s) => s.weight)).toEqual([3, 2]);
    expect(plan({ ...base, testsStatic: true }).shards.map((s) => s.weight)).toEqual([4, 3]);
  });
});

describe('shardConfig thresholds', () => {
  it('keeps only the break override when the config has no thresholds object', () => {
    expect(shardConfig({ thresholds: 'high' }).thresholds).toEqual({ break: null });
    expect(shardConfig({ thresholds: null }).thresholds).toEqual({ break: null });
    expect(shardConfig({}).thresholds).toEqual({ break: null });
  });
});

describe('main', () => {
  let out: ReturnType<typeof stepOutputs>;
  let summaryFile: string;
  afterEach(() => {
    cleanRepos();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function app(mutation: Record<string, unknown> = {}, stryker: Record<string, unknown> = config) {
    const made = sweepApp(folder, { mutation, stryker });
    out = made.out;
    summaryFile = made.summaryFile;
    return made.root;
  }

  const shardDirs = (root: string, shards: Record<string, unknown>) => {
    for (const [name, report] of Object.entries(shards)) {
      writeFiles(root, { [`shards/${name}/stryker-incremental.json`]: JSON.stringify(report) });
    }
    writeFiles(root, { 'shards/stray-file': '' });
  };

  const testsOf = (id: string, name: string) => ({
    testFiles: { 't.test.ts': { tests: [{ id, name }] } },
  });
  const reportA = {
    files: {
      'src/a.ts': { mutants: [mutant('1', 'Killed', { killedBy: ['0'], coveredBy: ['0'] })] },
    },
    ...testsOf('0', 'first'),
  };
  const reportB = {
    files: {
      'src/b.ts': { mutants: [mutant('1', 'Killed', { killedBy: ['0'], coveredBy: ['0'] })] },
    },
    ...testsOf('0', 'second'),
  };

  it('merges the shard directories in name order, and ignores a file among them', () => {
    const root = app();
    // Created b first: the merge numbers tests in the order of the sorted names.
    shardDirs(root, { 'shard-b': reportB, 'shard-a': reportA });
    expect(main(['merge', 'shards', '2', 'merged.json'], root)).toBe(0);
    const merged = JSON.parse(readFileSync(path.join(root, 'merged.json'), 'utf8')) as Json;
    expect(merged.testFiles['t.test.ts'].tests).toEqual([
      { id: '0', name: 'first' },
      { id: '1', name: 'second' },
    ]);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('reads no shard from a directory that is not there', () => {
    const root = app();
    expect(main(['merge', 'nowhere', '1', 'merged.json'], root)).toBe(1);
    expect(console.error).not.toHaveBeenCalled();
    expect(out.read().complete).toBe('false');
  });

  it('writes the verdict to the summary, with no per-file block when there is no per-file threshold', () => {
    const root = app();
    shardDirs(root, { 'shard-a': reportA, 'shard-b': reportB });
    expect(main(['merge', 'shards', '2', 'merged.json'], root)).toBe(0);
    const text = readFileSync(summaryFile, 'utf8');
    expect(text).toContain('### Mutation sweep\n');
    expect(text).toContain('Shards reported: 2 of 2.');
    expect(text).not.toContain('```');
    const gated = app({ perFileThreshold: 50 });
    shardDirs(gated, { 'shard-a': reportA, 'shard-b': reportB });
    expect(main(['merge', 'shards', '2', 'merged.json'], gated)).toBe(0);
    expect(readFileSync(summaryFile, 'utf8')).toContain('```');
  });

  it('does not take another command for a merge or a config, whatever its arguments', () => {
    const root = app();
    shardDirs(root, { 'shard-a': reportA, 'shard-b': reportB });
    expect(main(['nope', 'shards', '2', 'merged.json'], root)).toBe(2);
    expect(main(['plan2', 'out.json'], root)).toBe(2);
    expect(() => readFileSync(path.join(root, 'merged.json'))).toThrow();
    expect(() => readFileSync(path.join(root, 'out.json'))).toThrow();
  });
});
