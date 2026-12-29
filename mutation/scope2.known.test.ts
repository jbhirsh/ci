import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { prScope } from './scope2.ts';
import { parseSettings } from './settings.ts';
import { mutant } from './test-caught.ts';
import type { ScopeIo } from './scope2.ts';
import type { FileResult } from './report.ts';

const api = createRequire(import.meta.url)('typescript') as typeof import('typescript');

const TEST = "it('a', () => expect(1).toBe(1));\n";
const SOURCE = 'one\ntwo\nthree\n';

describe('a PR scope with results from main', () => {
  /** The scope of a PR over three sources, where each file's test caught what `files` says. */
  const run = (
    files: Record<string, FileResult>,
    { edited = [] as string[], removed = [] as string[], io = {} as Partial<ScopeIo>, root = '' } = {},
  ) =>
    prScope({
      changed: edited,
      removed,
      touched: [...edited, ...removed],
      mutate: ['src/*.ts', '!src/*.test.ts', '!src/a-out.ts'],
      settings: { ...parseSettings({}), formatCheck: false },
      root,
      baseline: {
        files,
        testFiles: {
          'src/a.test.ts': { source: TEST, tests: [{ id: '1', name: 'a', location: { start: { line: 1 } } }] },
        },
      },
      io: {
        before: (file) => (file.includes('.test.') ? TEST : SOURCE),
        now: (file) =>
          file.includes('.test.') ? (removed.includes(file) ? null : TEST.replace('toBe(1)', 'toBe(2)')) : SOURCE,
        format: () => Promise.resolve(null),
        exists: (file) => ['src/a.ts', 'src/a-out.ts', 'src/b.ts'].includes(file),
        ranges: () => [[3, 3]],
        diff: () => '',
        api,
        ...io,
      },
    });
  const still = { source: SOURCE, mutants: [mutant('s', 1, { static: true })] };
  const both = { 'src/a.ts': still, 'src/b.ts': still };

  it('takes a static mutant only from the source an edited or deleted test is named for', async () => {
    expect((await run(both, { edited: ['src/a.test.ts'] })).entries).toEqual(['src/a.ts:1-1']);
    expect((await run(both, { removed: ['src/a.test.ts'] })).entries).toEqual(['src/a.ts:1-1']);
    const beside = await run(both, { edited: ['src/a.test.ts', 'src/b.ts'], removed: ['src/b.old.ts'] });
    expect(beside.entries).toEqual(['src/a.ts:1-1', 'src/b.ts:3-3']);
  });

  it('mutates a source whole that main has no text for, or that cannot be compared', async () => {
    const edited = ['src/a.test.ts'];
    expect((await run({ 'src/b.ts': still }, { edited })).entries).toEqual(['src/a.ts']);
    expect((await run({ 'src/a.ts': { mutants: [] } }, { edited })).entries).toEqual(['src/a.ts']);
    expect((await run(both, { edited, io: { diff: () => null } })).entries).toEqual(['src/a.ts']);
    expect((await run(both, { edited, io: { diff: undefined } })).entries).toEqual(['src/a.ts']);
    expect((await run({ '/r/src/a.ts': still }, { edited, root: '/r' })).entries).toEqual(['src/a.ts:1-1']);
  });

  it('keeps to the globs in the parts a deleted test covered', async () => {
    const io = { now: (file: string) => (file === 'src/a.ts' ? "export * from './a-out.ts';\n" : null) };
    expect((await run(both, { removed: ['src/a.test.ts'], io })).entries).toEqual(['src/a.ts:1-1']);
  });

  it('lists what survived on main in those files, but not on a line the PR changed', async () => {
    const missed = [1, 3].map((line) => mutant(`m${line}`, line, { status: 'Survived', killedBy: [] }));
    const files = { 'src/a.ts': { source: SOURCE, mutants: [mutant('k', 1), ...missed] } };
    expect((await run(files, { edited: ['src/a.test.ts'] })).survived).toHaveLength(2);
    expect((await run(files, { edited: ['src/a.test.ts', 'src/a.ts'] })).survived).toHaveLength(1);
    expect((await run(files, { edited: ['src/b.ts'] })).survived).toBeUndefined();
  });
});
