import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { changedIn, parts, recorded, rewritten, weakened } from './weakened2.ts';
import { imported } from './scope.ts';
import type { Reads } from './weakened2.ts';
import type { Report } from './report.ts';

const api = createRequire(import.meta.url)('typescript') as typeof import('typescript');

const FILE = `import { a } from '../a';
const rows = [1, 2];
describe('card', () => {
  beforeEach(() => stub(rows));
  it('shows', () => expect(a).toBe(true));
  it.each(rows)('counts %s', (n) => expect(n).toBeTruthy());
});
test('alone', () => {});
`;
/** main's ids, at the lines of FILE's tests. */
const tests = [5, 6, 8].map((line) => ({ id: `t${line}`, location: { start: { line } } }));
const change = (from: string, to: string) => changedIn('x.test.tsx', FILE, FILE.replace(from, to), tests, api);

describe('parts', () => {
  it('splits a file into tests, imports and what the tests share', () => {
    const found = parts(api, 'x.test.tsx', FILE);
    expect(found.tests.map((t) => [t.first, t.last])).toEqual([
      [5, 5],
      [6, 6],
      [8, 8],
    ]);
    expect(found.imports).toHaveLength(1);
    expect(found.shared).toHaveLength(3);
  });
});

describe('changedIn', () => {
  it('names only the tests whose own text changed or went', () => {
    expect(change('toBe(true)', 'toBeDefined()')).toEqual(['t5']);
    expect(change("test('alone', () => {});", '')).toEqual(['t8']);
    expect(change('(n) => expect(n).toBeTruthy()', '(n) => n')).toEqual(['t6']);
    expect(change("it('shows'", "it.skip('shows'")).toEqual(['t5']);
  });

  it('counts no comment, layout, new import or new test', () => {
    expect(change('const rows = [1, 2];', '// the rows\nconst rows = [1, /* two */ 2];')).toEqual([]);
    expect(change("from '../a';", "from '../a';\nimport { b } from '../b';")).toEqual([]);
    expect(change("test('alone'", "it('more', () => {});\ntest('alone'")).toEqual([]);
  });

  it('counts only the tests of a suite that changed its head, or went', () => {
    expect(change("describe('card'", "describe.skip('card'")).toEqual(['t5', 't6']);
    expect(
      changedIn(
        'x.test.tsx',
        FILE,
        "import { a } from '../a';\nconst rows = [1, 2];\ntest('alone', () => {});\n",
        tests,
        api,
      ),
    ).toEqual(['t5', 't6']);
  });

  it.each([
    ["test('alone'", "it.only('more', () => {});\ntest('alone'"],
    ["test('alone'", "fit('more', () => {});\ntest('alone'"],
    ["test('alone'", "it.only.each([1])('more', () => {});\ntest('alone'"],
    ["test('alone'", "describe.only('more', () => {});\ntest('alone'"],
    ["it('shows'", "it.only('shows'"],
    ["test('alone'", "it('more', () => { vi.mock('../a'); });\ntest('alone'"],
    ["test('alone'", "describe('more', () => { vi.stubGlobal('a', 1); });\ntest('alone'"],
    ["test('alone'", "describe('more', () => { beforeEach(() => { vi.mock('../a'); }); });\ntest('alone'"],
  ])('counts every test when a new one stops or changes the rest: %s to %s', (from, to) => {
    expect(change(from, to)).toBeNull();
  });

  it('counts every test when a suite that makes its own in a loop went, or was skipped or edited', () => {
    const looped = (suite: string) => `it('a', f);\n${suite}`;
    const held = [
      { id: 'a', location: { start: { line: 1 } } },
      { id: 'b', location: { start: { line: 2 } } },
    ];
    for (const loop of ['for (const r of rows) it(r, f);', 'rows.forEach((r) => it(r, f));', 'if (on) it(r, f);']) {
      const before = looped(`describe('card', () => { ${loop} });\n`);
      const to = (now: string) => changedIn('x.test.ts', before, now, held, api);
      expect(to(looped(''))).toBeNull();
      expect(to(before.replace('describe(', 'describe.skip('))).toBeNull();
      expect(to(before.replace('(r, f)', '(r, g)'))).toBeNull();
    }
  });

  it('counts nothing for a new suite that keeps to itself', () => {
    const suite =
      "describe('more', () => {\n  const stub = vi.fn();\n  beforeEach(() => vi.useFakeTimers());\n  it('is only new', () => {});\n});\n";
    expect(change("test('alone'", `${suite}test('alone'`)).toEqual([]);
    expect(change("  it('shows'", `${suite}  it('shows'`)).toEqual([]);
  });

  it('counts every test when what they share changed', () => {
    expect(change('[1, 2]', '[1]')).toBeNull();
    expect(change('stub(rows)', 'stub([])')).toBeNull();
    expect(change('beforeEach', 'afterEach')).toBeNull();
    expect(change("from '../a';", "from '../fake';")).toBeNull();
    expect(change('const rows', "vi.mock('../a');\nconst rows")).toBeNull();
  });

  it('counts a test with no line', () => {
    expect(changedIn('x.test.ts', FILE, FILE, [{ id: 'lost' }], api)).toEqual(['lost']);
  });
});

