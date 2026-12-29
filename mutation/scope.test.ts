import * as fc from 'fast-check';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { stepOutputs } from '../lib/test-script.ts';
import {
  addedRanges,
  coveredBy,
  formatOnly,
  gitScope,
  imported,
  inMutateScope,
  loadPrettier,
  main,
  mutateEntries,
  prettierFormat,
  prScope,
  scopeEntries,
  scopeFor,
  subjects,
  wiringChanged,
} from './scope.ts';
import { parseSettings, wiringGlobs } from './settings.ts';
import { cleanRepos, isolateGit, repo, writeFiles } from './test-repo.ts';
import type { ScopeIo } from './scope.ts';

const CI_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// The apps' mutate globs as their Stryker configs had them when this moved.
const BOARDGAMES_MUTATE = [
  'src/utils/**/*.ts',
  'src/context/filterReducer.ts',
  'src/components/**/*.tsx',
  'src/App.tsx',
  'src/sw/shell.ts',
  'src/pdfjs/saved.ts',
  'src/client/graphql.ts',
  'api/**/*.ts',
  '!**/*.d.ts',
];
const SIFT_MUTATE = [
  'src/context/**/*.{ts,tsx}',
  'src/services/**/*.ts',
  'src/utils/**/*.ts',
  'src/hooks/**/*.ts',
  '!src/**/index.ts',
  '!src/services/MusicProviderInterface.ts',
  '!src/utils/mockData.ts',
  '!src/services/MockMusicProvider.ts',
];

/**
 * A fake repository: base and head, a space-collapsing Prettier stand-in, changed lines. Default:
 * line 1 if in base; new files none.
 */
function fakeRepo({
  base = {},
  head = {},
  ignored = [],
  lines = {},
}: {
  base?: Record<string, string>;
  head?: Record<string, string>;
  ignored?: string[];
  lines?: Record<string, Array<[number, number]>>;
} = {}): ScopeIo {
  return {
    ranges: (file) => (file in base ? (lines[file] ?? [[1, 1]]) : null),
    before: (file) => base[file] ?? null,
    now: (file) => {
      if (!(file in head)) throw new Error(`no ${file}`);
      return head[file];
    },
    format: async (source, file) => (ignored.includes(file) ? null : source.replace(/ +/g, ' ')),
    exists: (file) => file in head || file in base,
  };
}

const mutate = ['src/**/*.{ts,tsx}', '!src/**/*.test.{ts,tsx}', '!src/legacy.ts'];
const rules = { mutate, testSubjects: true, formatCheck: true };

