import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { compare, CONFIG_FILE, main, MAX_FILES, parseData, lostChecks, pickFiles, RESULTS_FILE } from './recheck.ts';
import { DRY_RUN_MINUTES } from './sweep.ts';
import { cleanRepos, isolateGit, repo, writeFiles } from './test-repo.ts';

const f = (file: string, survived: number, noCoverage = 0, valid = 5) => ({
  file,
  survived,
  noCoverage,
  valid,
  score: null,
});

describe('parseData', () => {
  it('reads each kind', () => {
    expect(parseData('{"kind":"other"}')).toEqual({ kind: 'other' });
    expect(parseData('{"kind":"first-run","files":["a.ts"]}')).toEqual({
      kind: 'first-run',
      files: ['a.ts'],
    });
    const score = { kind: 'score', files: [f('a.ts', 2, 1)] };
    expect(parseData(JSON.stringify(score))).toEqual(score);
  });

  it.each([
    [undefined, 'not JSON'],
    ['nope', 'not JSON'],
    ['[]', 'must hold an object'],
    ['null', 'must hold an object'],
    ['{"kind":"else"}', 'no kind'],
    ['{"kind":"first-run","files":[]}', 'no kind'],
    ['{"kind":"first-run","files":[""]}', 'no kind'],
    ['{"kind":"first-run","files":[1]}', 'no kind'],
    ['{"kind":"first-run"}', 'no kind'],
    ['{"kind":"score","files":[]}', 'no kind'],
    ['{"kind":"score","files":"a"}', 'no kind'],
    ['{"kind":"score","files":[1]}', 'no kind'],
    ['{"kind":"score","files":[{"file":"","survived":1,"noCoverage":0}]}', 'no kind'],
    ['{"kind":"score","files":[{"file":1,"survived":1,"noCoverage":0}]}', 'no kind'],
    ['{"kind":"score","files":[{"file":"a","survived":-1,"noCoverage":0}]}', 'no kind'],
    ['{"kind":"score","files":[{"file":"a","survived":1.5,"noCoverage":0}]}', 'no kind'],
    ['{"kind":"score","files":[{"file":"a","survived":1,"noCoverage":"0","valid":1}]}', 'no kind'],
    ['{"kind":"score","files":[{"file":"a","survived":1,"noCoverage":0}]}', 'no kind'],
    ['{"kind":"first-run","files":["a",""]}', 'no kind'],
    ['{"kind":"else","files":["a"]}', 'no kind'],
    ['{"kind":"else","files":[{"file":"a","survived":1,"noCoverage":0,"valid":1}]}', 'no kind'],
    ['{"kind":"score","files":[{"file":"a","survived":1,"noCoverage":0,"valid":1},1]}', 'no kind'],
    ['{"kind":"score","files":[{"file":"","survived":1,"noCoverage":0,"valid":1}]}', 'no kind'],
    ['{"kind":"score","files":[{"file":1,"survived":1,"noCoverage":0,"valid":1}]}', 'no kind'],
    ['{"kind":"score","files":[{"file":"a","survived":-1,"noCoverage":0,"valid":1}]}', 'no kind'],
  ])('refuses %s', (text, message) => {
    expect(() => parseData(text)).toThrow(message);
  });
});