const reads = (before: Record<string, string>, now: Record<string, string>): Reads => ({
  before: (file) => before[file] ?? null,
  now: (file) => now[file] ?? null,
  api,
});

describe('rewritten', () => {
  const helper = 'export const one = 1;\n';
  const is = (now: string | null, file = 'src/__tests__/h.ts') =>
    rewritten(file, reads({ [file]: helper }, now === null ? {} : { [file]: now }));

  it('lets a helper only gain declarations', () => {
    expect(is(helper)).toBe(false);
    expect(is(`import x from 'x';\n// new\n${helper}export function two() {}\n`)).toBe(false);
    expect(is('export const one = 2;\n')).toBe(true);
    expect(is(`${helper}vi.stubGlobal('fetch', null);\n`)).toBe(true);
    expect(is(null)).toBe(true);
    expect(rewritten('new.ts', reads({}, { 'new.ts': helper }))).toBe(false);
  });

  it('counts any change to a fixture, or to a script it cannot read', () => {
    expect(is('{}', 'test-fixtures/games.json')).toBe(true);
    const blind = { ...reads({ 'h.ts': helper }, { 'h.ts': `${helper}export const b = 1;\n` }), api: null };
    expect(rewritten('h.ts', blind)).toBe(true);
  });
});

describe('weakened', () => {
  const report = (...names: string[]) =>
    ({
      testFiles: Object.fromEntries(
        names.map((name) => [name, { source: FILE, tests: tests.map((t) => ({ ...t, id: `${name}:${t.id}` })) }]),
      ),
    }) as unknown as Report;
  const run = (changed: string[], now: Record<string, string>, loads: Record<string, string[]> = {}, parser = true) =>
    weakened(
      report('src/__tests__/A.test.tsx', 'src/__tests__/B.test.tsx'),
      changed,
      '/repo',
      {
        ...reads(
          { 'src/__tests__/helper.ts': 'export const n = 1;\n', 'src/__mocks__/m.ts': 'export const m = 1;\n' },
          now,
        ),
        api: parser ? api : null,
      },
      (file) => loads[file] ?? [],
    );
  const A = 'src/__tests__/A.test.tsx';

  it('takes the changed tests of a changed file, against what main ran', () => {
    const found = run([A], { [A]: FILE.replace('toBe(true)', 'toBeDefined()') });
    expect([...found.ids]).toEqual([`${A}:t5`]);
    expect(found.files).toEqual([A]);
    expect(run([A], { [A]: FILE })).toEqual({ ids: new Set(), files: [] });
  });

  it("finds a test by its line in main's text, where the merge base moved it", () => {
    const moved = `const more = 1;\n${FILE}`;
    const found = weakened(
      report(A),
      [A],
      '/repo',
      reads({ [A]: moved }, { [A]: moved.replace('toBe(true)', 'toBeDefined()') }),
      () => [],
    );
    // the merge base's added line is shared and new to main's text, so the file counts whole
    expect(found.ids.size).toBe(3);
    const commented = `// more\n${FILE}`;
    const one = weakened(
      report(A),
      [A],
      '/repo',
      reads({ [A]: commented }, { [A]: commented.replace('toBe(true)', 'toBeDefined()') }),
      () => [],
    );
    expect([...one.ids]).toEqual([`${A}:t5`]);
  });

  it('takes a whole file when it is gone, or cannot be read', () => {
    expect(run([A], {}).ids.size).toBe(3);
    expect(run([A], { [A]: FILE }, {}, false).ids.size).toBe(3);
  });

  it('takes every test that loads a rewritten helper, however far off', () => {
    const loads = { [A]: ['src/__tests__/other.ts'], 'src/__tests__/other.ts': ['src/__tests__/helper.ts'] };
    const found = run(['src/__tests__/helper.ts'], {}, loads);
    expect(found.files).toEqual([A]);
    expect(found.ids.size).toBe(3);
  });

  it('takes every test when a mock Jest loads by itself changed', () => {
    expect(run(['src/__mocks__/m.ts'], {}).ids.size).toBe(6);
  });
});