describe('inMutateScope', () => {
  it('lets a later negation take back what an earlier glob selected', () => {
    expect(inMutateScope('src/a.d.ts', ['src/**/*.ts', '!**/*.d.ts'])).toBe(false);
    expect(inMutateScope('src/a.ts', ['src/**/*.ts', '!**/*.d.ts'])).toBe(true);
  });

  it('applies the globs in order, as Stryker does', () => {
    expect(inMutateScope('src/a.d.ts', ['!**/*.d.ts', 'src/**/*.ts'])).toBe(true);
  });

  it('selects nothing a positive glob does not name', () => {
    expect(inMutateScope('docs/a.ts', ['src/**/*.ts'])).toBe(false);
    expect(inMutateScope('src/a.ts', [])).toBe(false);
  });

  it('does not match into hidden directories', () => {
    expect(inMutateScope('src/.cache/a.ts', ['src/**/*.ts'])).toBe(false);
  });

  it("keeps BoardGames' changed source in scope and drops tests, declarations and the rest", () => {
    const changed = [
      'src/components/GameCard.tsx',
      'src/utils/filterGames.ts',
      'src/context/filterReducer.ts',
      'src/context/FilterContext.tsx',
      'src/App.tsx',
      'src/main.tsx',
      'src/sw/shell.ts',
      'src/sw/sw.ts',
      'src/pdfjs/saved.ts',
      'src/pdfjs/worker.ts',
      'api/graphql.ts',
      'api/_lib/slug.ts',
      'src/__tests__/filterGames.test.ts',
      'src/types/vitest-axe.d.ts',
      'src/utils/env.d.ts',
      'api/_lib/types.d.ts',
      'src/data/games.ts',
      'src/index.css',
      'stryker.config.json',
    ];
    expect(changed.filter((f) => inMutateScope(f, BOARDGAMES_MUTATE))).toEqual([
      'src/components/GameCard.tsx',
      'src/utils/filterGames.ts',
      'src/context/filterReducer.ts',
      'src/App.tsx',
      'src/sw/shell.ts',
      'src/pdfjs/saved.ts',
      'api/graphql.ts',
      'api/_lib/slug.ts',
    ]);
  });

  it("takes sift's context .ts and .tsx and its services', utils' and hooks' .ts", () => {
    const taken = [
      'src/context/SiftContext.tsx',
      'src/context/resumeSession.ts',
      'src/services/SessionStore.ts',
      'src/utils/sorting.ts',
      'src/hooks/usePendingDecision.ts',
      'src/utils/nested/deep.ts',
    ];
    expect(taken.filter((f) => inMutateScope(f, SIFT_MUTATE))).toEqual(taken);
    const left = [
      'src/utils/index.ts',
      'src/services/MusicProviderInterface.ts',
      'src/utils/mockData.ts',
      'src/services/MockMusicProvider.ts',
      'src/components/Button.tsx',
      'src/screens/SiftScreen.tsx',
      'src/hooks/useThing.tsx',
      'src/utils/sorting.js',
      '__tests__/unit/sorting.test.ts',
      'scripts/mutationScope.ts',
      'xsrc/utils/sorting.ts',
    ];
    expect(left.filter((f) => inMutateScope(f, SIFT_MUTATE))).toEqual([]);
  });

  it('never throws, and a trailing negation of everything selects nothing, for any path', async () => {
    await fc.assert(
      fc.property(fc.string(), (file) => {
        expect(typeof inMutateScope(file, mutate)).toBe('boolean');
        expect(inMutateScope(file, [...mutate, '!**'])).toBe(false);
      }),
    );
  });
});

describe('wiringChanged', () => {
  it("is true for a change to what fog-and-frontier's setup rests on", () => {
    const globs = wiringGlobs(
      parseSettings({
        wiring: [
          'vite.config.ts',
          'src/test/setup.ts',
          'tsconfig*.json',
          'package.json',
          'package-lock.json',
          'patches/**',
          '.github/workflows/mutation.yml',
        ],
      }),
    );
    for (const file of [
      'stryker.config.json',
      '.github/ci.json',
      'vite.config.ts',
      'src/test/setup.ts',
      'tsconfig.json',
      'tsconfig.app.json',
      'package.json',
      'package-lock.json',
      'patches/@stryker-mutator+vitest-runner+10.0.0.patch',
      '.github/workflows/mutation.yml',
    ]) {
      expect(wiringChanged(['README.md', file], globs), file).toBe(true);
    }
    expect(
      wiringChanged(
        [
          'docs/screenshots/catalog.png',
          'README.md',
          '.github/workflows/ci.yml',
          '.github/scripts/pr-visuals.mjs',
          'src/test/render.tsx',
          'src/lib/viewMode.ts',
          'api/tsconfig.json',
          'scripts/package.json',
        ],
        globs,
      ),
    ).toBe(false);
  });

  it("counts sift's Jest and Babel setup, and not its source, tests or other workflows", () => {
    const globs = wiringGlobs(
      parseSettings({
        wiring: [
          'stryker.conf*',
          'jest.{config,setup}*',
          'babel.config.*',
          '.babelrc*',
          '__tests__/helpers/*.setup.ts',
          'package.json',
          'package-lock.json',
          'patches/**',
          '.github/workflows/mutation.yml',
          'scripts/stryker-jest-runner.mjs',
          'scripts/strykerTestFiles.ts',
          '__tests__/unit/strykerTestFiles.test.ts',
        ],
      }),
    );
    for (const file of [
      'stryker.config.json',
      'stryker.conf.js',
      'jest.config.js',
      'jest.setup.ts',
      'babel.config.js',
      '.babelrc',
      '__tests__/helpers/clock.setup.ts',
      'patches/@stryker-mutator+jest-runner+10.0.0.patch',
      'scripts/stryker-jest-runner.mjs',
      'scripts/strykerTestFiles.ts',
      '__tests__/unit/strykerTestFiles.test.ts',
    ]) {
      expect(wiringChanged([file], globs), file).toBe(true);
    }
    for (const file of [
      'src/screens/SiftScreen.tsx',
      'src/utils/sorting.ts',
      '__tests__/unit/sorting.test.ts',
      '__tests__/helpers/renderWithProviders.tsx',
      '__mocks__/expo-musickit.ts',
      'CLAUDE.md',
      'scripts/pr-gifs.mjs',
      'src/package.json',
      'my-stryker.config.json',
    ]) {
      expect(wiringChanged([file], globs), file).toBe(false);
    }
  });

  it('is false for nothing', () => {
    expect(wiringChanged([], ['**'])).toBe(false);
  });
});

