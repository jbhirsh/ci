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
 * The tests of `over` that are still over in a second timing, alone, with that time. One the
 * second run doesn't have, or didn't pass, keeps its first.
 */
export function confirmed(over: readonly Timed[], second: readonly Timed[]): Timed[] {
  // Two projects, or a name used twice, give one key several times: the slowest counts.
  const again = new Map<string, number>();
  for (const t of second) again.set(keyOf(t), Math.max(t.ms, again.get(keyOf(t)) ?? 0));
  // a name two tests share: one failing leaves no time that is surely the slow one's
  const unsure = new Set(second.filter((t) => t.failed).map(keyOf));
  return over
    .map((t) => ({ ...t, ms: unsure.has(keyOf(t)) ? t.ms : (again.get(keyOf(t)) ?? t.ms) }))
    .filter((t) => t.ms > LIMIT);
}