describe('what counts as a test or a suite', () => {
  const read = (text: string, file = 'x.test.ts') => parts(api, file, text);

  it('takes only calls of exactly those names', () => {
    const found = read(
      "xit('a', f);\nfit('b', f);\ntest.each`\n  n\n  ${1}\n`('c', f);\nsubmit();\nitems();\nlatest();",
    );
    expect(found.tests).toHaveLength(3);
    // the focused one stops the rest
    expect(found.shared).toEqual([expect.stringMatching(/^file: fit/), 'submit();', 'items();', 'latest();']);
  });

  it('takes only a focused test or suite for one', () => {
    const shared = read("fitness();\nfakeit();\nit('a', () => list.only());").shared;
    expect(shared).toEqual(['fitness();', 'fakeit();']);
  });

  it('opens only a suite with a body it can read', () => {
    const suites = read("xdescribe('a', () => { it('b', f); });");
    expect(suites.tests).toHaveLength(1);
    for (const whole of [
      "mydescribe('a', () => { it('b', f); });",
      "describeAll('a', () => { it('b', f); });",
      "describe('a', () => it('b', f));",
      "describe('a', named);",
    ]) {
      expect(read(whole)).toMatchObject({ tests: [], shared: [expect.any(String)] });
    }
  });

  it('reads a .ts file as TypeScript, wherever it sits', () => {
    const found = read("const n = <number>value;\nit('a', f);", 'src/box/a.test.ts');
    expect(found.tests).toHaveLength(1);
  });

  it('counts a renamed suite, and one of two same tests removed', () => {
    expect(change("describe('card'", "describe('cards'")).toEqual(['t5', 't6']);
    const twice = "it('a', f);\nit('a', f);\n";
    const lines = [1, 2].map((line) => ({ id: `${line}`, location: { start: { line } } }));
    expect(changedIn('x.test.ts', twice, "it('a', f);\n", lines, api)).toEqual([]);
    expect(changedIn('x.test.ts', twice, '', [...lines, { id: '3', location: {} }], api)).toEqual(['1', '2', '3']);
  });
});

describe('a helper at its edges', () => {
  const is = (before: string, now: string, file = 'src/test/h.mjs') =>
    rewritten(file, reads({ [file]: before }, { [file]: now }));

  it('keeps its own statements, each as often', () => {
    expect(is('f();\n', 'f();\nconst a = 1;\n')).toBe(false);
    expect(is('f();\nf();\n', 'f();\n')).toBe(true);
    expect(is('a();\nconst b = 1;\n', 'const b = 1;\n')).toBe(true);
    for (const added of ['if (x) y();', 'for (;;) y();', 'for (const a of b) y();']) {
      expect(is('', added)).toBe(true);
    }
  });

  it('compares a file that is no script as text', () => {
    expect(is('{}', '{ }', 'fixtures/a.json')).toBe(true);
  });
});

