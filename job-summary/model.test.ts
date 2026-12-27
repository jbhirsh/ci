import { describe, expect, it } from 'vitest';
import { buildModel, noteworthy, parts } from './model.ts';
import type { TestCase } from './junit.ts';
import type { PastRun } from './history.ts';
import type { Input } from './model.ts';
import type { Results } from '../probe/results.ts';

const T0 = Date.parse('2026-10-29T10:00:00Z');
/** @param s seconds after T0 */
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

/**
 * A test case as junit.ts reads it.
 */
const tc = (over: Partial<TestCase>): TestCase => ({
  name: 'T',
  seconds: 1,
  result: 'passed',
  file: 'r.xml',
  message: '',
  detail: '',
  suite: '',
  source: '',
  ...over,
});

describe('parts', () => {
  it("splits a test's name into its folder, file, describe blocks and title", () => {
    expect(
      parts(
        tc({
          name: 'job-summary/render.test.ts › render › links > the report',
          suite: 'job-summary/render.test.ts',
        }),
      ),
    ).toEqual({
      folder: 'job-summary/',
      file: 'render.test.ts',
      block: 'render › links',
      title: 'the report',
    });
    expect(parts(tc({ name: 'home.spec.ts › filters by players', suite: 'home.spec.ts' }))).toEqual({
      folder: '',
      file: 'home.spec.ts',
      block: '',
      title: 'filters by players',
    });
  });

  it("keeps a flow's name whole, and a suite that failed as a whole as its own title", () => {
    expect(parts(tc({ name: 'Swipe to Keep', suite: 'Swipe to Keep' }))).toEqual({
      folder: '',
      file: '',
      block: '',
      title: 'Swipe to Keep',
    });
    expect(parts(tc({ name: 'a/b.test.mjs', suite: 'a/b.test.mjs' }))).toEqual({
      folder: '',
      file: '',
      block: '',
      title: 'a/b.test.mjs',
    });
  });
});

/**
 * An earlier run.
 */
const pastRun = (id: number, conclusion: string, tests: PastRun['tests'], seconds: number | null = null): PastRun => ({
  run: {
    id,
    run_number: id,
    html_url: `https://gh/run/${id}`,
    head_branch: id % 2 ? 'main' : null,
    head_sha: `sha${id}`,
    created_at: at(-id * 100),
  },
  job: {
    name: 'Check',
    conclusion,
    started_at: at(0),
    completed_at: at(60),
    html_url: `https://gh/job/${id}`,
    steps: [{ name: 'Test', conclusion, started_at: at(0), completed_at: at(50) }],
  },
  tests,
  recorded: tests !== null,
  seconds,
});

/**
 * A model's input, with what a test changes.
 */
const input = (over: Partial<Input> = {}): Input => ({
  repo: 'jbhirsh/ci',
  workflow: 'CI',
  job: 'Check',
  noun: 'test',
  now: T0 + 70_000,
  run: {
    id: 9,
    run_number: 9,
    html_url: 'https://gh/run/9',
    head_branch: 'feat',
    head_sha: 'sha9',
    created_at: at(0),
  },
  current: {
    name: 'Check',
    conclusion: null,
    started_at: at(0),
    completed_at: null,
    html_url: 'https://gh/job/9',
  },
  steps: [
    { name: 'Set up', start: T0 + 2000, seconds: 3, conclusion: 'success' },
    { name: 'Test', start: T0 + 5000, seconds: 60, conclusion: 'success' },
  ],
  problem: '',
  tests: [
    tc({
      name: 'a/x.test.mjs › reads it',
      suite: 'a/x.test.mjs',
      seconds: 3,
      result: 'failed',
      detail: 'boom\n ❯ a/x.test.mjs:2:1',
    }),
  ],
  past: [
    pastRun(3, 'success', [{ name: 'a/x.test.mjs › reads it', seconds: 1, result: 'passed' }], 55),
    pastRun(2, 'failure', null),
    pastRun(1, 'success', [{ name: 'a/x.test.mjs › reads it', seconds: 1, result: 'passed' }]),
    pastRun(0, 'success', [{ name: 'a/x.test.mjs › reads it', seconds: 1.1, result: 'passed' }]),
  ],
  located: new Map([
    ['a/x.test.mjs › reads it', { path: 'a/x.test.mjs', line: 2, code: [[2, "it('reads it')", true]] }],
  ]),
  changed: [null, null, null, new Set(['a/x.test.mjs']), null],
  reportOf: (id) => `https://pages/runs/${id}/check/`,
  notes: [['Simulator', 'iPhone 17 Pro']],
  load: [{ t: 0, load: 3, busy: 40 }],
  settle: 80,
  ...over,
});

