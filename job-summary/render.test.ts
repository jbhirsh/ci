import { describe, expect, it } from 'vitest';
import {
  ATTENTION,
  MAX_BYTES,
  attention,
  cell,
  duration,
  fit,
  milliseconds,
  over,
  render,
  section,
  verdict,
} from './render.ts';
import type { Model, ModelTest } from './model.ts';

/**
 * A test in a model.
 */
const mt = (over: Partial<ModelTest>): ModelTest => ({
  name: 'T',
  folder: '',
  file: '',
  block: '',
  title: 'T',
  path: '',
  line: 1,
  seconds: 1,
  usual: null,
  result: 'passed',
  slower: false,
  flaky: false,
  message: '',
  hist: [],
  times: [],
  edited: [],
  code: null,
  ...over,
});

/**
 * A model, with what a test changes.
 */
const model = (over: Partial<Model> = {}): Model => ({
  repo: 'jbhirsh/sift',
  workflow: 'CI',
  job: 'E2E Tests (Maestro)',
  noun: 'flow',
  problem: '',
  run: {
    number: 20,
    url: 'https://gh/job/20',
    sha: 'fda062e',
    branch: 'feat',
    when: '2026-10-29T10:00:00Z',
  },
  seconds: 1500,
  usual: 1100,
  steps: [
    {
      i: 1,
      name: 'Simulator setup',
      start: 0,
      seconds: 174,
      conclusion: 'success',
      usual: 170,
      slower: false,
      past: [],
    },
    {
      i: 2,
      name: 'Run Maestro tests',
      start: 174,
      seconds: 1300,
      conclusion: 'failure',
      usual: 900,
      slower: true,
      past: [],
    },
  ],
  runs: [],
  tests: [
    mt({
      name: 'Swipe',
      title: 'Swipe',
      seconds: 31,
      result: 'failed',
      message: '\nAssertion is false: "1 kept"\n at step 12',
    }),
    mt({
      name: 'Retry',
      title: 'Retry',
      result: 'passed on re-run',
      flaky: true,
      hist: ['passed', 'failed', 'passed'],
    }),
    mt({
      name: 'a/b.test.mjs › block › Restore',
      folder: 'a/',
      file: 'b.test.mjs',
      block: 'block',
      title: 'Restore',
      seconds: 115,
      usual: 100,
      slower: true,
    }),
    mt({ name: 'Skip', title: 'Skip', result: 'skipped' }),
  ],
  notes: [],
  load: [],
  settle: null,
  ...over,
});

describe('cell', () => {
  it('keeps text to one line and shows it as written', () => {
    expect(cell('  a |\nb\t c  ')).toBe('a \\| b c');
    expect(cell('renders <GameCard /> & `code` *bold* [link]_x_')).toBe(
      'renders &lt;GameCard /&gt; &amp; \\`code\\` \\*bold\\* \\[link\\]\\_x\\_',
    );
  });
});

describe('duration and over', () => {
  it('reads as people say it', () => {
    expect([0, 0.0004, 0.04, 3, 9.96, 12.4, 65, 3599, 3720].map(duration)).toEqual([
      '0s',
      '1ms',
      '40ms',
      '3s',
      '10s',
      '12s',
      '1m 05s',
      '59m 59s',
      '1h 02m',
    ]);
  });

  it('is a percentage over a usual time, and seconds over a usual time of nothing', () => {
    expect(over(115, 100)).toBe('+15%');
    expect(over(40, 0)).toBe('+40s');
  });
});

describe('milliseconds', () => {
  it("writes a measurement's ms as the report's card does", () => {
    expect([0, 0.2, 8.94, 34.1, 3400].map(milliseconds)).toEqual([
      '0ms',
      '0.2ms',
      '8.9ms',
      '34ms',
      '3.4s',
    ]);
  });
});

describe('a slower measurement', () => {
  const row = (ms: number, usual: number) => ({
    op: 'games',
    key: 'field.games.bgg',
    label: 'Games.bgg',
    depth: 3,
    start: 'warm' as const,
    ms,
    usual,
    slower: true,
  });
  const measured = (ms: number, usual: number): Model['measurements'] => ({
    environment: 'preview',
    usualEnvironment: 'production',
    runs: [],
    ops: [],
    rows: [row(ms, usual), { ...row(1, 1), slower: false }],
    notes: [],
  });

  it('joins the Slower than usual line, in ms to a tenth', () => {
    const steps = model().steps.map((s) => ({ ...s, slower: false }));
    expect(attention(model({ steps, tests: null, measurements: measured(6, 0.2) }))).toContain(
      '- **Slower than usual:** games › Games.bgg, warm: 6ms, usually 0.2ms (+2900%)',
    );
    expect(attention(model({ steps, tests: null, measurements: measured(6, 0) })).at(-1)).toBe(
      '- **Slower than usual:** games › Games.bgg, warm: 6ms, usually 0ms (+6ms)',
    );
  });
});

