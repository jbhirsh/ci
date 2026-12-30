import * as fc from 'fast-check';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  EXPECTED,
  MOST_CAUGHT,
  caughtBy,
  joined,
  killedByAny,
  lost,
  main,
  movedLine,
  sampled,
  testIds,
} from './caught.ts';
import { main as narrowMain, narrow } from './narrow.ts';
import { MOST_CHARACTERS, budgeted, fitted, prScope } from './scope.ts';
import { cleanRepos, isolateGit, writeFiles } from './test-repo.ts';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import { parseSettings } from './settings.ts';
import type { LineRange, Mutant, Report } from './report.ts';
import { SOURCE, baseline, mutant } from './test-caught.ts';
import type { Json } from '../lib/test-json.ts';

let restore = () => {};
beforeAll(() => void (restore = isolateGit()));
afterAll(() => restore());
afterEach(() => {
  cleanRepos();
  vi.restoreAllMocks();
  delete process.env.GITHUB_OUTPUT;
});

const card = new Set(['src/__tests__/Card.test.tsx']);
const ids = new Set(['1']);

describe('movedLine', () => {
  const diff = '@@ -0,0 +1,2 @@\n+x\n+y\n@@ -3 +5 @@\n-c\n+C\n@@ -5,2 +6,0 @@\n-e\n-f\n@@ -8,0 +8 @@\n+z\n';

  it('moves a line past what was added and removed above it, and drops a changed one', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map((line) => movedLine(diff, line))).toEqual([
      3,
      4,
      null,
      6,
      null,
      null,
      7,
      8,
      10,
    ]);
    expect(movedLine('', 4)).toBe(4);
  });
});

describe('caughtBy', () => {
  it("takes what the changed test files' tests killed, at the PR's lines", () => {
    expect(testIds(baseline, card, '')).toEqual(new Set(['1']));
    const found = caughtBy(baseline, ids, '', () => '@@ -0,0 +1 @@\n+// new\n');
    expect(found.map(({ file, mutant: m, lines }) => [file, m.id, ...lines])).toEqual([
      ['src/App.tsx', 'a', 2, 2],
      ['src/App.tsx', 'c', 4, 4],
    ]);
  });

  it('leaves out a changed line, a file the PR no longer has and one with no source', () => {
    expect(caughtBy(baseline, ids, '', () => '@@ -1 +1 @@\n').map((c) => c.mutant.id)).toEqual(['c']);
    expect(caughtBy(baseline, ids, '', () => null)).toEqual([]);
    const bare: Report = { ...baseline, files: { 'src/App.tsx': { mutants: [mutant('a', 1)] } } };
    expect(caughtBy(bare, ids, '', () => '')).toEqual([]);
  });
});

describe('joined', () => {
  it('covers the same lines with ranges that neither overlap nor touch', async () => {
    const range = fc.tuple(fc.nat(30), fc.nat(5)).map(([from, more]): LineRange => [from, from + more]);
    const covered = (ranges: LineRange[]) =>
      new Set(ranges.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i)));
    await fc.assert(
      fc.property(fc.array(range), (ranges) => {
        const out = joined(ranges.map(([a, b]) => [a, b]));
        expect(covered(out)).toEqual(covered(ranges));
        for (let i = 1; i < out.length; i++) expect(out[i][0]).toBeGreaterThan(out[i - 1][1] + 1);
      }),
    );
  });
});

describe('fitted', () => {
  it('takes each file from first to last line when the list is too long for one argument', () => {
    const ranges = Array.from({ length: 7000 }, (_, i): LineRange => [i * 2 + 1, i * 2 + 1]);
    const lines = new Map<string, LineRange[] | null>([
      ['src/long.ts', ranges],
      ['src/whole.ts', null],
    ]);
    expect(ranges.length * 'src/long.ts:1-1,'.length).toBeGreaterThan(MOST_CHARACTERS);
    expect(fitted(lines)).toEqual(['src/long.ts:1-13999', 'src/whole.ts']);
  });
});

describe('narrow with changed tests', () => {
  it('runs again what a changed test had killed, and keeps the rest', () => {
    const kept = narrow(baseline, ['src/App.tsx'], '/repo', { read: () => SOURCE, ignoresStatic: false, retest: card });
    expect(kept.files?.['src/App.tsx'].mutants?.map((m) => m.id)).toEqual(['b']);
  });
});

