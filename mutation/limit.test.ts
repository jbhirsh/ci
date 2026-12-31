import { mkdirSync, mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MOST_MINUTES, MOST_TO_TEST, REPORTER, SizeLimit, STOPPED } from './limit.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** A plan of `run` mutants to test and `known` that earlier results answer. */
const plan = (run: number, known: number) => ({
  mutantPlans: [
    ...Array.from({ length: run }, () => ({ plan: 'Run' })),
    ...Array.from({ length: known }, () => ({ plan: 'EarlyResult' })),
  ],
});

/** Reports `event` in a directory of its own. Says what Stryker was ended with. */
function report(event: ReturnType<typeof plan>) {
  vi.useFakeTimers({ now: 1_000_000_000 });
  // Not process.chdir, which a worker thread can't do, and Stryker runs tests in those.
  vi.spyOn(process, 'cwd').mockReturnValue(mkdtempSync(path.join(tmpdir(), 'limit-')));
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  new SizeLimit().onMutationTestingPlanReady(event);
  return exit;
}

const noted = () => path.join(process.cwd(), STOPPED);

describe('the size limit', () => {
  it('lets a run at the limit go on, however many results it already has', () => {
    expect(report(plan(MOST_TO_TEST, 100))).not.toHaveBeenCalled();
    expect(existsSync(noted())).toBe(false);
  });

  it('notes it in a reports folder that is already there', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const root = mkdtempSync(path.join(tmpdir(), 'limit-'));
    mkdirSync(path.join(root, 'reports'));
    vi.spyOn(process, 'cwd').mockReturnValue(root);
    new SizeLimit().onMutationTestingPlanReady(plan(MOST_TO_TEST + 1, 0));
    expect(exit).toHaveBeenCalledWith(0);
    expect(existsSync(noted())).toBe(true);
  });

  it('notes the count and ends a run over it', () => {
    expect(report(plan(MOST_TO_TEST + 1, 100))).toHaveBeenCalledWith(0);
    expect(JSON.parse(readFileSync(noted(), 'utf8'))).toEqual({ count: MOST_TO_TEST + 1 });
  });

  it(`stops a run ${MOST_MINUTES} minutes after its job started, and lets it exit 0`, () => {
    // Started 10 minutes ago.
    vi.stubEnv('MUTATION_STARTED', String(1_000_000 - 600));
    const exit = report(plan(5, 0));
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const on = vi.spyOn(process, 'on').mockImplementation(() => process);
    vi.advanceTimersByTime((MOST_MINUTES - 10) * 60_000 - 1);
    expect(kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(kill).toHaveBeenCalledWith(process.pid, 'SIGINT');
    expect(exit).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(noted(), 'utf8'))).toEqual({ minutes: MOST_MINUTES });
    const [event, onExit] = on.mock.lastCall as [string, () => void];
    expect(event).toBe('exit');
    const code = process.exitCode;
    process.exitCode = 130;
    onExit();
    expect(process.exitCode).toBe(0);
    process.exitCode = code;
  });

  it('counts from the plan where the job noted no start', () => {
    vi.stubEnv('MUTATION_STARTED', '');
    report(plan(5, 0));
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    vi.spyOn(process, 'on').mockImplementation(() => process);
    vi.advanceTimersByTime(MOST_MINUTES * 60_000 - 1);
    expect(kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(kill).toHaveBeenCalled();
  });

  it('is a reporter Stryker can load', async () => {
    // Loaded afresh, so that a mutant of the list is one this test runs.
    vi.resetModules();
    const loaded = await import('./limit.ts');
    expect(loaded.strykerPlugins).toEqual([{ kind: 'Reporter', name: REPORTER, injectableClass: loaded.SizeLimit }]);
  });
});
