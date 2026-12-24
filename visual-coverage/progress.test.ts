import { describe, expect, it, vi } from 'vitest';
import type { Suite } from '@playwright/test/reporter';
import Progress from './progress.ts';

const suite = (n: number) => ({ allTests: () => new Array(n).fill({}) }) as unknown as Suite;

describe('Progress', () => {
  it('counts each finished test against the total', () => {
    const lines: string[] = [];
    const reporter = new Progress({ out: (l) => lines.push(l) });
    reporter.onBegin(undefined, suite(2));
    reporter.onTestEnd({ id: 'a' });
    reporter.onTestEnd({ id: 'a' });
    reporter.onTestEnd({ id: 'b' });
    expect(lines).toEqual(['progress: 1 of 2 tests', 'progress: 1 of 2 tests', 'progress: 2 of 2 tests']);
  });

  it('says nothing for a single test', () => {
    const lines: string[] = [];
    const reporter = new Progress({ out: (l) => lines.push(l) });
    reporter.onBegin(undefined, suite(1));
    reporter.onTestEnd({ id: 'a' });
    expect(lines).toEqual([]);
  });

  it('writes to stdout by default, beside the other reporters', () => {
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const reporter = new Progress();
    reporter.onBegin(undefined, suite(3));
    reporter.onTestEnd({ id: 'a' });
    expect(write).toHaveBeenCalledWith('progress: 1 of 3 tests\n');
    expect(reporter.printsToStdio()).toBe(false);
    write.mockRestore();
  });
});
