import { describe, expect, it } from 'vitest';
import { confirmed, judge } from './judge.ts';

const timed = (line: number, ms: number, name = 't') => ({ file: '/a.test.ts', line, name, ms });

describe('judge', () => {
  it('fails a test or lists a setup only over 500 ms, and lists a test close to it', () => {
    const tests = [timed(1, 501), timed(2, 500), timed(3, 401), timed(4, 400)];
    const verdict = judge({ tests, hooks: [timed(1, 501), timed(2, 500)] });
    expect(verdict.over).toEqual([timed(1, 501)]);
    expect(verdict.near).toEqual([timed(2, 500), timed(3, 401)]);
    expect(verdict.slowHooks).toEqual([timed(1, 501)]);
  });

  it('keeps what is still over, by its slowest copy in a run', () => {
    const over = [1, 2, 3].map((line) => timed(line, 900));
    const again = [timed(1, 500), timed(2, 90), timed(2, 600)];
    expect(confirmed(over, again)).toEqual([timed(2, 600), timed(3, 900)]);
  });

  it('keeps the better of the earlier time and the new one', () => {
    expect(confirmed([timed(1, 600)], [timed(1, 800)])).toEqual([timed(1, 600)]);
  });

  it('keeps the earlier time when a test of that name fails a later try', () => {
    const second = [{ ...timed(1, 600), failed: true as const }, timed(1, 20)];
    expect(confirmed([timed(1, 900)], second)).toEqual([timed(1, 900)]);
  });
});