describe('pickFiles', () => {
  const report = [f('src/a.ts', 1), f('src/b.ts', 5), f('src/c.ts', 3), f('src/d.ts', 3)];
  const exists = (file: string) => ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'].includes(file);

  it("takes the report's files the fix touched, a test for its subject, most left first", () => {
    expect(pickFiles(report, ['src/a.test.ts', 'src/d.ts', 'README.md'], exists, () => null)).toEqual([
      f('src/d.ts', 3),
      f('src/a.ts', 1),
    ]);
  });

  it("takes the report's top ones when the fix touched none, ties by name", () => {
    expect(pickFiles(report, ['src/x.test.ts'], exists, () => null).map((x) => x.file)).toEqual([
      'src/b.ts',
      'src/c.ts',
      'src/d.ts',
      'src/a.ts',
    ]);
  });

  it("takes the parts a changed test's split subject passes on", () => {
    const split = [f('src/a.ts', 1), f('src/a-part.ts', 2), f('src/b.ts', 5)];
    const read = (file: string) => (file === 'src/a.ts' ? "export * from './a-part.ts';" : null);
    expect(pickFiles(split, ['src/a.test.ts'], exists, read)).toEqual([f('src/a-part.ts', 2), f('src/a.ts', 1)]);
  });

  it('orders files with as many left by name, however the report lists them', () => {
    const report = [f('b.ts', 1, 1), f('c.ts', 3), f('a.ts', 2)];
    const picked = pickFiles(
      report,
      [],
      () => false,
      () => null,
    );
    expect(picked.map((x) => x.file)).toEqual(['c.ts', 'a.ts', 'b.ts']);
  });

  it('keeps at most MAX_FILES', () => {
    const many = Array.from({ length: MAX_FILES + 2 }, (_, i) => f(`s${i}.ts`, i));
    const picked = pickFiles(
      many,
      [],
      () => false,
      () => null,
    );
    expect(picked).toHaveLength(MAX_FILES);
    expect(picked[0].file).toBe(`s${MAX_FILES + 1}.ts`);
  });
});

describe('compare', () => {
  it('passes with fewer left in all and no more in any file', () => {
    const result = compare([f('a', 3, 1), f('b', 2)], [f('a', 1, 1), f('b', 2)]);
    expect(result.pass).toBe(true);
    expect(result.text).toContain('| a | 4 | 2 |');
    expect(result.text).toContain('| All | 6 | 4 |');
    expect(result.text).toContain('Proved');
  });

  it('counts a file the run found none left in as none', () => {
    expect(compare([f('a', 3)], [f('a', 0)]).pass).toBe(true);
  });

  it('fails a file with fewer valid mutants than the sweep, or none run', () => {
    const fewer = compare([f('a', 3), f('b', 1)], [f('a', 0, 0, 2), f('b', 0)]);
    expect(fewer.pass).toBe(false);
    expect(fewer.text).toContain('| a | 3 | 0 | 5 → 2 |');
    expect(fewer.text).toContain('Not proved: fewer valid mutants than the sweep had in a');
    const missing = compare([f('a', 3), f('b', 1)], [f('b', 0)]);
    expect(missing.pass).toBe(false);
    expect(missing.text).toContain('| a | 3 | not run | 5 → 0 |');
    expect(missing.text).toContain('in a (code taken out, or not mutated).');
  });

  it('fails a file with more left, whatever the total', () => {
    const result = compare([f('a', 3), f('b', 1)], [f('a', 0), f('b', 2)]);
    expect(result.pass).toBe(false);
    expect(result.text).toContain('Not proved: more left alive in b.');
  });

  it('fails no fewer left', () => {
    const result = compare([f('a', 3)], [f('a', 2, 1)]);
    expect(result.pass).toBe(false);
    expect(result.text).toContain('Not proved: no fewer mutants left alive.');
  });
});

describe('lostChecks', () => {
  const diff = (file: string, ...lines: string[]) =>
    [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, '@@ -1 +1 @@', ...lines].join('\n');

  it('counts assertions and tests taken out of test files, net', () => {
    expect(
      lostChecks(diff('src/a.test.ts', "-  it('x', () => {", '-    expect(a).toBe(1);', '-    expect(b);')),
    ).toEqual(['`expect(` 2 fewer', '`it(` 1 fewer']);
    expect(lostChecks(diff('src/a.spec.tsx', "-test('y', () => {}"))).toEqual(['`test(` 1 fewer']);
  });

  it('keeps a line rewritten in place, and words that only end in a check', () => {
    expect(lostChecks(diff('src/a.test.ts', '-    expect(a).toBe(1);', '+    expect(a).toBe(2);'))).toEqual([]);
    expect(lostChecks(diff('src/a.test.ts', '-  process.exit(1); re.test(s); x.it(1)'))).toEqual([]);
  });

  it('reads only the changed lines of a test file, never its headers or context', () => {
    // before any file header, a line belongs to no test
    expect(lostChecks('-  expect(a);')).toEqual([]);
    // a header names the file, and a context line is neither taken out nor put in
    expect(lostChecks(diff('src/a.test.ts', '--- expect(a);', ' expect(a);'))).toEqual([]);
    expect(lostChecks(diff('src/a.test.ts', '+++ expect(a);', '-expect(a) +++ '))).toEqual(['`expect(` 1 fewer']);
    expect(lostChecks(diff('src/a.test.ts', '-expect(a); --- '))).toEqual(['`expect(` 1 fewer']);
  });

  it('ignores files that are not tests', () => {
    expect(lostChecks(diff('src/a.ts', '-  expect(a);'))).toEqual([]);
    expect(lostChecks('')).toEqual([]);
  });
});