describe('what a weakened test stops catching', () => {
  const results = (status: string): Report => ({ files: { 'src/App.tsx': { mutants: [mutant('9', 1, { status })] } } });
  const expected = [{ file: 'src/App.tsx', lines: [1, 1] as LineRange, mutant: mutant('a', 1) }];

  it('is what survives or has no test now', () => {
    expect(lost(expected, results('Survived'), '')).toEqual(expected);
    expect(lost(expected, results('NoCoverage'), '')).toEqual(expected);
    expect(lost(expected, results('Killed'), '')).toEqual([]);
    expect(lost(expected, results('Timeout'), '')).toEqual([]);
    expect(lost(expected, {}, '')).toEqual([]);
  });

  it('is warned of after the run, without failing it', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'caught-'));
    mkdirSync(path.join(root, 'reports'));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(main(root)).toBe(0);
    writeFiles(root, { [EXPECTED]: JSON.stringify(expected) });
    expect(main(root)).toBe(0);
    expect(log).not.toHaveBeenCalled();
    writeFiles(root, { 'reports/stryker-incremental.json': JSON.stringify(results('Survived')) });
    expect(main(root)).toBe(0);
    expect(log).toHaveBeenCalledWith('1 of 1 mutants the changed tests caught on main are caught by no test now.');
    expect(log).toHaveBeenCalledWith(
      '::warning file=src/App.tsx,line=1::A changed test caught this on main, and no test does now (BooleanLiteral).',
    );
  });
});

const span = (from: [number, number], to: [number, number]) => ({
  start: { line: from[0], column: from[1] },
  end: { line: to[0], column: to[1] },
});

describe('at the edges', () => {
  it('counts only a killed mutant, by one of the ids', () => {
    const ids = new Set(['1']);
    expect(killedByAny(mutant('a', 1), ids)).toBe(true);
    expect(killedByAny(mutant('a', 1, { status: 'Survived' }), ids)).toBe(false);
    expect(killedByAny(mutant('a', 1, { killedBy: undefined }), new Set(['Stryker was here']))).toBe(false);
  });

  it('counts a timeout, which names no killer, when every test that covers it is one of the ids', () => {
    const timeout = (...coveredBy: string[]) => mutant('t', 1, { status: 'Timeout', killedBy: undefined, coveredBy });
    expect(killedByAny(timeout('1'), ids)).toBe(true);
    expect(killedByAny(timeout('1', '2'), ids)).toBe(false);
    expect(killedByAny(timeout(), ids)).toBe(false);
    expect(killedByAny(mutant('t', 1, { status: 'Timeout', killedBy: undefined }), ids)).toBe(false);
  });

  it("takes a static mutant only in the tests' own files", () => {
    const report: Report = {
      files: { 'src/App.tsx': { source: SOURCE, mutants: [mutant('s', 1, { static: true })] } },
    };
    expect(caughtBy(report, ids, '', () => '')).toEqual([]);
    expect(caughtBy(report, ids, '', () => '', new Set(['src/App.tsx']))).toHaveLength(1);
  });

  it('reads a long insertion, and only a line that starts a hunk', () => {
    expect(movedLine('@@ -0,0 +1,12 @@\n', 1)).toBe(13);
    expect(movedLine('@@ -5 +5,2 @@\n+// see @@ -1 +1,9 @@\n', 3)).toBe(3);
  });

  it('leaves out a mutant with a line missing or changed at either end', () => {
    const mutants = [
      mutant('none', 1, { location: undefined }),
      mutant('startless', 1, { location: { end: { line: 1, column: 1 } } }),
      mutant('endless', 1, { location: { start: { line: 1, column: 1 } } }),
      mutant('bare', 1, { location: {} }),
      mutant('first', 1, { location: span([2, 1], [3, 1]) }),
      mutant('last', 1, { location: span([1, 1], [2, 1]) }),
      mutant('static', 3, { static: true }),
      mutant('kept', 3, {}),
    ];
    const report: Report = { ...baseline, files: { 'src/App.tsx': { source: SOURCE, mutants } } };
    expect(caughtBy(report, ids, '', () => '@@ -2 +2 @@\n').map((c) => c.mutant.id)).toEqual(['kept']);
  });

  it('compares only the files a changed test caught something in', () => {
    const diff = vi.fn(() => '');
    const other = { source: 'x', mutants: [mutant('z', 1, { killedBy: ['2'] })] };
    caughtBy({ ...baseline, files: { ...baseline.files, 'src/Other.tsx': other } }, ids, '', diff);
    expect(diff.mock.calls).toEqual([['src/App.tsx', SOURCE]]);
  });

  it('tells mutants apart by what they change and where, with or without a place', () => {
    const at = (more: Partial<Mutant>): Report => ({
      files: { 'src/App.tsx': { mutants: [mutant('r', 1, { status: 'Survived', ...more })] } },
    });
    const one = [{ file: 'src/App.tsx', lines: [1, 1] as LineRange, mutant: mutant('a', 1) }];
    for (const other of [
      { mutatorName: 'Other' },
      { replacement: 'other' },
      { location: span([2, 1], [2, 5]) },
      { location: span([1, 2], [1, 5]) },
      { location: span([1, 1], [1, 9]) },
    ]) {
      expect(lost(one, at(other), '')).toEqual([]);
    }
    for (const location of [undefined, {}]) {
      const bare = [{ ...one[0], mutant: mutant('a', 1, { location }) }];
      expect(() => lost(bare, at({ location }), '')).not.toThrow();
      expect(() => lost(one, at({ location }), '')).not.toThrow();
    }
  });

  it('says nothing when the changed tests caught nothing', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'caught-'));
    writeFiles(root, { [EXPECTED]: '[]', 'reports/stryker-incremental.json': '{}' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(main(root)).toBe(0);
    expect(log).not.toHaveBeenCalled();
  });

  it('puts the count in the job summary', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'caught-'));
    const lines = [{ file: 'src/App.tsx', lines: [1, 1], mutant: mutant('a', 1) }];
    writeFiles(root, { [EXPECTED]: JSON.stringify(lines), 'reports/stryker-incremental.json': '{}' });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const file = path.join(root, 'summary.md');
    vi.stubEnv('GITHUB_STEP_SUMMARY', file);
    main(root);
    vi.unstubAllEnvs();
    expect(readFileSync(file, 'utf8')).toContain('0 of 1 mutants');
  });

  it('runs as a script, and not when imported', async () => {
    const script = fileURLToPath(new URL('./caught.ts', import.meta.url));
    const root = mkdtempSync(path.join(tmpdir(), 'caught-'));
    expect(await runAsScript(script, [], { APP_ROOT: root })).toBe(0);
    expect(await importOnly(script)).toBeUndefined();
    writeFiles(root, { [EXPECTED]: '{' });
    await expect(runAsScript(script, [], { APP_ROOT: root })).rejects.toThrow();
    await expect(importOnly(script)).resolves.toBeUndefined();
  });

  it('narrows with no changed test as before, whatever a report calls its test files', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'caught-'));
    const report = {
      files: { 'src/App.tsx': { mutants: [mutant('a', 1)] } },
      testFiles: { '': { tests: [{ id: '1', name: 'unnamed' }] } },
    };
    writeFiles(root, { 'stryker.config.json': '{"mutate":["src/**"]}', 'r.json': JSON.stringify(report) });
    const file = path.join(root, 'r.json');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(narrowMain([file, 'src/App.tsx', ''], root)).toBe(0);
    expect((JSON.parse(readFileSync(file, 'utf8')) as Json).files['src/App.tsx'].mutants).toHaveLength(1);
  });
});