describe('subjects', () => {
  const exists = (f: string) => ['src/a.ts', 'src/b.tsx', 'src/x.helpers.ts', 'src/x.ts', 'App.tsx'].includes(f);

  it('maps a test to the source it covers, and a source to itself', () => {
    expect(subjects('src/a.test.ts', exists)).toEqual(['src/a.ts']);
    expect(subjects('src/b.test.tsx', exists)).toEqual(['src/b.tsx']);
    expect(subjects('src/__tests__/a.test.ts', exists)).toEqual(['src/a.ts']);
    expect(subjects('__tests__/App.test.tsx', exists)).toEqual(['App.tsx']);
    expect(subjects('src/a.ts', exists)).toEqual(['src/a.ts']);
  });

  it('strips an infix only when no source has the full name', () => {
    expect(subjects('src/x.helpers.test.ts', exists)).toEqual(['src/x.helpers.ts']);
    expect(subjects('src/a.cache.test.ts', exists)).toEqual(['src/a.ts']);
    expect(subjects('src/gone.test.ts', exists)).toEqual([]);
  });

  it('maps an integration test to its source, with an infix or none', () => {
    expect(subjects('src/a.integration.test.ts', exists)).toEqual(['src/a.ts']);
    expect(subjects('src/a.more.integration.test.ts', exists)).toEqual(['src/a.ts']);
    expect(subjects('src/x.helpers.integration.test.ts', exists)).toEqual(['src/x.helpers.ts']);
    expect(subjects('src/a.integration-slow.test.ts', exists)).toEqual(['src/a.ts']);
    expect(subjects('src/gone.more.integration.test.ts', exists)).toEqual([]);
    // A source that is itself named so keeps its test.
    expect(subjects('src/y.integration.test.ts', (f) => ['src/y.integration.ts', 'src/y.ts'].includes(f))).toEqual([
      'src/y.integration.ts',
    ]);
  });

  it('maps a .mjs test to its .mjs source, and either to the other while one is renamed', () => {
    const mixed = (f: string) => ['lib/a.mjs', 'lib/b.ts', 'lib/c.mjs', 'lib/c.ts', 'lib/x.helpers.mjs'].includes(f);
    expect(subjects('lib/a.test.mjs', mixed)).toEqual(['lib/a.mjs']);
    expect(subjects('lib/__tests__/a.test.mjs', mixed)).toEqual(['lib/a.mjs']);
    expect(subjects('lib/a.property.test.mjs', mixed)).toEqual(['lib/a.mjs']);
    expect(subjects('lib/x.helpers.test.mjs', mixed)).toEqual(['lib/x.helpers.mjs']);
    // A module renamed to .ts before its test, and the other way round.
    expect(subjects('lib/b.test.mjs', mixed)).toEqual(['lib/b.ts']);
    expect(subjects('lib/a.test.ts', mixed)).toEqual(['lib/a.mjs']);
    // Both extensions mid-rename: each is a subject.
    expect(subjects('lib/c.test.ts', mixed)).toEqual(['lib/c.ts', 'lib/c.mjs']);
    expect(subjects('lib/gone.test.mjs', mixed)).toEqual([]);
    // A subject is never itself a test.
    expect(subjects('lib/a.test.test.ts', (f) => f === 'lib/a.test.ts')).toEqual([]);
  });
});

