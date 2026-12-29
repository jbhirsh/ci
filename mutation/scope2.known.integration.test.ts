import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BASELINE, RESULTS } from './caught.ts';
import { main as narrow } from './narrow.ts';
import { main as scope, scopeFor } from './scope2.ts';
import { cleanRepos, isolateGit, repo, writeFiles } from './test-repo.ts';
import { main as verdict } from './verdict.ts';
import type { Mutant } from './report.ts';

const SOURCE = `export const up = (n: number) => n + 1;
export const down = (n: number) => n - 1;
export const same = (n: number) => n * 1;
export const none = () => 0;
`;
const TEST = `import { down, same, up } from './a';
it('adds', () => expect(up(1)).toBe(2));
it('subtracts', () => expect(down(1)).toBe(0));
`;
const DELETED = "import { same } from './a';\nit('keeps', () => expect(same(2)).toBe(2));\n";

const at = (id: string, line: number, columns: [number, number], more: Partial<Mutant>): Mutant => ({
  id,
  mutatorName: 'ArithmeticOperator',
  replacement: 'n',
  location: { start: { line, column: columns[0] }, end: { line, column: columns[1] } },
  ...more,
});
const by = (killer: string): Partial<Mutant> => ({ status: 'Killed', killedBy: [killer], coveredBy: [killer] });
const missed: Partial<Mutant> = { status: 'Survived', coveredBy: ['add'] };

/** main's results: each test caught one mutant, and one beside what 'adds' caught survived. */
const main = {
  files: {
    'src/a.ts': {
      source: SOURCE,
      mutants: [
        at('up', 1, [33, 38], by('add')),
        at('missed', 1, [20, 30], missed),
        at('down', 2, [35, 40], by('subtract')),
        at('same', 3, [35, 40], by('keep')),
      ],
    },
  },
  testFiles: {
    'src/a.test.ts': {
      source: TEST,
      tests: [
        { id: 'add', name: 'adds', location: { start: { line: 2, column: 1 } } },
        { id: 'subtract', name: 'subtracts', location: { start: { line: 3, column: 1 } } },
      ],
    },
    'src/a.same.test.ts': { source: DELETED, tests: [{ id: 'keep', name: 'keeps', location: { start: { line: 2 } } }] },
  },
};

describe('a PR whose tests main has results for, in git', () => {
  let restore = () => {};
  beforeAll(() => void (restore = isolateGit()));
  afterAll(() => restore());
  afterEach(() => {
    cleanRepos();
    vi.restoreAllMocks();
  });

  const pr = (files: Record<string, string>, removed: string[] = [], since: Record<string, string> = {}) => {
    const app = repo({
      'stryker.config.json': '{"mutate":["src/*.ts","!**/*.test.ts"],"thresholds":{"break":97}}',
      'src/a.ts': SOURCE,
      'src/a.test.ts': TEST,
      'src/a.same.test.ts': DELETED,
      ...since,
    });
    app.git('checkout', '-q', '-b', 'pr');
    app.commit(files, removed);
    writeFiles(app.root, { [BASELINE]: JSON.stringify(main) });
    return app.root;
  };
  const weaker = TEST.replace('expect(up(1)).toBe(2)', 'expect(up).toBeDefined()');

  it.each<[string, Record<string, string>, string[], string[]]>([
    ['only what an edited test caught', { 'src/a.test.ts': weaker }, [], ['src/a.ts:1-1']],
    ['only what a deleted test caught', {}, ['src/a.same.test.ts'], ['src/a.ts:3-3']],
    [
      'both, and the changed line',
      { 'src/a.test.ts': weaker, 'src/a.ts': SOURCE.replace('=> 0', '=> 5') },
      ['src/a.same.test.ts'],
      ['src/a.ts:1-1', 'src/a.ts:3-4'],
    ],
    ['nothing for a new test', { 'src/a.test.ts': `${TEST}it('is new', () => {});\n` }, [], []],
    ['nothing for a new test file', { 'src/a.more.test.ts': TEST }, [], []],
    [
      "what a renamed test's old name caught",
      { 'src/a.test.ts': TEST.replace('adds', 'counts up') },
      [],
      ['src/a.ts:1-1'],
    ],
  ])('mutates %s', async (_, files, removed, entries) => {
    expect((await scopeFor(pr(files, removed), 'main')).entries).toEqual(entries);
  });

  it('mutates the file whole for an edited test that main added since its results', async () => {
    const later = `${TEST}it('is later', () => expect(same(1)).toBe(1));\n`;
    const root = pr({ 'src/a.test.ts': later.replace('.toBe(1)', '.toBeDefined()') }, [], { 'src/a.test.ts': later });
    expect((await scopeFor(root, 'main')).entries).toEqual(['src/a.ts']);
  });

  it("adds a line main changed since its results, as they don't say what caught it", async () => {
    const root = pr({ 'src/a.test.ts': weaker }, [], { 'src/a.ts': SOURCE.replace('=> 0', '=> 5') });
    expect((await scopeFor(root, 'main')).entries).toEqual(['src/a.ts:1-1', 'src/a.ts:4-4']);
  });

  it('adds no such line for a new test', async () => {
    const root = pr({ 'src/a.test.ts': `${TEST}it('is new', () => {});\n` }, [], {
      'src/a.ts': SOURCE.replace('=> 0', '=> 5'),
    });
    expect((await scopeFor(root, 'main')).entries).toEqual([]);
  });

  it('fails the PR when the weaker test lets through what it caught, and not for what main missed', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const root = pr({ 'src/a.test.ts': weaker });
    writeFiles(root, { [RESULTS]: JSON.stringify(main) });
    expect(await scope(['main'], root)).toBe(0);
    // the old verdict goes, so Stryker runs that mutant again
    expect(narrow([RESULTS, 'src/a.ts:1-1', 'src/a.test.ts'], root)).toBe(0);
    const judged = (up: Partial<Mutant>) => {
      const mutants = [at('0', 1, [33, 38], up), at('1', 1, [20, 30], missed)];
      writeFiles(root, { [RESULTS]: JSON.stringify({ files: { 'src/a.ts': { source: SOURCE, mutants } } }) });
      return verdict([], root);
    };
    expect(judged({ status: 'Survived' })).toBe(1);
    expect(judged(by('subtract'))).toBe(0);
  });
});