describe('buildModel', () => {
  // Built inside each test, so each test is the one that runs the code.
  const build = () => buildModel(input());

  it("times the steps from the job's start, beside their earlier runs, oldest first", () => {
    const model = build();
    expect(model.steps).toEqual([
      {
        i: 1,
        name: 'Set up',
        start: 2,
        seconds: 3,
        conclusion: 'success',
        usual: null,
        slower: false,
        past: [null, null, null, null],
      },
      {
        i: 2,
        name: 'Test',
        start: 5,
        seconds: 60,
        conclusion: 'success',
        usual: 50,
        slower: true,
        past: [50, 50, 50, 50],
      },
    ]);
  });

  it('lists the earlier runs oldest first, linking the ones with a record to their report', () => {
    const model = build();
    expect(model.runs.map((r) => [r.number, r.url, r.seconds, r.conclusion, r.branch])).toEqual([
      [0, 'https://pages/runs/0/check/', 60, 'success', ''],
      [1, 'https://pages/runs/1/check/', 60, 'success', 'main'],
      [2, 'https://gh/job/2', 60, 'failure', ''],
      [3, 'https://pages/runs/3/check/', 55, 'success', 'main'],
    ]);
    expect(model.usual).toBe(60);
    expect(model.seconds).toBe(70);
    expect(model.run).toEqual({
      number: 9,
      url: 'https://gh/job/9',
      sha: 'sha9',
      branch: 'feat',
      when: at(0),
    });
  });

  it('gives each test its place, history, the runs that edited it and its snippet', () => {
    const model = build();
    expect(model.tests).toEqual([
      {
        name: 'a/x.test.mjs › reads it',
        folder: 'a/',
        file: 'x.test.mjs',
        block: '',
        title: 'reads it',
        path: 'a/x.test.mjs',
        line: 2,
        seconds: 3,
        usual: 1,
        result: 'failed',
        slower: false,
        flaky: false,
        message: 'boom\n ❯ a/x.test.mjs:2:1',
        hist: ['passed', 'passed', '', 'passed'],
        times: [1.1, 1, null, 1],
        edited: [3],
        code: [[2, "it('reads it')", true]],
      },
    ]);
    expect(model.notes).toEqual([['Simulator', 'iPhone 17 Pro']]);
    expect(model.settle).toBe(80);
  });

  it('leaves out the last step while it runs (the summary itself), not an earlier one', () => {
    const steps = [
      { name: 'Test', start: T0, seconds: 60, conclusion: 'running' },
      { name: 'Summary', start: T0 + 60_000, seconds: 2, conclusion: 'running' },
    ];
    expect(buildModel(input({ steps })).steps.map((s) => s.name)).toEqual(['Test']);
    const three = [
      { name: 'Build', start: T0, seconds: 5, conclusion: 'success' },
      { name: 'Test', start: T0 + 5000, seconds: 60, conclusion: 'success' },
      { name: 'Summary', start: T0 + 65_000, seconds: 2, conclusion: 'running' },
    ];
    expect(buildModel(input({ steps: three })).steps.map((s) => [s.i, s.name])).toEqual([
      [1, 'Build'],
      [2, 'Test'],
    ]);
  });

  it("links a run's report only while the Pages site keeps it, whether or not it had tests", () => {
    const old = {
      ...pastRun(5, 'success', []),
      run: { ...pastRun(5, 'success', []).run, created_at: at(-40 * 86_400) },
    };
    const noTests = { ...pastRun(6, 'success', null), recorded: true };
    const m = buildModel(input({ past: [noTests, old] }));
    expect(m.runs.map((r) => r.url)).toEqual(['https://gh/job/5', 'https://pages/runs/6/check/']);
  });

  it('holds no tests without reports, and no run when the job could not be read', () => {
    const bare = buildModel(
      input({
        tests: null,
        run: null,
        current: null,
        steps: [],
        past: [],
        problem: 'no job named "X"',
      }),
    );
    expect(bare).toMatchObject({
      tests: null,
      run: null,
      seconds: 0,
      usual: null,
      steps: [],
      runs: [],
      problem: 'no job named "X"',
    });
  });

  it("falls back to a test's first message line, and a step's start when the job's isn't known", () => {
    const m = buildModel(
      input({
        current: { name: 'Check', conclusion: null, started_at: null, completed_at: null },
        tests: [tc({ name: 'Flow', suite: 'Flow', result: 'failed', message: 'first line' })],
        located: new Map(),
      }),
    );
    // Timed from the first step's start: Set up at 0, Test 3 s after it.
    expect(m.steps.map((s) => s.start)).toEqual([0, 3]);
    expect(m.tests?.[0]).toMatchObject({ message: 'first line', path: '', line: 1, code: null });
    expect(m.run?.url).toBe('https://gh/run/9');
  });
});