describe('imported', () => {
  const load = (specifier: string, ...files: string[]) =>
    imported('src/__tests__/x.test.ts', `import a from '${specifier}';`, (f) => files.includes(f));

  it('reads a .js or .mjs specifier as the file it names, or its TypeScript source', () => {
    expect(load('../a.js', 'src/a.js', 'src/a.ts')).toEqual(['src/a.js']);
    expect(load('../a.js', 'src/a.ts')).toEqual(['src/a.ts']);
    expect(load('../a.mjs', 'src/a.ts')).toEqual(['src/a.ts']);
    expect(load('../a.js', 'src/a.tsx')).toEqual(['src/a.tsx']);
    expect(load('../a.tsx', 'src/a.tsx')).toEqual(['src/a.tsx']);
    expect(load('../a.jsx', 'src/a.jsx')).toEqual(['src/a.jsx']);
    expect(load('../a.cjs', 'src/a.cjs')).toEqual(['src/a.cjs']);
    // only the ending is swapped, not the same letters earlier in the path
    expect(load('../x.js/a.js', 'src/x.js/a.ts')).toEqual(['src/x.js/a.ts']);
  });

  it('adds an extension or an index to a specifier that has none', () => {
    for (const file of ['src/a.ts', 'src/a.tsx', 'src/a.mjs', 'src/a.js', 'src/a/index.ts', 'src/a/index.tsx']) {
      expect(load('../a', file), file).toEqual([file]);
    }
    // a dot in the name is not an extension
    expect(load('../a.json.data', 'src/a.json.data.ts')).toEqual(['src/a.json.data.ts']);
    expect(load('../a.tsv', 'src/a.tsv.ts')).toEqual(['src/a.tsv.ts']);
  });
});

describe('coveredBy', () => {
  const io = {
    before: () => "import '../b';\nimport '../legacy';",
    exists: (f: string) => ['src/b.ts', 'src/legacy.ts'].includes(f),
  };
  const covered = (removed: string[], test = 'src/__tests__/a.test.ts') => coveredBy(test, mutate, io, removed);

  it('keeps to the globs', () => {
    expect(covered([])).toEqual(['src/b.ts']);
  });

  it('takes the source a test is named for as gone only when a mutable file of that name went', () => {
    expect(covered(['src/a.ts'])).toEqual([]);
    expect(covered(['src/deep/a.tsx'])).toEqual([]);
    expect(covered(['src/a.ts'], 'src/__tests__/a.cache.test.ts')).toEqual([]);
    expect(covered(['src/a.cache.ts'], 'src/__tests__/a.cache.test.ts')).toEqual([]);
    expect(covered(['src/a.ts'], 'src/__tests__/a.cache.integration.test.ts')).toEqual([]);
    for (const other of ['src/c.ts', 'docs/a.md', 'src/__tests__/a.test.ts', 'src/legacy.ts']) {
      expect(covered([other]), other).toEqual(['src/b.ts']);
    }
    // only the last infix and extension come off a name
    expect(covered(['src/a.ts'], 'src/__tests__/a.b.c.test.ts')).toEqual(['src/b.ts']);
    expect(covered(['src/a.tsv.ts'])).toEqual(['src/b.ts']);
    expect(covered(['src/a.c.ts'], 'src/__tests__/a.b.c.test.ts')).toEqual(['src/b.ts']);
  });
});