describe('verdict', () => {
  it('says what failed, the time and how it compares', () => {
    expect(verdict(model())).toBe('❌ 1 of 3 flows failed · 25m 00s · 36% slower than usual');
  });

  it('names a failed step when every test passed, still counting them', () => {
    const tests = [mt({ result: 'passed' }), mt({ result: 'passed on re-run' })];
    expect(verdict(model({ tests, usual: 1480 }))).toBe(
      '❌ Run Maestro tests failed · 2 flows passed, 1 on re-run · 25m 00s · about as long as usual',
    );
    expect(verdict(model({ tests: null, usual: 2000 }))).toBe(
      '❌ Run Maestro tests failed · 25m 00s · 25% faster than usual',
    );
  });

  it('says when everything passed, or no step failed, and leaves out what it can’t know', () => {
    const ok = model().steps.map((s) => ({ ...s, conclusion: 'success' }));
    expect(verdict(model({ steps: ok, tests: [mt({})], usual: null }))).toBe(
      '✅ 1 flow passed · 25m 00s',
    );
    expect(verdict(model({ steps: ok, tests: null, run: null }))).toBe('✅ no step failed');
    expect(verdict(model({ steps: ok, tests: [mt({ result: 'skipped' })], run: null }))).toBe(
      '⚪ all 1 flow skipped',
    );
    const open = [{ ...ok[0], conclusion: 'running' }, ok[1]];
    expect(verdict(model({ steps: open, tests: null, run: null }))).toBe(
      '✅ no step failed so far',
    );
  });
});

describe('render', () => {
  it('leads with the verdict and the report, then what needs attention', () => {
    expect(render(model(), 'https://jbhirsh.github.io/sift/runs/20/e2e/')).toBe(
      [
        '### E2E Tests (Maestro): ❌ 1 of 3 flows failed · 25m 00s · 36% slower than usual',
        '',
        "**[Full report](https://jbhirsh.github.io/sift/runs/20/e2e/)**: every step and flow beside its recent runs. It's published once the workflow finishes.",
        '',
        '**Needs attention**',
        '',
        '- **Failed:** Swipe after 31s: Assertion is false: "1 kept"',
        '- **Passed on re-run:** Retry',
        '- **Flaky:** Retry, failed 2 of its last 4 runs',
        '- **Slower than usual:** Run Maestro tests: 21m 40s, usually 15m 00s (+44%) · Restore (a/b.test.mjs › block): 1m 55s, usually 1m 40s (+15%)',
      ].join('\n'),
    );
  });

  it('names a failed step when no test failed, and says why there is no history', () => {
    const text = render(model({ tests: null, problem: 'no job named "E2E"' }), '');
    expect(text).toContain('No step times or history: no job named "E2E"');
    expect(text).toContain('- **Failed step:** Run Maestro tests');
    expect(text).not.toContain('Full report');
  });

  it('caps each list, pointing at the report for the rest', () => {
    const many = Array.from({ length: ATTENTION + 2 }, (_, i) =>
      mt({ name: `f${i}`, title: `f${i}`, result: 'failed' }),
    );
    const reruns = Array.from({ length: ATTENTION + 1 }, (_, i) =>
      mt({ name: `r${i}`, title: `r${i}`, result: 'passed on re-run' }),
    );
    const text = render(model({ tests: [...many, ...reruns] }), '');
    expect(text.match(/\*\*Failed:\*\*/g)).toHaveLength(ATTENTION);
    expect(text).toContain('- …and 2 more failed flows, in the report');
    expect(text).toContain('r4 · …and 1 more in the report');
  });

  it('writes nothing to attend to when nothing needs it', () => {
    const ok = model().steps.map((s) => ({ ...s, conclusion: 'success', slower: false }));
    expect(render(model({ steps: ok, tests: [mt({})] }), '')).toBe(
      '### E2E Tests (Maestro): ✅ 1 flow passed · 25m 00s · 36% slower than usual',
    );
  });
});

describe('section', () => {
  it('puts the verdict and the report on one line, then what needs attention, as the summary does', () => {
    const m = model();
    expect(section(m, 'https://jbhirsh.github.io/sift/runs/20/e2e/')).toBe(
      [
        '**E2E Tests (Maestro):** ❌ 1 of 3 flows failed · 25m 00s · 36% slower than usual · [Full report](https://jbhirsh.github.io/sift/runs/20/e2e/)',
        ...attention(m),
      ].join('\n'),
    );
    expect(render(m, '')).toContain(attention(m).join('\n'));
  });

  it('leaves out a report it has no link for, and says why there is no history', () => {
    const ok = model().steps.map((s) => ({ ...s, conclusion: 'success', slower: false }));
    expect(section(model({ steps: ok, tests: null, run: null, job: 'A|B' }), '')).toBe(
      '**A\\|B:** ✅ no step failed',
    );
    expect(section(model({ steps: ok, tests: null, problem: 'API <down>' }), '')).toBe(
      [
        '**E2E Tests (Maestro):** ✅ no step failed · 25m 00s · 36% slower than usual',
        '- **No step times or history:** API &lt;down&gt;',
      ].join('\n'),
    );
  });
});

