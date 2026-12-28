import { describe, expect, it, vi } from 'vitest';
import { marksIn } from './exceptions.ts';
import { confirmed, judge } from './judge.ts';

const source = [
  '// slow-test: on a describe',
  "describe('d', () => {",
  '  // slow-test: real git',
  "  it('a', () => {});",
  "  it('b', () => {});",
  '  // slow-test: a table',
  '  it.each([1])(',
  "  'c %s (x)', () => {});",
  '});',
].join('\n');
const names: Record<number, string> = { 4: 'd > a', 5: 'd > b', 7: 'd > c 1 (x)' };
const timed = (line: number, ms: number, name = names[line] ?? 't') => ({ file: '/a.test.ts', line, name, ms });

describe('judge', () => {
  it('holds a test to 100 ms, and an excused one to 500', () => {
    const tests = [timed(4, 400), timed(4, 501), timed(5, 101), timed(5, 100), timed(7, 450), timed(5, 20)];
    const hooks = [timed(2, 501), timed(2, 499)];
    const verdict = judge({ tests, hooks }, () => marksIn(source));
    expect(verdict.over.map((t) => [t.line, t.ms, t.limit])).toEqual([
      [4, 501, 500],
      [5, 101, 100],
    ]);
    expect(verdict.near.map((t) => t.ms)).toEqual([100, 450]);
    expect(verdict.slowHooks).toEqual([timed(2, 501)]);
    expect(verdict.refused.map((r) => r.why)).toEqual(['it covers one test, not a describe']);
  });

  it('lends a comment to no other test that Vitest puts on its line', () => {
    const tests = [timed(4, 200, 'd > some table 1')];
    expect(judge({ tests, hooks: [] }, () => marksIn(source)).over).toHaveLength(1);
  });

  it.each([
    ['a', 'd > e > a', true],
    ['a', 'd > ba', false],
    ['%s gives %i', 'd > x gives 2', true],
    ['reads ${file}, then $n.id', 'reads a.ts, then 3', true],
    ['%s and %s', 'x or y', false],
    ['from %s end', 'to 1 end', false],
    ['%s.ts', 'a.js', false],
  ])('matches the title %s against %s: %s', (title, name, excused) => {
    const mark = { name: title, reason: 'r', line: 1, title, refused: null };
    const { over } = judge({ tests: [timed(1, 200, name)], hooks: [] }, () => [mark]);
    expect(over).toHaveLength(excused ? 0 : 1);
  });

  it('matches a title it cannot read by line alone', () => {
    const marks = marksIn('// slow-test: why\nit(title, () => {});');
    expect(judge({ tests: [timed(2, 200, 'x')], hooks: [] }, () => marks).over).toEqual([]);
  });

  it('holds each test to its own limit on a later try', () => {
    const over = [1, 2, 3].map((line) => ({ ...timed(line, 300), limit: 100 }));
    const again = [timed(1, 50), timed(2, 90), timed(2, 200)];
    expect(confirmed(over, again).map((t) => [t.line, t.ms])).toEqual([
      [2, 200],
      [3, 300],
    ]);
  });

  it('keeps what is still over, by its slowest copy in a run', () => {
    const over = [1, 2, 3].map((line) => ({ ...timed(line, 900), limit: 500 }));
    const again = [timed(1, 500), timed(2, 90), timed(2, 600)];
    expect(confirmed(over, again).map((t) => [t.line, t.ms])).toEqual([
      [2, 600],
      [3, 900],
    ]);
  });
});

describe('judge, at its edges', () => {
  const mark = (title: string) => ({ name: title, reason: 'r', line: 1, title, refused: null });
  const excused = (title: string, name: string) =>
    judge({ tests: [timed(1, 200, name)], hooks: [] }, () => [mark(title)]).over.length === 0;

  it.each([
    ['at %s end', 'of 12 end', false],
    ['%s-b-%s', '-b-x', true],
    ['a %s bb %s b', 'a 1 bb b', false],
    ['a%sb', 'ab', true],
  ])('matches the title %s against %s: %s', (title, name, expected) => {
    expect(excused(title, name)).toBe(expected);
  });

  it('excuses neither a test on another line nor one under a refused comment', () => {
    const tests = [timed(2, 200, 'a'), timed(3, 200, 'b')];
    const marks = [mark('a'), { ...mark('b'), line: 3, refused: 'no' }];
    expect(judge({ tests, hooks: [] }, () => marks).over).toHaveLength(2);
  });

  it('reads each file once, and lists no setup at the limit', () => {
    const marksOf = vi.fn(() => []);
    const verdict = judge({ tests: [timed(1, 1), timed(2, 1)], hooks: [timed(1, 500)] }, marksOf);
    expect(marksOf).toHaveBeenCalledTimes(1);
    expect(verdict.slowHooks).toEqual([]);
  });

  it('drops a test that is at its limit the second time', () => {
    expect(confirmed([{ ...timed(1, 300), limit: 100 }], [timed(1, 100)])).toEqual([]);
  });

  it('keeps the better of the earlier time and the new one', () => {
    const over = { ...timed(1, 600), limit: 500 };
    expect(confirmed([over], [timed(1, 800)])).toEqual([over]);
  });

  it('keeps the earlier time when a test of that name fails a later try', () => {
    const second = [{ ...timed(1, 600), failed: true as const }, timed(1, 20)];
    const over = { ...timed(1, 900), limit: 500 };
    expect(confirmed([over], second)).toEqual([over]);
  });
});

describe('judge, unit and integration tests', () => {
  const at = (file: string, ms: number) => ({ file, line: 1, name: 't', ms });
  const unit = '/a.test.ts';
  const whole = '/a.integration.test.tsx';

  it('gives an integration test 500 ms with no comment, and a unit test 100', () => {
    const tests = [at(unit, 101), at(whole, 500), at(whole, 501), at('/integration.test.ts', 101)];
    const { over } = judge({ tests, hooks: [] }, () => []);
    expect(over.map((t) => [t.file, t.ms])).toEqual([
      [unit, 101],
      [whole, 501],
      ['/integration.test.ts', 101],
    ]);
  });

  it('names each unit file that started a program, once, and no other file', () => {
    const starts = [
      { file: unit, program: 'git' },
      { file: unit, program: 'node' },
      { file: whole, program: 'git' },
      { file: '/tmp/inner.test.ts', program: 'git' },
    ];
    const { started } = judge({ tests: [at(unit, 1), at(whole, 1)], hooks: [], starts }, () => []);
    expect(started).toEqual([{ file: unit, program: 'git' }]);
  });

  it('refuses a comment in an integration file', () => {
    const marks = marksIn("// slow-test: why\nit('t', f);");
    const { refused } = judge({ tests: [at(whole, 1)], hooks: [] }, () => marks);
    expect(refused.map((r) => r.why)).toEqual(['an integration test has 500 ms without one']);
  });
});
