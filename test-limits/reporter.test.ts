import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import TimesReporter from './reporter.ts';

const out = () => path.join(tmpdir(), `times-${Math.random()}.json`);
const test = (ms: number | undefined, line?: number) => ({
  fullName: 'd > t',
  module: { moduleId: '/a.test.ts' },
  ...(line === undefined ? {} : { location: { line } }),
  diagnostic: () => (ms === undefined ? undefined : { duration: ms }),
});

describe('TimesReporter', () => {
  it('writes each test and beforeAll, and no skipped test or other hook', () => {
    const file = out();
    let clock = 0;
    const reporter = new TimesReporter({ out: file, now: () => (clock += 100) });
    const suite = { type: 'suite', fullName: 'd', location: { line: 2 }, module: { moduleId: '/a.test.ts' } };
    const whole = { type: 'module', moduleId: '/a.test.ts' };
    for (const entity of [suite, whole]) {
      reporter.onHookStart({ name: 'beforeAll', entity });
      reporter.onHookEnd({ name: 'beforeAll', entity });
    }
    reporter.onHookStart({ name: 'beforeEach', entity: suite });
    reporter.onHookEnd({ name: 'beforeEach', entity: suite });
    reporter.onTestCaseResult(test(12, 4));
    reporter.onTestCaseResult(test(undefined, 9));
    reporter.onTestRunEnd();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      tests: [{ file: '/a.test.ts', line: 4, name: 'd > t', ms: 12 }],
      hooks: [
        { file: '/a.test.ts', line: 2, name: 'd', ms: 100 },
        { file: '/a.test.ts', line: 0, name: '', ms: 100 },
      ],
    });
  });

  it('refuses a test with no line', () => {
    expect(() => new TimesReporter({ out: out() }).onTestCaseResult(test(1))).toThrow('--includeTaskLocation');
  });
});