describe('main', () => {
  let restore: () => void;
  beforeAll(() => {
    restore = isolateGit();
  });
  afterAll(() => restore());
  afterEach(() => cleanRepos());

  const stryker = { mutate: ['src/**/*.ts'], thresholds: { break: 80 }, ignoreStatic: true };

  function app(mutation: Record<string, unknown> = {}) {
    const made = repo({
      '.github/ci.json': JSON.stringify({ mutation }),
      'stryker.config.json': JSON.stringify(stryker),
      'src/a.ts': 'a',
      'src/b.ts': 'b',
    });
    const lines: string[] = [];
    return { ...made, lines, log: (line: string) => lines.push(line) };
  }

  const config = (root: string) =>
    JSON.parse(readFileSync(path.join(root, CONFIG_FILE), 'utf8')) as Record<string, unknown>;

  it('refuses bad data, and fails a kind it cannot prove', () => {
    const { root, log, lines } = app();
    const run = () => 0;
    expect(main({ RECHECK_DATA: 'x' }, root, run, log)).toBe(2);
    expect(lines).toEqual(['RECHECK_DATA is not JSON']);
    expect(main({ RECHECK_DATA: '{"kind":"other"}' }, root, run, log)).toBe(1);
  });

  it("runs Stryker's initial test run on the failed shards' files", () => {
    const { root, log, lines } = app({ sweep: { ignoreStatic: false } });
    const calls: string[][] = [];
    const data = JSON.stringify({ kind: 'first-run', files: ['src/a.ts', 'src/b.ts'] });
    expect(main({ RECHECK_DATA: data }, root, (args) => (calls.push(args), 0), log)).toBe(0);
    expect(calls).toEqual([['stryker', 'run', CONFIG_FILE, '--dryRunOnly', '--mutate', 'src/a.ts,src/b.ts']]);
    // The shard's own config: no break, the sweep's ignoreStatic, time for the run.
    expect(config(root)).toMatchObject({
      thresholds: { break: null },
      ignoreStatic: false,
      dryRunTimeoutMinutes: DRY_RUN_MINUTES,
    });
    expect(lines.at(-1)).toBe('Proved: no test fails there.');
    expect(main({ RECHECK_DATA: data }, root, () => 1, log)).toBe(1);
    expect(lines.at(-1)).toBe('Not proved: the initial test run failed.');
  });

  function scoreRun(root: string, survivors: Record<string, number>, status = 0) {
    const calls: string[][] = [];
    const run = (args: string[]) => {
      calls.push(args);
      const files = Object.fromEntries(
        Object.entries(survivors).map(([file, n]) => [
          path.join(root, file),
          {
            // Five mutants that aren't static, as scoreData's files have.
            mutants: [
              ...Array.from({ length: n }, () => ({ status: 'Survived' })),
              ...Array.from({ length: 5 - n }, () => ({ status: 'Killed' })),
              { status: 'Survived', static: true },
            ],
          },
        ]),
      );
      writeFileSync(path.join(root, RESULTS_FILE), JSON.stringify({ files }));
      return status;
    };
    return { calls, run };
  }

  const scoreData = JSON.stringify({
    kind: 'score',
    files: [f('src/a.ts', 3), f('src/b.ts', 2)],
  });

  it('runs Stryker on the files the fix touched and proves fewer left', () => {
    const { root, log, lines, git } = app({ sweep: { ignoreStatic: false } });
    writeFiles(root, { 'src/b.test.ts': 'test' });
    git('add', 'src/b.test.ts');
    const { calls, run } = scoreRun(root, { 'src/b.ts': 1 });
    expect(main({ RECHECK_DATA: scoreData }, root, run, log)).toBe(0);
    expect(calls).toEqual([['stryker', 'run', CONFIG_FILE, '--mutate', 'src/b.ts']]);
    // PR-style: static mutants skipped and left out, as the sweep's score leaves them.
    expect(config(root)).toMatchObject({
      thresholds: { break: null },
      ignoreStatic: true,
      incremental: true,
      incrementalFile: RESULTS_FILE,
    });
    expect(lines).toContain('Stryker on src/b.ts.');
    expect(lines.at(-1)).toContain('| All | 2 | 1 |');
  });

  it("rechecks a part the changed test's split subject passes on", () => {
    const { root, log, git } = app();
    writeFiles(root, { 'src/a.ts': "export * from './a-part.ts';\n", 'src/a.test.ts': 'test' });
    git('add', 'src/a.test.ts');
    const data = JSON.stringify({ kind: 'score', files: [f('src/a-part.ts', 2), f('src/b.ts', 3)] });
    const { calls, run } = scoreRun(root, { 'src/a-part.ts': 0 });
    main({ RECHECK_DATA: data }, root, run, log);
    expect(calls[0].at(-1)).toBe('src/a-part.ts');
  });

  it("falls back to the report's top files, counting static ones when the sweep does", () => {
    const { root, log, lines } = app();
    const { calls, run } = scoreRun(root, { 'src/a.ts': 1, 'src/b.ts': 0 });
    // Each file gains its static survivor: a.ts 2 of 3, b.ts 1 of 2.
    expect(main({ RECHECK_DATA: scoreData }, root, run, log)).toBe(0);
    expect(calls[0].at(-1)).toBe('src/a.ts,src/b.ts');
    expect(config(root)).toMatchObject({ ignoreStatic: true });
    expect(lines.at(-1)).toContain('| All | 5 | 3 |');
  });

  it('fails when Stryker failed or left no results', () => {
    const { root, log, lines } = app();
    const { run } = scoreRun(root, { 'src/a.ts': 0 }, 1);
    expect(main({ RECHECK_DATA: scoreData }, root, run, log)).toBe(1);
    expect(lines.at(-1)).toBe('Not proved: Stryker did not finish.');
    const { root: other, log: log2 } = app();
    expect(main({ RECHECK_DATA: scoreData }, other, () => 0, log2)).toBe(1);
  });

  it('fails when the fix left more alive', () => {
    const { root, log } = app({ sweep: { ignoreStatic: false } });
    const { run } = scoreRun(root, { 'src/a.ts': 4, 'src/b.ts': 0 });
    expect(main({ RECHECK_DATA: scoreData }, root, run, log)).toBe(1);
  });

  it('fails a fix that takes checks out of the tests, before running Stryker', () => {
    const { root, log, lines, git } = app();
    writeFiles(root, { 'src/b.test.ts': "it('b', () => expect(b));\n" });
    git('add', 'src/b.test.ts');
    git('commit', '-qm', 'test');
    writeFiles(root, { 'src/b.test.ts': "it('b', () => {});\n" });
    git('add', 'src/b.test.ts');
    const calls: string[][] = [];
    expect(main({ RECHECK_DATA: scoreData }, root, (a) => (calls.push(a), 0), log)).toBe(1);
    expect(calls).toEqual([]);
    expect(lines.at(-1)).toBe('Not proved: the fix leaves the tests fewer checks (`expect(` 1 fewer).');
  });

  it('fails when a file was not mutated', () => {
    const { root, log, lines } = app({ sweep: { ignoreStatic: false } });
    const { run } = scoreRun(root, { 'src/b.ts': 0 });
    expect(main({ RECHECK_DATA: scoreData }, root, run, log)).toBe(1);
    expect(lines.at(-1)).toContain('| src/a.ts | 3 | not run | 5 → 0 |');
  });
});
