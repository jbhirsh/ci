// Which timed tests break the limit (ci#483): 500 ms each, with no exception.

import type { Timed, Times } from './reporter.ts';

export const LIMIT = 500;
/** A test this close to the limit is listed before it fails. */
const NEAR = 0.8;

export type Verdict = { over: Timed[]; near: Timed[]; slowHooks: Timed[] };

/** @param times what each test and setup took */
export function judge(times: Times): Verdict {
  return {
    over: times.tests.filter((t) => t.ms > LIMIT),
    near: times.tests.filter((t) => t.ms <= LIMIT && t.ms > LIMIT * NEAR),
    slowHooks: times.hooks.filter((h) => h.ms > LIMIT),
  };
}

const keyOf = (t: Timed) => JSON.stringify([t.file, t.line, t.name]);

/**
 * The tests of `over` that are still over after their files are run again, each with its best time.
 * One that run doesn't have, or didn't pass, keeps the time it had.
 */
export function confirmed(over: readonly Timed[], next: readonly Timed[]): Timed[] {
  // Two projects, or a name used twice, give one key several times: the slowest counts.
  const again = new Map<string, number>();
  for (const t of next) again.set(keyOf(t), Math.max(t.ms, again.get(keyOf(t)) ?? 0));
  // a name two tests share: one failing leaves no time that is surely the slow one's
  const unsure = new Set(next.filter((t) => t.failed).map(keyOf));
  return over
    .map((t) => ({ ...t, ms: unsure.has(keyOf(t)) ? t.ms : Math.min(t.ms, again.get(keyOf(t)) ?? t.ms) }))
    .filter((t) => t.ms > LIMIT);
}
