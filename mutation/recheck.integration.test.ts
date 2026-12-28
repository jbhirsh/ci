import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CONFIG_FILE, main, RESULTS_FILE } from './recheck.ts';
import { DRY_RUN_MINUTES } from './sweep.ts';
import { cleanRepos, isolateGit, repo, writeFiles } from './test-repo.ts';

const f = (file: string, survived: number, noCoverage = 0, valid = 5) => ({
  file,
  survived,
  noCoverage,
  valid,
  score: null,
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
