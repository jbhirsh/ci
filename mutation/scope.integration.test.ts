import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { stepOutputs } from '../lib/test-script.ts';
import { gitScope, main, scopeEntries, scopeFor } from './scope.ts';
import { cleanRepos, isolateGit, repo } from './test-repo.ts';
// Loads Prettier and its plugins for TypeScript, so no one test waits for them.
import 'prettier';
import 'prettier/plugins/estree';
import 'prettier/plugins/typescript';

// A real history in a throwaway repository: the base on main, the PR a
// branch from it.
describe('against a base in git', () => {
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
    '.github/ci.json': JSON.stringify({ mutation: { smoke: ['src/changed.ts'] } }),
    '.prettierrc.json': JSON.stringify({ singleQuote: true }),
    'stryker.config.json': '{"mutate":["src/**/*.ts","!src/**/*.test.ts"]}',
    'src/changed.ts': 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n',
    'src/shrunk.ts': 'export const a = 1;\nexport const b = 2;\n',
    'src/fmt.ts': 'export const a   =  "x"',
    'src/covered.ts': 'export const a = 1;\nexport const b = 2;\n',
    'src/covered.test.ts': 'it("a", () => {});\n',
    'patches/x.patch': 'p',
  };

  const edits = {
    'src/changed.ts':
      'export const a = 1;\nexport const b = 20;\nexport const c = 3;\nexport const d = 4;\nexport const e = 5;\n',
  };
  const some = ['src/changed.ts:2-2', 'src/changed.ts:4-5'];
  it.each<[string, Record<string, string>, string[]]>([
    [
      'mutates changed lines, and a new file whole',
      { ...edits, 'src/new.ts': 'export const n = 1;\n' },
      [...some, 'src/new.ts'],
    ],
    [
      'mutates whole what a changed test covers, beside changed lines',
      { ...edits, 'src/covered.test.ts': 'it("a", () => {});\nit("b", () => {});\n' },
      [...some, 'src/covered.ts'],
    ],
    [
      'skips a reformat, a file that only lost lines, and what is no source',
      {
        'src/fmt.ts': "export const a = 'x';\n",
        'src/shrunk.ts': 'export const a = 1;\n',
        'src/new.ts': 'export const n = 1;\n',
        'README.md': 'x',
      },
      ['src/new.ts'],
    ],
  ])('%s', async (_, files, entries) => {
    const app = repo(base);
    app.git('checkout', '-q', '-b', 'pr');
    app.commit(files);
    expect(await scopeFor(app.root, 'main')).toEqual({ entries, reason: 'changed' });
  });

  it('reads each file once, one the PR has none of included', () => {
    const app = repo(base);
    app.commit(edits);
    const { io } = gitScope(app.root, 'HEAD~1', null);
    const read = () => ['src/changed.ts', 'src/none.ts'].map(io.now);
    const first = read();
    expect(first).toEqual([edits['src/changed.ts'], null]);
    app.commit({ 'src/changed.ts': 'export {};\n', 'src/none.ts': 'export {};\n' });
    expect(read()).toEqual(first);
  });

  it('mutates whole what a deleted test covered, by its name', async () => {
    const app = repo(base);
    app.git('checkout', '-q', '-b', 'pr');
    app.commit({}, ['src/covered.test.ts']);
    expect(await scopeFor(app.root, 'main')).toEqual({ entries: ['src/covered.ts'], reason: 'changed' });
  });

  it('mutates whole what a deleted test imported, when no source has its name', async () => {
    const app = repo({
      ...base,
      'src/util/parse.ts': 'export const p = 1;\n',
      'src/util/index.ts': 'export const u = 1;\n',
      'src/__tests__/behaviour.test.ts': [
        "import { p } from '../util/parse';",
        "import type { c } from '../changed';",
        "const u = await import('../util');",
        "import '../gone';",
        "vi.mock('../shrunk');",
      ].join('\n'),
    });
    app.git('checkout', '-q', '-b', 'pr');
    app.commit({}, ['src/__tests__/behaviour.test.ts']);
    expect(await scopeFor(app.root, 'main')).toEqual({
      entries: ['src/util/parse.ts', 'src/util/index.ts'],
      reason: 'changed',
    });
  });

  it('counts a test renamed out of the runner as deleted, and a plain move as nothing', async () => {
    const app = repo(base);
    app.git('checkout', '-q', '-b', 'pr');
    app.git('mv', 'src/covered.test.ts', 'src/moved.test.ts');
    app.commit({});
    expect(await scopeFor(app.root, 'main')).toEqual({ entries: [], reason: 'none' });
    // The new name is another source's: its tests are no weaker for it.
    app.git('mv', 'src/moved.test.ts', 'src/shrunk.test.ts');
    app.commit({});
    expect(await scopeFor(app.root, 'main')).toEqual({ entries: [], reason: 'none' });
    app.git('mv', 'src/shrunk.test.ts', 'src/covered.test.ts.off');
    app.commit({});
    expect(await scopeFor(app.root, 'main')).toEqual({ entries: ['src/covered.ts'], reason: 'changed' });
  });

  const behaviour = {
    ...base,
    'src/util/parse.ts': 'export const p = 1;\n',
    'src/util/index.ts': 'export const u = 1;\n',
  };
  const lines = [
    "import { p } from '../util/parse';",
    'it("reads", () => {});',
    'it("writes", () => {});',
    'it("keeps", () => {});',
  ];

  it('mutates nothing for a test moved with only its import paths fixed', async () => {
    const text = [...lines, "vi.mock('./near');"].join('\n');
    const app = repo({ ...behaviour, 'src/__tests__/parse.test.ts': text });
    app.git('checkout', '-q', '-b', 'pr');
    const moved = text.replace("'../util/parse'", "'../../util/parse'").replace("'./near'", "'../near'");
    app.commit({ 'src/__tests__/sub/parse.test.ts': moved }, ['src/__tests__/parse.test.ts']);
    expect(await scopeFor(app.root, 'main')).toEqual({ entries: [], reason: 'none' });
    app.commit({ 'src/__tests__/sub/parse.test.ts': moved.replace('it("keeps", () => {});', '') });
    expect(await scopeFor(app.root, 'main')).toEqual({ entries: ['src/util/parse.ts'], reason: 'changed' });
  });

  it('counts a test re-added against another module as deleted', async () => {
    const text = lines.join('\n').replaceAll('{}', "p('x')");
    const app = repo({ ...behaviour, 'src/__tests__/parse.test.ts': text });
    app.git('checkout', '-q', '-b', 'pr');
    const other = text.replace("'../util/parse'", "'../util'");
    app.commit({ 'src/__tests__/other.test.ts': other }, ['src/__tests__/parse.test.ts']);
    expect(await scopeFor(app.root, 'main')).toEqual({ entries: ['src/util/parse.ts'], reason: 'changed' });
  });

  it('leaves the other imports of a test deleted along with the source it is named for', async () => {
    const test = [...lines, "import '../util';"].join('\n');
    const app = repo({ ...behaviour, 'src/__tests__/parse.test.ts': test });
    app.git('checkout', '-q', '-b', 'pr');
    app.commit({}, ['src/__tests__/parse.test.ts', 'src/util/parse.ts']);
    expect(await scopeFor(app.root, 'main')).toEqual({ entries: [], reason: 'none' });
  });

  it('runs the smoke scope for a deleted setup file, and nothing for docs', async () => {
    const app = repo(base);
    app.git('checkout', '-q', '-b', 'pr');
    app.commit({ 'README.md': 'x' });
    expect(await scopeFor(app.root, 'main')).toEqual({ entries: [], reason: 'none' });
    app.commit({}, ['patches/x.patch']);
    expect(await scopeFor(app.root, 'main')).toEqual({
      entries: ['src/changed.ts'],
      reason: 'smoke',
    });
  });

  it('writes the outputs from the command line', async () => {
    const app = repo(base);
    app.git('checkout', '-q', '-b', 'pr');
    app.commit({ 'src/new.ts': 'export const n = 1;\n', 'src/two.ts': 'export const t = 2;\n' });
    const out = stepOutputs();
    process.env.GITHUB_OUTPUT = out.file;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await main(['main'], app.root)).toBe(0);
    expect(log).toHaveBeenCalledWith('Mutating the changed lines:\nsrc/new.ts\nsrc/two.ts');
    expect(out.read()).toEqual({ run: 'true', mutate: 'src/new.ts,src/two.ts', reason: 'changed' });
  });
});

describe('a change of comments alone', () => {
  afterEach(cleanRepos);

  it('mutates nothing, and the change beside it', async () => {
    isolateGit();
    const app = repo({ 'src/a.ts': '// long\nexport const a = 1;\n', 'src/b.ts': 'export const b = 1;\n' });
    app.commit({ 'src/a.ts': '// short\nexport const a = 1;\n', 'src/b.ts': 'export const b = 2;\n' });
    const { changed, io } = gitScope(app.root, 'HEAD~1', null);
    const entries = await scopeEntries(
      changed,
      { mutate: ['src/**/*.ts'], testSubjects: true, formatCheck: false },
      io,
    );
    expect(entries).toEqual(['src/b.ts:1-1']);
    expect(io.sameCode?.('src/a.ts')).toBe(true);
    expect(io.sameCode?.('src/none.ts')).toBe(false);
  });

  it('cannot say for a file on one side alone', () => {
    isolateGit();
    const app = repo({ 'a.yml': '# a\n' });
    app.commit({ 'b.yml': '# b\n' });
    const { io } = gitScope(app.root, 'HEAD~1', null);
    expect(io.sameCode?.('b.yml')).toBe(false);
  });
});
