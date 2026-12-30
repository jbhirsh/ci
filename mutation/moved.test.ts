import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { moved } from './moved.ts';
import { prScope } from './scope.ts';
import type { ScopeIo } from './scope.ts';
import type { Settings } from './settings.ts';

const api = createRequire(import.meta.url)('typescript') as typeof import('typescript');

type Files = Record<string, string>;
const IMPORTS = `import { a } from './a.ts';
import { launch } from './b.ts';
`;
const HELPER = `const app = (n: number) => ({ n });
`;
const PURE = `  it('adds', () => expect(a(app(1))).toBe(1));
`;
const REAL = `  it('runs', async () => expect(await launch(app(2))).toBe(2));
`;
const HEAD = `describe('a', () => {
`;
const WHOLE = { 'a.test.ts': IMPORTS + HELPER + HEAD + PURE + REAL + '});\n' };
/** WHOLE in two, each with the helper and what it imports. */
const SPLIT = {
  'a.test.ts': `import { a } from './a.ts';\n${HELPER}${HEAD}${PURE}});\n`,
  'a.integration.test.ts': `import { launch } from './b.ts';\n${HELPER}${HEAD}${REAL}});\n`,
};

/** The test files of `before` and `now` that count as only moved. */
function kept(before: Files, now: Files, parser: typeof api | null = api) {
  const files = [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((f) => f.includes('.test.'));
  const reads = { before: (f: string) => before[f] ?? null, now: (f: string) => now[f] ?? null, api: parser };
  // the helpers here are named for it, as an app's are kept out of its mutate patterns
  return [...moved(files, reads, (file) => !/test/.test(file))].sort();
}
const BOTH = ['a.integration.test.ts', 'a.test.ts'];

describe('moved', () => {
  it('knows a file split in two, whatever each half no longer needs', () => {
    expect(kept(WHOLE, SPLIT)).toEqual(BOTH);
  });

  it('knows a file renamed, and one whose tests changed places', () => {
    expect(kept(WHOLE, { 'a.integration.test.ts': WHOLE['a.test.ts'] })).toEqual(BOTH);
    expect(kept(WHOLE, { 'a.test.ts': IMPORTS + HELPER + HEAD + REAL + PURE + '});\n' })).toEqual(['a.test.ts']);
  });

  it('knows a split of tests that share a mock named as a suite is', () => {
    const mock = "vi.mock('./c.ts', () => ({ describe: vi.fn() }));\n";
    const all = (files: Files) => Object.fromEntries(Object.entries(files).map(([f, text]) => [f, mock + text]));
    expect(kept(all(WHOLE), all(SPLIT))).toEqual(BOTH);
  });

  it('counts a comment or layout as no change', () => {
    const now = { ...SPLIT, 'a.test.ts': `// about a\n${SPLIT['a.test.ts'].replace(' => (', '   =>\n (')}` };
    expect(kept(WHOLE, now)).toEqual(BOTH);
  });

  it('knows a test that says the new name of one beside it, and counts any other new name', () => {
    const audit = (name: string) => ({ 'b/all.test.ts': `it('is there', () => read('${name}'));\n` });
    const was = { ...audit('a.test.ts'), 'b/a.test.ts': PURE, 'b/c.test.ts': REAL };
    const is = (name: string) => ({ ...audit(name), 'b/a.integration.test.ts': PURE, 'b/c.test.ts': REAL });
    expect(kept(was, is('a.integration.test.ts'))).toContain('b/all.test.ts');
    expect(kept(was, is('c.test.ts'))).not.toContain('b/all.test.ts');
    expect(kept(was, is('none.test.ts'))).not.toContain('b/all.test.ts');
  });

  it('knows nothing without TypeScript, as before the install', () => {
    expect(kept(WHOLE, SPLIT, null)).toEqual([]);
  });

  it.each([
    ['a test’s own text', 'toBe(1)', 'toBeDefined()'],
    ['its suite', "describe('a'", "describe.skip('a'"],
    ['a helper', '=> ({ n })', '=> ({ n: 0 })'],
    ['what a name is imported from', "'./a.ts'", "'./fake.ts'"],
    ['which export a name is', '{ a }', '{ b as a }'],
    ['a mock beside the tests', 'const app', "vi.mock('./a.ts');\nconst app"],
    [
      'a mock that has a `describe` of its own',
      'const app',
      "vi.mock('./c.ts', () => ({ describe: vi.fn() }));\nconst app",
    ],
    ['a hook in the suite', "  it('adds'", "  beforeEach(() => stub());\n  it('adds'"],
    ['a name the test had from elsewhere', 'const app', 'const expect = () => fake;\nconst app'],
  ])('counts a split that also changed %s', (_, from, to) => {
    const now = { ...SPLIT, 'a.test.ts': SPLIT['a.test.ts'].replace(from, to) };
    expect(now).not.toEqual(SPLIT);
    // the other half's tests moved as they were
    expect(kept(WHOLE, now)).toEqual(['a.integration.test.ts']);
  });

  it('counts a test that is gone, one that is new, and one kept once of two', () => {
    expect(kept(WHOLE, { 'a.test.ts': SPLIT['a.test.ts'] })).toEqual([]);
    expect(kept(WHOLE, { 'a.test.ts': WHOLE['a.test.ts'] + "it('more', () => {});\n" })).toEqual([]);
    const twice = { 'a.test.ts': IMPORTS + HELPER + HEAD + PURE + PURE + '});\n' };
    expect(kept(twice, { 'a.test.ts': IMPORTS + HELPER + HEAD + PURE + '});\n' })).toEqual([]);
  });

  it('lets a half name something its tests do not use', () => {
    expect(kept(WHOLE, { ...SPLIT, 'a.test.ts': `const more = 1;\n${SPLIT['a.test.ts']}` })).toEqual(BOTH);
  });

  it.each([
    ['a default import', "import x from './x.ts';", "import x from './y.ts';"],
    ['a namespace import', "import * as x from './x.ts';", "import * as x from './y.ts';"],
    ['a function', 'function x() {}', 'function x() { fake(); }'],
    ['a class', 'class x {}', 'class x { y = 1 }'],
    ['a type', 'type x = 1;', 'type x = 2;'],
    ['a name taken from an object', 'const { x } = one();', 'const { x } = two();'],
    ['a name taken from a list in one', 'const { y: [, x] } = one();', 'const { y: [, x] } = two();'],
    ['the second name of a statement', 'const y = 0, x = 1;', 'const y = 0, x = 2;'],
    ['what a string says', "const x = 'an export y';", "const x = 'an y';"],
  ])('reads %s', (_, was, is) => {
    const file = (line: string) => ({ 'a.test.ts': `${line}\n${WHOLE['a.test.ts'].replace('toBe(1)', 'toBe<x>(x)')}` });
    expect(kept(file(was), file(was))).toEqual(['a.test.ts']);
    expect(kept(file(was), file(is))).toEqual([]);
  });

  it('reads a suite with options, a table or no body of its own', () => {
    const suite = (head: string, end = '});') => ({ 'a.test.ts': `${IMPORTS}${HELPER}${head}\n${PURE}${end}\n` });
    const same = (one: Files, other: Files) => kept(one, other).length === 1;
    const slow = suite("describe('a', { timeout: 1 }, () => {");
    expect(same(slow, slow)).toBe(true);
    expect(same(slow, suite("describe('a', { timeout: 2 }, () => {"))).toBe(false);
    expect(same(slow, suite("describe('a', function () {"))).toBe(false);
    expect(same(suite("describe.each([1])('a', (n) => {"), suite("describe.each([1])('a', (m) => {"))).toBe(false);
    // the whole suite is then one test
    const named = (n: number) =>
      suite("describe('a', all);\ndescribe('b', () => it('c', () => {", `  expect(${n}); }));`);
    expect(same(named(1), named(1))).toBe(true);
    expect(same(named(1), named(2))).toBe(false);
  });

  it('reads two suites of one name as one, hooks and all', () => {
    const twice = (hook: string) => ({ 'a.test.ts': `${HEAD}${hook}${PURE}});\n${HEAD}${REAL}});\n` });
    expect(kept(twice(''), twice(''))).toEqual(['a.test.ts']);
    expect(kept(twice('beforeEach(go);\n'), twice(''))).toEqual([]);
  });

  it('counts a file no test is read in', () => {
    expect(kept({ 'a.test.ts': IMPORTS }, {})).toEqual([]);
    expect(kept(WHOLE, { ...SPLIT, 'b.test.ts': 'checkAll();\n' })).toEqual(BOTH);
  });

  it('counts a mock, hook or spy a half lost, though the spy has a name', () => {
    const with_ = (line: string) => ({ 'a.test.ts': WHOLE['a.test.ts'].replace(HEAD, `${line}\n${HEAD}`) });
    expect(kept(with_("vi.mock('./c.ts');"), SPLIT)).toEqual([]);
    expect(kept(with_('const log = vi.spyOn(console, "log").mockReturnValue();'), SPLIT)).toEqual([]);
    expect(kept(with_("import './setup.ts';"), SPLIT)).toEqual([]);
    expect(kept(with_('const n = 1, log = vi.spyOn(console, "log");'), SPLIT)).toEqual([]);
    // these change nothing until a test uses them
    expect(kept(with_('function log() {}'), SPLIT)).toEqual(BOTH);
    expect(kept(with_('const log = vi.fn();'), SPLIT)).toEqual(BOTH);
    expect(kept(with_('const { log, more: [x] } = tools();'), SPLIT)).toEqual(BOTH);
  });

  it('takes a loop of tests as one test', () => {
    const loop = (n: number) => `for (const n of [1, ${n}]) {\n  it(\`takes \${n}\`, () => expect(a(n)).toBe(n));\n}\n`;
    const before = { 'a.test.ts': IMPORTS + loop(2) + REAL };
    const now = (n: number) => ({
      'a.test.ts': `import { a } from './a.ts';\n${loop(n)}`,
      'a.integration.test.ts': `import { launch } from './b.ts';\n${REAL}`,
    });
    expect(kept(before, now(2))).toEqual(BOTH);
    expect(kept(before, now(3))).toEqual(['a.integration.test.ts']);
  });

  it('follows a helper to a new file, and what it needs to another', () => {
    const helper = HELPER.replace('{ n }', '{ n: one }');
    const half = (test: string) => `import { a } from './a.ts';\nimport { app } from './test-app.ts';\n${test}`;
    const now = (change: Files = {}): Files => ({
      'a.test.ts': half(PURE),
      'a.integration.test.ts': half(REAL.replace('launch', 'a')),
      'test-app.ts': `import { one } from './test-one.ts';\nexport ${helper}`,
      'test-one.ts': 'export const one = 1;\n',
      ...change,
    });
    const whole = PURE + REAL.replace('launch', 'a');
    const before = { 'a.test.ts': `import { a } from './a.ts';\nconst one = 1;\n${helper}${whole}` };
    expect(kept(before, now())).toEqual(BOTH);
    const changed: Files[] = [
      { 'test-app.ts': now()['test-app.ts'].replace(': one', ': one + 1') },
      { 'test-one.ts': 'export const one = 2;\n' },
      { 'test-one.ts': 'export const one = 1;\nvi.useFakeTimers();\n' },
    ];
    for (const change of changed) expect(kept(before, now(change))).toEqual([]);
    // the same with helpers that were there before
    const there = now({ 'a.test.ts': half(whole) });
    delete there['a.integration.test.ts'];
    expect(kept(there, now())).toEqual(BOTH);
    for (const change of changed) expect(kept(there, now(change))).toEqual([]);
  });

  it('reads a name a helper passes on, or that the test takes whole, by the helper’s text', () => {
    const files = (helper: string, take: string) => ({
      'a.test.ts': `import ${take} from './test-app.ts';\nit('a', () => app.go());\n`,
      'test-app.ts': helper,
    });
    for (const take of ['{ app }', '* as app', 'app']) {
      const was = files("export * from './a.ts';\n", take);
      expect(kept(was, was)).toEqual(['a.test.ts']);
      expect(kept(was, files("export * from './b.ts';\n", take))).toEqual([]);
    }
    const all = (go: string) => files(`export const go = ${go};\n`, '* as app');
    expect(kept(all('one'), all('two'))).toEqual([]);
    const renamed = (one: number) => ({
      ...files("import { one as app } from './test-one.ts';\nexport { app };\n", '{ app }'),
      'test-one.ts': `export const one = ${one};\n`,
    });
    expect(kept(renamed(1), renamed(1))).toEqual(['a.test.ts']);
    expect(kept(renamed(1), renamed(2))).toEqual([]);
  });

  it('counts a half that lost a constant whose making sets something up', () => {
    const setup = `const strict = () => {\n  beforeEach(() => vi.stubEnv('A', ''));\n  return 1;\n};\n`;
    const at = (line: string) => ({ 'a.test.ts': `${setup}${line}\n${PURE}${REAL}` });
    const now = { 'a.test.ts': PURE, 'a.integration.test.ts': REAL };
    expect(kept(at('const home = strict();'), now)).toEqual([]);
    expect(kept(at('const home = () => strict();'), now)).toEqual(BOTH);
  });

  it('resolves a relative path from the file’s folder, and knows one a move rewrote', () => {
    const at = (path: string) => `import { a } from '${path}';\nit('a', () => a(import('${path}')));\n`;
    const was = { 'x/a.test.ts': at('./s.ts') };
    expect(kept(was, { 'y/a.test.ts': at('../x/s.ts') })).toEqual(['x/a.test.ts', 'y/a.test.ts']);
    expect(kept(was, { 'y/a.test.ts': at('./s.ts') })).toEqual([]);
    expect(kept(was, { 'x/a.test.ts': at('./s.ts').replace("import('./s", "import('./t") })).toEqual([]);
  });

  it.each([
    ['a type', "type(x as import('PATH').T)"],
    ['a mocked module', "vi.mock('PATH')"],
    ['a file beside the test', "new URL('PATH', import.meta.url)"],
  ])('follows the path of %s across folders', (_, use) => {
    const at = (path: string) => `it('a', () => a(${use.replace('PATH', path)}));\n`;
    expect(kept({ 'x/a.test.ts': at('./s.ts') }, { 'y/a.test.ts': at('../x/s.ts') })).toHaveLength(2);
    expect(kept({ 'x/a.test.ts': at('./s.ts') }, { 'y/a.test.ts': at('./s.ts') })).toEqual([]);
  });

  it.each(["read('PATH')", "new URL('PATH', base)", "['PATH']", "vi.mocked(a)('PATH')"])(
    'keeps a path that is only data as it is written: %s',
    (use) => {
      const at = (path: string) => `it('a', () => a(${use.replace('PATH', path)}));\n`;
      expect(kept({ 'a.test.ts': at('./a/../b') }, { 'a.test.ts': at('./b') })).toEqual([]);
      expect(kept({ 'x/a.test.ts': at('./b') }, { 'y/a.test.ts': at('./b') })).toHaveLength(2);
    },
  );

  it.each([
    ['without an extension', "import { check } from './test-h';\nit('a', () => check(1));", {}],
    ['by the .js name of a TypeScript file', "import { check } from './test-h.js';\nit('a', () => check(1));", {}],
    ['as it runs', "it('a', async () => (await import('./test-h.ts')).check(1));", {}],
    [
      'through a file that passes its name on',
      "import { check } from './test-i.ts';\nit('a', () => check(1));",
      {
        'test-i.ts': "export { check } from './test-h.ts';\n",
      },
    ],
    [
      'through a file that renames it',
      "import { ok } from './test-i.ts';\nit('a', () => ok(1));",
      {
        'test-i.ts': "export { check as ok } from './test-h.ts';\n",
      },
    ],
    [
      'through a file that passes on everything',
      "import { check } from './test-i.ts';\nit('a', () => check(1));",
      {
        'test-i.ts': "export * from './test-h.ts';\n",
      },
    ],
    [
      'as it runs, through a file that passes on everything',
      "it('a', async () => (await import('./test-i.ts')).check(1));",
      {
        'test-i.ts': "export * from './test-h.ts';\n",
      },
    ],
    [
      'through one taken whole',
      "import * as i from './test-i.ts';\nit('a', () => i.go(1));",
      {
        'test-i.ts': "import { check } from './test-h.ts';\nexport const go = (x) => check(x);\n",
      },
    ],
  ])('reads a helper loaded %s', (_, text, more: Record<string, string>) => {
    const side = (test: string, check: string) => ({
      [test]: text,
      ...more,
      'test-h.ts': `export const check = (x) => ${check};\n`,
    });
    expect(kept(side('a.test.ts', 'expect(x)'), side('b.test.ts', 'expect(x)'))).toHaveLength(2);
    expect(kept(side('a.test.ts', 'expect(x)'), side('b.test.ts', 'x'))).toEqual([]);
  });

  it('ends at two helpers that pass the same name to each other', () => {
    const files = (test: string, z: number) => ({
      [test]: "import { x } from './test-h.ts';\nit('a', () => x());\n",
      'test-h.ts': "export { x } from './test-i.ts';\n",
      'test-i.ts': `export { x } from './test-h.ts';\nexport const z = ${z};\n`,
    });
    expect(kept(files('a.test.ts', 1), files('b.test.ts', 1))).toHaveLength(2);
    expect(kept(files('a.test.ts', 1), files('b.test.ts', 2))).toEqual([]);
  });

  it.each([
    'const was = stub(() => (globalThis.fetch = null));',
    "const env = Object.assign(process.env, { TZ: 'UTC' });",
    "const made = Object.defineProperty(window, 'x', {});",
    'const h = vi.hoisted(() => open());',
    "const s = new Server(() => (process.env.TZ = 'UTC'));",
  ])('counts a constant that changes what tests share: %s', (line) => {
    const test = "it('a', () => a());\n";
    expect(kept({ 'a.test.ts': `${line}\n${test}` }, { 'a.test.ts': test })).toEqual([]);
  });

  it('counts a test moved to where only Playwright looks, but not one moved within it', () => {
    const test = "it('a', () => a());\n";
    expect(kept({ 'src/a.test.ts': test }, { 'e2e/a.test.ts': test })).toEqual([]);
    expect(kept({ 'x/e2e/a.test.ts': test }, { 'e2e/a.test.ts': test })).toHaveLength(2);
    expect(kept({ 'some2e/a.test.ts': test }, { 'src/a.test.ts': test })).toHaveLength(2);
  });

  it('tells which name an import has', () => {
    const file = (name: string) => ({
      'a.test.ts': `import { x as ${name} } from './x.ts';\nit('a', () => go(a, b));\n`,
    });
    expect(kept(file('a'), file('b'))).toEqual([]);
  });

  it('reads helpers that import each other, but not a source a test imports', () => {
    const files = (hook: string, source: string) => ({
      'a.test.ts': `import { x } from './test-x.ts';\nimport { a } from './a.ts';\nit('a', () => a(x));\n`,
      'test-x.ts': "import './test-y.ts';\nexport const x = 1;\n",
      'test-y.ts': `import './test-x.ts';\n${hook}\n`,
      'a.ts': source,
    });
    expect(
      kept(files('beforeEach(go);', 'export const a = 1;'), files('beforeEach(go);', 'export const a = 2;')),
    ).toEqual(['a.test.ts']);
    expect(kept(files('beforeEach(go);', ''), files('', ''))).toEqual([]);
  });

  it('keeps apart the names of a helper, a suite and the test file', () => {
    const files = (own: string, inner = '') => ({
      'a.test.ts': `import { app } from './test-app.ts';\nconst one = ${own};\n${HEAD}${inner}  it('a', () => app(one));\n});\n`,
      'test-app.ts': 'const one = 5;\nexport const app = () => one;\n',
    });
    expect(kept(files('1'), files('1'))).toEqual(['a.test.ts']);
    expect(kept(files('1'), files('2'))).toEqual([]);
    expect(kept(files('1'), files('1', '  const one = 1;\n'))).toEqual(['a.test.ts']);
    expect(kept(files('1'), files('1', '  const one = 3;\n'))).toEqual([]);
  });

  it('knows a name of a test’s own from the file’s', () => {
    const own = [
      'const { x } = go();\n  x();',
      '((x) => x)(1);',
      'for (const x of []) x();',
      'for (const x in {}) x();',
      'for (let x = 0; x; ) x++;',
      'const { a: [x] } = go();\n  x();',
      'const { x: y } = go();\n  y();',
      'go({ x: 1 });',
      'go().x();',
      'go<{ x: 1 }>();',
      'go<x.y>();'.replace('x.y', 'y.x'),
      'function x() {}\n  x();',
    ];
    const file = (line: string, test: string) => ({ 'a.test.ts': `${line}\nit('a', () => {\n  ${test}\n});\n` });
    for (const test of own)
      expect([test, kept(file('const x = 1;', test), file('const x = 2;', test))]).toEqual([test, ['a.test.ts']]);
    for (const test of [
      'go({ x });',
      'go({ [x]: 1 });',
      'go<x.y>();',
      'for (; x; ) go();',
      'x.y();',
      'const { y = x } = go();',
    ])
      expect([test, kept(file('const x = 1;', test), file('const x = 2;', test))]).toEqual([test, []]);
  });

  it('counts a change of the environment the file runs in', () => {
    const file = (name: string) => ({ 'a.test.ts': `// @vitest-environment ${name}\n${PURE}` });
    expect(kept(file('node'), file('node'))).toEqual(['a.test.ts']);
    expect(kept(file('node'), file('jsdom'))).toEqual([]);
    expect(kept(file('node'), { 'a.test.ts': PURE })).toEqual([]);
  });
});

describe('a PR that splits a test file', () => {
  const scope = (now: Files) => {
    const sources = { 'a.ts': 'export const a = 1;\n' };
    const files: Files = { ...sources, ...now };
    const io: ScopeIo = {
      api,
      before: (f) => ({ ...sources, ...WHOLE })[f as 'a.ts'] ?? null,
      now: (f) => files[f] ?? null,
      format: () => Promise.resolve(null),
      exists: (f) => f in files,
      ranges: () => null,
    };
    const names = Object.keys(now);
    return prScope({
      changed: names,
      removed: [],
      touched: names,
      mutate: ['**/*.ts', '!**/*.test.ts'],
      settings: { testSubjects: true, formatCheck: false, smoke: [], wiring: [] } as unknown as Settings,
      io,
    });
  };

  it('mutates nothing for it, and the source when a test changed too', async () => {
    expect(await scope(SPLIT)).toEqual({ entries: [], reason: 'none' });
    const weaker = { ...SPLIT, 'a.test.ts': SPLIT['a.test.ts'].replace('toBe(1)', 'toBeDefined()') };
    expect((await scope(weaker)).entries).toEqual(['a.ts']);
  });
});