describe('addedRanges', () => {
  it('reads the new side of each hunk, a missing count meaning one line', () => {
    const diff = [
      'diff --git a/x.ts b/x.ts',
      '--- a/x.ts',
      '+++ b/x.ts',
      '@@ -3 +3 @@ export function x() {',
      '-a',
      '+b',
      '@@ -10,0 +11,4 @@',
      '+c',
      '+d',
      '+e',
      '+f',
      '@@ -20,2 +25,3 @@',
      '-g',
      '-h',
      '+i',
      '+j',
      '+k',
      '@@ -30,2 +40 @@',
      '-l',
      '-m',
      '+n',
    ].join('\n');
    expect(addedRanges(diff)).toEqual([
      [3, 3],
      [11, 14],
      [25, 27],
      [40, 40],
    ]);
  });

  it('adds nothing for a hunk that only deletes, or for no diff', () => {
    expect(addedRanges('@@ -5,2 +4,0 @@\n-a\n-b\n')).toEqual([]);
    expect(addedRanges('')).toEqual([]);
  });

  it('reads only hunk headers, not a changed line that looks like one', () => {
    expect(addedRanges('@@ -1 +1 @@\n-x\n+@@ -1 +9,9 @@\n')).toEqual([[1, 1]]);
  });

  it('gives ordered, positive ranges, never throwing, for any text', async () => {
    const header = fc
      .tuple(fc.nat(500), fc.nat(500), fc.integer({ min: 1, max: 500 }), fc.nat(20))
      .map(([a, b, start, count]) => `@@ -${a},${b} +${start},${count} @@`);
    const text = fc.array(fc.oneof(header, fc.string()), { maxLength: 20 }).map((l) => l.join('\n'));
    await fc.assert(
      fc.property(text, (diff) => {
        for (const [first, last] of addedRanges(diff)) {
          expect(first).toBeGreaterThan(0);
          expect(last).toBeGreaterThanOrEqual(first);
        }
      }),
    );
  });
});

describe('mutateEntries', () => {
  it('names a file whole, each changed block, or nothing', () => {
    expect(mutateEntries('src/a.ts', null)).toEqual(['src/a.ts']);
    expect(
      mutateEntries('src/a.ts', [
        [3, 3],
        [11, 14],
      ]),
    ).toEqual(['src/a.ts:3-3', 'src/a.ts:11-14']);
    expect(mutateEntries('src/a.ts', [])).toEqual([]);
  });
});

describe('formatOnly', () => {
  it('is true when formatting the base gives the head exactly', async () => {
    const r = fakeRepo({ base: { 'src/a.ts': 'let  a = 1;' }, head: { 'src/a.ts': 'let a = 1;' } });
    expect(await formatOnly('src/a.ts', r)).toBe(true);
  });

  it('is false for a real change, a new file, an ignored file or a read that fails', async () => {
    const r = fakeRepo({
      base: { 'src/a.ts': 'let  a = 1;', 'src/gql.ts': 'x  y', 'src/gone.ts': 'z' },
      head: { 'src/a.ts': 'let a = 2;', 'src/new.ts': 'let b;', 'src/gql.ts': 'x y' },
      ignored: ['src/gql.ts'],
    });
    expect(await formatOnly('src/a.ts', r)).toBe(false);
    expect(await formatOnly('src/new.ts', r)).toBe(false);
    expect(await formatOnly('src/gql.ts', r)).toBe(false);
    expect(await formatOnly('src/gone.ts', r)).toBe(false);
  });

  it('counts a formatter that throws as a real change', async () => {
    const r = {
      ...fakeRepo({ base: { 'src/a.ts': 'x' }, head: { 'src/a.ts': 'x' } }),
      format: async () => {
        throw new Error('syntax error');
      },
    };
    expect(await formatOnly('src/a.ts', r)).toBe(false);
  });
});

