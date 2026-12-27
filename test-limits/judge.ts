// Which timed tests break the limits (ci#483). A test breaks them over 100 ms with no slow-test
// comment. It breaks them over 500 ms whatever a comment says. A comment covers the test call under it, each of its cases, and
// never a `describe`.

import type { Mark } from './exceptions.ts';
import type { Timed, Times } from './reporter.ts';

export const LIMIT = 100;
export const HARD_LIMIT = 500;
/** A test or setup this close to its limit is listed before it fails. */
const NEAR = 0.8;

export type Judged = Timed & { limit: number };
export type Verdict = {
  over: Judged[];
  near: Judged[];
  slowHooks: Timed[];
  /** Comments on a `describe`. */
  refused: { file: string; name: string }[];
};

/**
 * @param times what each test took
 * @param marksOf the slow-test comments of a test file
 */
export function judge(times: Times, marksOf: (file: string) => readonly Mark[]): Verdict {
  const marks = new Map<string, readonly Mark[]>();
  for (const { file } of times.tests) if (!marks.has(file)) marks.set(file, marksOf(file));
  const judged = times.tests.map((test) => {
    const excused = marks.get(test.file)?.some((m) => !m.describe && m.line === test.line);
    return { ...test, limit: excused ? HARD_LIMIT : LIMIT };
  });
  return {
    over: judged.filter((t) => t.ms > t.limit),
    near: judged.filter((t) => t.ms <= t.limit && t.ms > t.limit * NEAR),
    slowHooks: times.hooks.filter((h) => h.ms > HARD_LIMIT),
    refused: [...marks].flatMap(([file, found]) => found.filter((m) => m.describe).map(({ name }) => ({ file, name }))),
  };
}

const keyOf = (t: Timed) => JSON.stringify([t.file, t.line, t.name]);

/**
 * The tests of `over` that are still over in a second timing, alone, with that time. One the
 * second run doesn't have keeps its first.
 */
export function confirmed(over: readonly Judged[], second: readonly Timed[]): Judged[] {
  // Two projects, or a name used twice, give one key several times: the slowest counts.
  const again = new Map<string, number>();
  for (const t of second) again.set(keyOf(t), Math.max(t.ms, again.get(keyOf(t)) ?? 0));
  return over.map((t) => ({ ...t, ms: again.get(keyOf(t)) ?? t.ms })).filter((t) => t.ms > t.limit);
}