describe('which files count as shared', () => {
  const A = 'src/__tests__/A.test.tsx';
  const B = 'src/__tests__/B.test.tsx';
  const before = { 'src/data/x.ts': 'export const x = 1;\n', '__mocks__/m.ts': 'export const m = 1;\n' };
  const report = {
    testFiles: { [A]: { source: FILE, tests }, [B]: {} },
  } as unknown as Report;
  const run = (changed: string[], loads: (file: string) => string[], now: Record<string, string> = {}) =>
    weakened(report, changed, '/repo', reads(before, now), loads);

  it('takes no source file, no changed test and no helper that only gained', () => {
    expect(run(['src/data/x.ts'], () => ['src/data/x.ts']).ids.size).toBe(0);
    const imports = (file: string) => (file === B ? [A] : []);
    expect(run([A], imports, { [A]: FILE }).ids.size).toBe(0);
    const helper = 'src/test/h.ts';
    expect(run([helper], () => [helper], { [helper]: 'export const n = 1;\n' }).ids.size).toBe(0);
  });

  it('takes a mock at the root', () => {
    expect(run(['__mocks__/m.ts'], () => []).files).toEqual([A]);
  });

  it('follows no import when nothing shared changed', () => {
    const loads = vi.fn(() => []);
    run([A], loads, { [A]: FILE });
    expect(loads).not.toHaveBeenCalled();
  });
});

describe('imported', () => {
  it('follows an import of a fixture', () => {
    const exists = (file: string) => file === 'test-fixtures/a.json';
    expect(imported('src/h.ts', "import a from '../test-fixtures/a.json';", exists)).toEqual(['test-fixtures/a.json']);
  });
});

describe('recorded', () => {
  const at = 'src/__tests__/A.test.tsx';
  /** Whether main's results, run on `ran`, hold what the PR changes from `before` to `now`. */
  const is = (now: string | null, before: string | null = FILE, ran: string | null = FILE, parser = true) =>
    recorded(
      (ran === null ? {} : { testFiles: { [`/repo/${at}`]: { source: ran, tests: [] } } }) as Report,
      at,
      '/repo',
      { before: () => before, now: () => now, api: parser ? api : null },
    );
  const edit = (from: string, to: string, text = FILE) => text.replace(from, to);
  const added = edit("test('alone'", "it('more', () => {});\ntest('alone'");

  it('holds a test that was edited or removed, whatever its new body', () => {
    expect(is(edit('toBe(true)', 'toBeDefined()'))).toBe(true);
    expect(is(edit("test('alone', () => {});", ''))).toBe(true);
    expect(is(edit('stub(rows)', 'stub([])'))).toBe(true);
    expect(is(null)).toBe(true);
  });

  it('minds no test the PR adds or renames, in a file of its own too', () => {
    expect(is(FILE)).toBeNull();
    expect(is(added)).toBeNull();
    expect(is(edit("'alone'", "'by itself'"))).toBe(true);
    expect(is(FILE, null)).toBeNull();
    expect(is(FILE, null, null, false)).toBeNull();
    // unless it stops the others
    expect(is(added.replace("it('more'", "it.only('more'"))).toBe(true);
    expect(is(added.replace("it('more'", "it.only('more'"), FILE, null)).toBe(false);
  });

  it('holds no changed test that main added or changed since that run', () => {
    expect(is(FILE, added)).toBe(false);
    const stronger = edit('toBe(true)', 'toStrictEqual(true)');
    expect(is(FILE, stronger)).toBe(false);
    expect(is(edit("test('alone', () => {});", ''), edit('stub(rows)', 'stub([])'))).toBe(false);
    const other = edit("from '../a';", "from '../b';");
    expect(is(edit("test('alone', () => {});", '', other), other)).toBe(false);
  });

  it('minds no change of main that the PR leaves alone', () => {
    const stronger = edit('toBe(true)', 'toStrictEqual(true)');
    expect(is(edit("test('alone', () => {});", '', stronger), stronger)).toBe(true);
    expect(is(edit("from '../a';", "from '../a';\nimport { b } from '../b';", stronger), stronger)).toBeNull();
    // what the tests share changes them all
    expect(is(edit('stub(rows)', 'stub([])', stronger), stronger)).toBe(false);
  });

  it('reads an edited loop of tests as a change, in a file with no other', () => {
    const loop = 'for (const r of rows) it(r, f);\n';
    const edited = loop.replace('f)', 'g)');
    expect(is(edited, loop, loop)).toBe(true);
    // main changed it since
    expect(is(edited, loop, 'for (const r of rows) it(r, h);\n')).toBe(false);
  });

  it('holds nothing of a file main did not run, or that cannot be read', () => {
    expect(is(FILE, FILE, null)).toBe(false);
    expect(is(FILE, FILE, FILE, false)).toBe(false);
  });
});
// Throwaway change, so that a second run starts.
// Throwaway change, so that a second run starts.
