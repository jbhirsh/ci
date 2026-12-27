import { describe, expect, it } from 'vitest';
import { marksIn } from './exceptions.ts';
import { confirmed, judge } from './judge.ts';

const source = [
  '// slow-test: on a describe',
  "describe('d', () => {",
  '  // slow-test: real git',
  "  it('a', () => {});",
  "  it('b', () => {});",
  '  // slow-test: a table',
  '  it.each`',
  '    n',
  '    ${1}',
  "  `('c $n', () => {});",
  '});',
].join('\n');
const timed = (line: number, ms: number, name = `t${line}`) => ({ file: '/a.test.ts', line, name, ms });

describe('judge', () => {
  it('holds a test to 100 ms, and an excused one to 500', () => {
    const tests = [timed(4, 400), timed(4, 501), timed(5, 101), timed(5, 100), timed(10, 450), timed(5, 20)];
    const hooks = [timed(2, 501), timed(2, 499)];
    const verdict = judge({ tests, hooks }, () => marksIn(source));
    expect(verdict.over.map((t) => [t.line, t.ms, t.limit])).toEqual([
      [4, 501, 500],
      [5, 101, 100],
    ]);
    expect(verdict.near.map((t) => t.ms)).toEqual([100, 450]);
    expect(verdict.slowHooks).toEqual([timed(2, 501)]);
    expect(verdict.refused).toEqual([{ file: '/a.test.ts', name: "describe('d', () => {" }]);
  });

  it('keeps what is still slow alone, by its second time', () => {
    const over = [1, 2, 3].map((line) => ({ ...timed(line, 300), limit: 100 }));
    const again = [timed(1, 50), timed(2, 90), timed(2, 200)];
    expect(confirmed(over, again).map((t) => [t.line, t.ms])).toEqual([
      [2, 200],
      [3, 300],
    ]);
  });
});