describe('noteworthy', () => {
  it('names the tests that failed, passed on a re-run, got slower or are flaky', () => {
    const base = buildModel(input());
    const one = base.tests?.[0];
    if (!one) throw new Error('no test');
    const cases: [string, TestCase['result'], boolean, boolean][] = [
      ['a', 'failed', false, false],
      ['b', 'passed on re-run', false, false],
      ['c', 'passed', true, false],
      ['d', 'passed', false, true],
      ['e', 'passed', false, false],
    ];
    const tests = cases.map(([name, result, slower, flaky]) => ({
      ...one,
      name,
      result,
      slower,
      flaky,
    }));
    expect(noteworthy({ ...base, tests })).toEqual(new Set(['a', 'b', 'c', 'd']));
    expect(noteworthy({ ...base, tests: null })).toEqual(new Set());
  });
});

describe('buildModel, on one commit', () => {
  it('calls a test flaky that passed and failed on the same commit', () => {
    const earlier = pastRun(4, 'failure', [{ name: 'a/x.test.mjs › reads it', seconds: 1, result: 'passed' }]);
    const m = buildModel(
      input({
        past: [{ ...earlier, run: { ...earlier.run, head_sha: 'sha9' } }],
        changed: [null, null],
        tests: [tc({ name: 'a/x.test.mjs › reads it', suite: 'a/x.test.mjs', result: 'failed' })],
      }),
    );
    expect(m.tests?.[0].flaky).toBe(true);
  });
});

describe('buildModel, at its edges', () => {
  const results: Results = {
    version: 1,
    driver: 'web',
    target: '',
    environment: 'preview',
    measurements: [{ name: 'games', phase: 'browser', start: 'warm', ms: 400 }],
    notes: [],
  };
  const withMeasured = (n: number, environment: string, ms: number): PastRun => ({
    ...pastRun(n, 'success', null),
    measurements: {
      environment,
      values: [{ name: 'games', phase: 'browser', start: 'warm' as const, ms }],
    },
  });

  it('lists only the earlier runs that kept measurements, and the environments they name', () => {
    const past = [
      withMeasured(5, 'production', 100),
      pastRun(4, 'success', null),
      withMeasured(3, '', 200),
      withMeasured(2, 'production', 300),
    ];
    const m = buildModel(input({ past, measurements: { results, past } })).measurements;
    expect(m?.runs.map((r) => r.number)).toEqual([2, 3, 5]);
    expect(m?.usualEnvironment).toBe('production');
    const node = m?.ops[0].nodes.find((n) => n.key === 'browser');
    expect(node?.warm?.past).toEqual([300, 200, 100]);
  });

  it('counts no first paint as a carried cold start', () => {
    const measured: Results = {
      ...results,
      measurements: [
        { name: '/', phase: 'first-contentful-paint', start: 'cold', ms: 812 },
        { name: 'games', phase: 'total', start: 'warm', ms: 40 },
      ],
    };
    const m = buildModel(input({ past: [], measurements: { results: measured, past: [] } })).measurements;
    expect(m?.ops.map((op) => op.noCold)).toEqual(['No cold start this run', 'No cold start this run']);
  });

  it('links the report of a run exactly the days kept old, and the job page of an older one', () => {
    const day = 86_400_000;
    const at = (age: number): PastRun => {
      const run = pastRun(7, 'success', []);
      return { ...run, run: { ...run.run, created_at: new Date(T0 - age).toISOString() } };
    };
    const kept = (age: number) =>
      buildModel(input({ now: T0, past: [at(age)] })).runs[0].url.startsWith('https://pages/');
    const days = 30;
    expect(kept(days * day)).toBe(true);
    expect(kept(days * day + 1)).toBe(false);
  });

  it("takes a failed run's time out of the usual, and reads the run's page when no job is known", () => {
    const slow = (id: number) => ({ ...pastRun(id, 'failure', null), seconds: 6000 });
    const failures = [8, 9, 10, 11, 12, 13].map(slow);
    const m = buildModel(input({ past: [...failures, ...input().past], current: null }));
    expect(m.usual).toBe(60);
    expect(m.run?.url).toBe('https://gh/run/9');
  });
});