describe('the list given to Stryker', () => {
  const lines = (padding: number) =>
    new Map<string, LineRange[] | null>([
      [
        'a.ts',
        [
          [1, 1],
          [3, 3],
        ],
      ],
      ['b'.repeat(padding), null],
      ['c.ts', []],
    ]);

  it('is kept at the limit, and shortened one past it', () => {
    const rest = 'a.ts:1-1,a.ts:3-3,'.length;
    expect(fitted(lines(MOST_CHARACTERS - rest))[0]).toBe('a.ts:1-1');
    expect(fitted(lines(MOST_CHARACTERS - rest + 1))).toEqual(['a.ts:1-3', 'b'.repeat(MOST_CHARACTERS - rest + 1)]);
  });
});

describe('a report with parts missing or repeated', () => {
  it('reads a test file with no tests and a file with no mutants', () => {
    const report = { testFiles: { 'src/__tests__/Card.test.tsx': {} }, files: { 'src/A.tsx': {} } } as Report;
    expect(testIds(report, card, '')).toEqual(new Set());
    expect(caughtBy(report, ids, '', () => '')).toEqual([]);
    const one = [{ file: 'src/A.tsx', lines: [1, 1] as LineRange, mutant: mutant('a', 1) }];
    expect(lost(one, report, '')).toEqual([]);
  });

  it('counts a mutant any of whose killers changed', () => {
    expect(killedByAny(mutant('a', 1, { killedBy: ['1', '2'] }), new Set(['2']))).toBe(true);
  });

  it('reads hunks with numbers of two digits', () => {
    expect(movedLine('@@ -12,11 +12,0 @@\n', 30)).toBe(19);
    expect(movedLine('@@ -0,0 +1 @@\n+@@ -1 +1,9 @@\n', 7)).toBe(8);
  });

  it('keeps a file mutated whole, and leaves out one the globs do not select', async () => {
    const settings = parseSettings({});
    const report: Report = {
      ...baseline,
      files: { ...baseline.files, 'lib/out.ts': { source: SOURCE, mutants: [mutant('o', 1)] } },
    };
    const found = await prScope({
      changed: ['src/__tests__/Card.test.tsx', 'src/App.tsx'],
      removed: [],
      touched: [],
      mutate: ['src/**/*.tsx'],
      settings: { ...settings, formatCheck: false },
      io: {
        before: () => null,
        now: () => '',
        format: () => Promise.resolve(null),
        exists: () => false,
        ranges: () => null,
        diff: () => '',
      },
      baseline: report,
    });
    expect(found.entries).toEqual(['src/App.tsx']);
    expect(found.recheck?.caught.map((c) => c.file)).toEqual(['src/App.tsx', 'src/App.tsx']);
  });
});