describe('fit', () => {
  it("cuts a summary over GitHub's limit at a line, saying so", () => {
    const huge = fit(Array.from({ length: 10_000 }, () => 'y'.repeat(200)).join('\n'));
    expect(Buffer.byteLength(huge)).toBeLessThanOrEqual(MAX_BYTES);
    expect(huge.endsWith("…cut here: the summary would be over GitHub's 1 MiB limit.")).toBe(true);
    expect(fit('short')).toBe('short');
  });
});

describe('fit, with short lines', () => {
  it('stays inside the limit, note included, and loses no more than a line', () => {
    const cut = fit(Array.from({ length: 200_000 }, () => 'y'.repeat(9)).join('\n'));
    expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(MAX_BYTES);
    expect(Buffer.byteLength(cut)).toBeGreaterThan(MAX_BYTES - 11);
  });
});

describe('at the edges of each size and count', () => {
  it('writes a time on either side of each boundary as people say it', () => {
    expect([1, 10, 59.6, 60, 3599.6, 3600].map(duration)).toEqual([
      '1s',
      '10s',
      '1m 00s',
      '1m 00s',
      '1h 00m',
      '1h 00m',
    ]);
    expect([1, 10, 60.4].map(duration)).toEqual(['1s', '10s', '1m 00s']);
  });

  it('writes a measurement at each boundary, rounding as a person would', () => {
    expect(milliseconds(1)).toBe('1ms');
    expect(milliseconds(0.04)).toBe('0.0ms');
    expect(milliseconds(1000)).toBe('1s');
    expect(milliseconds(500.5)).toBe('501ms');
    expect(milliseconds(10)).toBe('10ms');
  });

  it('takes a usual time of nothing, or less, as the seconds over it', () => {
    expect(over(40, -5)).toBe('+45s');
    expect(over(40, 0)).toBe('+40s');
  });

  it('says 5% either way is a difference, and less is as long as usual', () => {
    const run = (seconds: number) => verdict(model({ seconds, usual: 100, tests: undefined }));
    expect(run(105)).toContain('5% slower than usual');
    expect(run(95)).toContain('5% faster than usual');
    expect(run(104)).toContain('about as long as usual');
    expect(run(96)).toContain('about as long as usual');
  });

  it('lists as many as it may, and says how many more only past that', () => {
    const many = (n: number, over: Partial<ModelTest>) =>
      Array.from({ length: n }, (_, i) => mt({ name: `t${i}`, title: `t${i}`, ...over }));
    const asked = (tests: ModelTest[]) => attention(model({ tests, steps: [] })).join('\n');
    expect(asked(many(ATTENTION, { result: 'failed' }))).not.toContain('more failed');
    expect(asked(many(ATTENTION + 1, { result: 'failed' }))).toContain(
      '…and 1 more failed flows, in the report',
    );
    expect(asked(many(ATTENTION, { result: 'passed on re-run' }))).not.toContain(
      'more in the report',
    );
    expect(asked(many(ATTENTION + 1, { result: 'passed on re-run' }))).toContain(
      '…and 1 more in the report',
    );
  });

  it('takes the first line of a failure that holds something, past lines of white space', () => {
    const items = attention(
      model({
        steps: [],
        tests: [
          mt({ name: 'F', title: 'F', result: 'failed', message: '   \n\t\nreal reason\nlater' }),
        ],
      }),
    );
    expect(items).toEqual(['- **Failed:** F after 1s: real reason']);
  });

  it('keeps a summary of exactly the limit, and cuts to whole lines inside it', () => {
    const exact = 'x'.repeat(MAX_BYTES);
    expect(fit(exact)).toBe(exact);
    const note = "\n\n…cut here: the summary would be over GitHub's 1 MiB limit.";
    const cut = fit(Array.from({ length: 10_000 }, () => 'y'.repeat(200)).join('\n'));
    const body = cut.slice(0, cut.length - note.length);
    expect(body.split('\n').every((line) => line === 'y'.repeat(200))).toBe(true);
    // As much as fits: no more than a line short of the limit.
    expect(Buffer.byteLength(cut)).toBeGreaterThan(MAX_BYTES - 201 - 1);
    expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(MAX_BYTES);
  });
});