describe('scopeEntries', () => {
  const r = fakeRepo({
    base: {
      'src/fmt.ts': 'a  b',
      'src/real.ts': 'a',
      'src/covered.ts': 'c',
      'src/covered.test.ts': 'it(  1)',
      'src/tested.ts': 't',
      'src/tested.test.ts': 'it(1)',
      'src/legacy.ts': 'l',
    },
    head: {
      'src/fmt.ts': 'a b',
      'src/real.ts': 'b',
      'src/new.ts': 'n',
      'src/covered.ts': 'c',
      'src/covered.test.ts': 'it( 1)',
      'src/tested.ts': 't',
      'src/tested.test.ts': 'it(2)',
      'src/legacy.ts': 'm',
      'README.md': 'x',
    },
  });

  it('leaves out format-only changes, narrows real ones to their lines and keeps new files whole', async () => {
    expect(await scopeEntries(['src/fmt.ts', 'src/real.ts', 'src/new.ts'], rules, r)).toEqual([
      'src/real.ts:1-1',
      'src/new.ts',
    ]);
  });

  it('keeps a format-only change without formatCheck', async () => {
    expect(await scopeEntries(['src/fmt.ts'], { ...rules, formatCheck: false }, r)).toEqual(['src/fmt.ts:1-1']);
  });

  it('names each changed block of a file, and nothing for one that only lost lines', async () => {
    const lined = fakeRepo({
      base: { 'src/a.ts': 'a', 'src/b.ts': 'b' },
      head: { 'src/a.ts': 'A', 'src/b.ts': '' },
      lines: {
        'src/a.ts': [
          [3, 3],
          [11, 14],
        ],
        'src/b.ts': [],
      },
    });
    expect(await scopeEntries(['src/a.ts', 'src/b.ts'], rules, lined)).toEqual(['src/a.ts:3-3', 'src/a.ts:11-14']);
  });

  it('keeps the source of a changed test whole, whichever is listed first', async () => {
    const both = ['src/tested.ts', 'src/tested.test.ts'];
    expect(await scopeEntries(both, rules, r)).toEqual(['src/tested.ts']);
    expect(await scopeEntries([...both].reverse(), rules, r)).toEqual(['src/tested.ts']);
  });

  it('takes the parts a changed or deleted test’s split subject passes on', async () => {
    const barrel = "export * from './rules-fit.ts';\nexport * from './other.ts';\nimport './rules-gone.ts';";
    const io = fakeRepo({
      base: { 'src/rules.ts': barrel, 'src/rules-fit.ts': 'f', 'src/other.ts': 'o', 'src/rules.test.ts': 'it(1)' },
      head: { 'src/rules.ts': barrel, 'src/rules-fit.ts': 'f', 'src/other.ts': 'o', 'src/rules.test.ts': 'it(2)' },
    });
    expect(await scopeEntries(['src/rules.test.ts'], rules, io)).toEqual(['src/rules.ts', 'src/rules-fit.ts']);
    const gone = fakeRepo({
      base: { 'src/rules.ts': barrel, 'src/rules-fit.ts': 'f', 'src/rules.test.ts': 'it(1)' },
      head: { 'src/rules.ts': barrel, 'src/rules-fit.ts': 'f' },
    });
    expect(await scopeEntries([], rules, gone, ['src/rules.test.ts'])).toEqual(['src/rules.ts', 'src/rules-fit.ts']);
  });

  it('maps a really changed test to its source, and a reformatted one to nothing', async () => {
    expect(await scopeEntries(['src/tested.test.ts', 'src/covered.test.ts'], rules, r)).toEqual(['src/tested.ts']);
  });

  it('maps a .mjs test to its .mjs source only where the mutate globs take it', async () => {
    const io = fakeRepo({
      base: { 'scripts/a.mjs': 'a', 'scripts/a.test.mjs': 'it(1)' },
      head: { 'scripts/a.mjs': 'a', 'scripts/a.test.mjs': 'it(2)' },
    });
    const changed = ['scripts/a.test.mjs'];
    // Globs that take only TypeScript (BoardGames' and sift's today).
    expect(await scopeEntries(changed, rules, io)).toEqual([]);
    // Globs that take .mjs scripts (fog-and-frontier's `scripts/**/*.{ts,mjs}`).
    const withMjs = { ...rules, mutate: ['scripts/**/*.mjs', '!scripts/**/*.test.mjs'] };
    expect(await scopeEntries(changed, withMjs, io)).toEqual(['scripts/a.mjs']);
  });

  it('maps no test to its source without testSubjects', async () => {
    const off = { ...rules, testSubjects: false };
    expect(await scopeEntries(['src/tested.test.ts'], off, r)).toEqual([]);
  });

  it('maps no deleted test to what it covered without testSubjects', async () => {
    const off = { ...rules, testSubjects: false };
    expect(await scopeEntries([], off, r, ['src/tested.test.ts'])).toEqual([]);
    expect(await scopeEntries([], rules, r, ['src/tested.test.ts'])).toEqual(['src/tested.ts']);
  });

  it('keeps to the globs, and lists a file once', async () => {
    expect(await scopeEntries(['src/legacy.ts', 'README.md', 'src/tested.ts', 'src/tested.test.ts'], rules, r)).toEqual(
      ['src/tested.ts'],
    );
  });

  it('reads and formats only the files that would count', async () => {
    const read = [] as string[];
    const io = { ...r, before: (f: string) => (read.push(f), r.before(f)) };
    await scopeEntries(['README.md', 'src/legacy.ts', 'src/fmt.ts', 'src/tested.test.ts'], rules, io);
    expect(read).toEqual(['src/fmt.ts', 'src/tested.test.ts']);
  });

  it('diffs only the files in scope', async () => {
    const asked = [] as string[];
    const io = { ...r, ranges: (f: string) => (asked.push(f), [[1, 1]]) };
    await scopeEntries(['src/real.ts', 'README.md', 'src/legacy.ts'], rules, io as ScopeIo);
    expect(asked).toEqual(['src/real.ts']);
  });
});