describe('too many caught for one job', () => {
  it('takes them evenly, up to the most', () => {
    expect(sampled([1, 2, 3], 3)).toEqual([1, 2, 3]);
    expect(sampled([1, 2, 3, 4, 5, 6], 3)).toEqual([1, 3, 5]);
    const all = Array.from({ length: MOST_CAUGHT + 1 }, (_, i) => i);
    expect(sampled(all)).toHaveLength(MOST_CAUGHT);
  });

  describe('in the scope', () => {
    const run = (count: number) =>
      prScope({
        changed: ['src/__tests__/Card.test.tsx'],
        removed: [],
        touched: [],
        mutate: ['src/**/*.tsx'],
        settings: { ...parseSettings({}), formatCheck: false },
        io: {
          before: () => null,
          now: () => null,
          format: () => Promise.resolve(null),
          exists: () => false,
          ranges: () => [],
          diff: () => '',
        },
        baseline: {
          ...baseline,
          files: {
            // the most on one line, so a sample is one entry
            'src/App.tsx': {
              source: SOURCE,
              mutants: Array.from({ length: count }, (_, i) => mutant(`${i}`, i < MOST_CAUGHT ? 1 : 2)),
            },
          },
        },
      });
    it('says nothing when all can be checked', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      expect((await run(MOST_CAUGHT)).recheck?.caught).toHaveLength(MOST_CAUGHT);
      expect(log).not.toHaveBeenCalled();
    });
    it('says so, with how many are checked', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      expect((await run(MOST_CAUGHT + 1)).recheck?.caught).toHaveLength(MOST_CAUGHT);
      expect(log).toHaveBeenCalledWith(
        `::warning::The changed tests caught ${MOST_CAUGHT + 1} mutants on main in other files: too many for one job, so ${MOST_CAUGHT} are checked.`,
      );
    });
  });
});

describe('what the entries of a sample hold', () => {
  const at = (first: number, last: number, file = 'src/a.ts') => ({
    file,
    lines: [first, last] as LineRange,
    mutant: mutant('x', first),
  });

  it('counts every caught mutant on a sampled line or inside a sampled block', () => {
    // three to a line: a sample of one line runs all three
    const lines = [1, 3, 5, 7].flatMap((line) => [at(line, line), at(line, line), at(line, line)]);
    expect(budgeted(lines, '', 6)).toHaveLength(6);
    expect(budgeted(lines, '', 12)).toEqual(lines);
    const block = [at(1, 9), at(2, 2), at(3, 3), at(4, 4), at(20, 20), at(30, 30)];
    const taken = budgeted(block, '', 3);
    expect(taken.length).toBeLessThanOrEqual(3);
    expect(taken.map((c) => c.lines[0])).not.toContain(1);
  });

  it('takes as many as fit, and none when one line holds too many', () => {
    const spread = Array.from({ length: 10 }, (_, i) => at(i * 2 + 1, i * 2 + 1));
    expect(budgeted(spread, '', 4)).toHaveLength(4);
    expect(budgeted([at(1, 1), at(1, 1)], '', 1)).toEqual([]);
  });

  it('counts the lines a shortened list widens to', () => {
    const long = `${'a'.repeat(1000)}.ts`;
    // two hundred entries of over a thousand characters: the list is widened, past the cap
    const many = Array.from({ length: 200 }, (_, i) => at(i * 2 + 1, i * 2 + 1, long));
    expect(budgeted(many, '', 150).length).toBeLessThanOrEqual(150);
  });
});
