import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import TimesReporter from './reporter.ts';
import type { Json } from '../lib/test-json.ts';

const out = () => path.join(tmpdir(), `times-${Math.random()}.json`);
const test = (ms: number | undefined, line?: number, state = 'passed') => ({
  fullName: 'd > t',
  module: { moduleId: '/a.test.ts' },
  ...(line === undefined ? {} : { location: { line } }),
  diagnostic: () => (ms === undefined ? undefined : { duration: ms }),
  result: () => ({ state }),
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
    expect(JSON.parse(readFileSync(file, 'utf8')) as Json).toEqual({
      tests: [{ file: '/a.test.ts', line: 4, name: 'd > t', ms: 12 }],
      hooks: [
        { file: '/a.test.ts', line: 2, name: 'd', ms: 100 },
        { file: '/a.test.ts', line: 0, name: '', ms: 100 },
      ],
    });
  });

  it('marks a failed test', () => {
    const file = out();
    const reporter = new TimesReporter({ out: file });
    reporter.onTestCaseResult(test(1, 4, 'failed'));
    reporter.onTestRunEnd();
    expect((JSON.parse(readFileSync(file, 'utf8')) as Json).tests[0].failed).toBe(true);
  });

  it('records line 0 for a test Vitest finds no line for', () => {
    const file = out();
    const reporter = new TimesReporter({ out: file });
    reporter.onTestCaseResult(test(1));
    reporter.onTestRunEnd();
    expect((JSON.parse(readFileSync(file, 'utf8')) as Json).tests[0].line).toBe(0);
  });
});

describe('TimesReporter, at its edges', () => {
  const module = { type: 'module', fullName: 'a.test.ts', moduleId: '/a.test.ts' };

  it('times a setup with the real clock, and names no file’s setup', () => {
    const file = out();
    const reporter = new TimesReporter({ out: file });
    reporter.onHookStart({ name: 'beforeAll', entity: module });
    reporter.onHookEnd({ name: 'beforeAll', entity: module });
    reporter.onTestRunEnd();
    const [hook] = (JSON.parse(readFileSync(file, 'utf8')) as { hooks: Json[] }).hooks;
    expect(hook).toMatchObject({ name: '', line: 0 });
    expect(hook.ms).toBeGreaterThanOrEqual(0);
  });

  it('takes no other hook’s start for a beforeAll’s', () => {
    const file = out();
    const reporter = new TimesReporter({ out: file });
    reporter.onHookStart({ name: 'beforeEach', entity: module });
    reporter.onHookEnd({ name: 'beforeAll', entity: module });
    reporter.onTestRunEnd();
    expect((JSON.parse(readFileSync(file, 'utf8')) as Json).hooks).toEqual([]);
  });

  it('writes nothing with nowhere to write', () => {
    vi.stubEnv('TEST_TIMES', '');
    expect(() => new TimesReporter().onTestRunEnd()).not.toThrow();
    vi.unstubAllEnvs();
  });
});