describe('prScope', () => {
  const settings = parseSettings({ smoke: ['src/utils/formatTime.ts', 'src/utils/sorting.ts'] });
  const io = fakeRepo({ base: { 'src/a.ts': 'a', 'src/gone.ts': 'g' }, head: { 'src/a.ts': 'b' } });
  const run = (changed: string[], touched: string[] = changed) =>
    prScope({ changed, removed: [], touched, mutate, settings, io });

  it('mutates the changed lines when there are any', async () => {
    expect(await run(['src/a.ts', 'package.json'])).toEqual({
      entries: ['src/a.ts:1-1'],
      reason: 'changed',
    });
  });

  it('runs the smoke scope when only the setup changed, a deletion included', async () => {
    expect(await run(['package.json'])).toEqual({ entries: settings.smoke, reason: 'smoke' });
    expect(await run([], ['patches/old.patch'])).toEqual({
      entries: settings.smoke,
      reason: 'smoke',
    });
  });

  it('runs nothing when neither mutable code nor the setup changed', async () => {
    expect(await run(['src/screens/x.css', 'README.md'])).toEqual({ entries: [], reason: 'none' });
  });

  it('runs nothing for a setup change with no smoke scope', async () => {
    const none = await prScope({
      changed: ['package.json'],
      removed: [],
      touched: ['package.json'],
      mutate,
      settings: parseSettings({}),
      io,
    });
    expect(none).toEqual({ entries: [], reason: 'none' });
  });

  it('hands out a copy of the smoke scope', async () => {
    const { entries } = await run(['package.json']);
    entries.push('x');
    expect(settings.smoke).toHaveLength(2);
  });
});

describe("the app's Prettier", () => {
  it("formats with the app's config, and is null for what it ignores", async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'prettier-app-'));
    writeFileSync(path.join(root, '.prettierrc.json'), '{"singleQuote":true}');
    writeFileSync(path.join(root, '.prettierignore'), 'gen/\n');
    const prettier = await loadPrettier(CI_ROOT);
    expect(prettier).not.toBeNull();
    const format = prettierFormat(prettier, root);
    expect(await format('const a = "x"', 'src/x.ts')).toBe("const a = 'x';\n");
    expect(await format('const a = "x"', 'gen/x.ts')).toBeNull();
    expect(await format('x', 'notes.unknown-ext')).toBeNull();
    await expect(format('const = ;', 'src/x.ts')).rejects.toThrow();
    expect(await prettierFormat(null, root)('x', 'src/x.ts')).toBeNull();
  });

  it('is null when the app has none installed, or one that is not Prettier', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'bare-app-'));
    expect(await loadPrettier(root)).toBeNull();
    writeFiles(root, {
      'package.json': '{}',
      'node_modules/prettier/package.json': '{"name":"prettier","main":"index.js"}',
      'node_modules/prettier/index.js': 'exports.format = 1;',
    });
    expect(await loadPrettier(root)).toBeNull();
    writeFiles(root, {
      'node_modules/prettier/package.json': '{"name":"prettier","main":"gone.js"}',
    });
    expect(await loadPrettier(root)).toBeNull();
  });
});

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

  it('reads the import after an exported type', () => {
    const text = "export type A = number;\nimport { a } from '../a';";
    expect(imported('src/__tests__/x.test.ts', text, (f) => f === 'src/a.ts')).toEqual(['src/a.ts']);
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

  it('needs the base ref', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main([], '/nowhere')).toBe(2);
    expect(error).toHaveBeenCalledWith('Usage: scope.ts <base ref>');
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
