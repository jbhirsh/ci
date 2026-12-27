// Which timed tests break the limits (ci#483). A test breaks them over 100 ms with no slow-test
// comment. It breaks them over 500 ms whatever a comment says. A comment covers the test call
// under it and each of its cases, never a `describe`.

import type { Mark } from './exceptions.ts';
import type { Timed, Times } from './reporter.ts';

export const LIMIT = 100;
export const HARD_LIMIT = 500;
/** A test this close to its limit is listed before it fails. */
const NEAR = 0.8;

export type Judged = Timed & { limit: number };
export type Verdict = {
  over: Judged[];
  near: Judged[];
  slowHooks: Timed[];
  /** Comments that can cover no test. */
  refused: { file: string; name: string; why: string }[];
};

/** The values Vitest fills into a title: `${x}`, `%s` and `$name`. */
const FILLED = /\$\{[^}]*\}|%[sdifjoc#$%]|\$[\w.#]+/;

/** Whether `text` is the fixed `parts` of a title in order, with anything between them. */
function fits(text: string, parts: readonly string[]): boolean {
  const last = parts[parts.length - 1];
  if (parts.length === 1) return text === last;
  if (!text.startsWith(parts[0])) return false;
  let from = parts[0].length;
  for (const part of parts.slice(1, -1)) {
    const at = text.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return text.length - last.length >= from && text.endsWith(last);
}

/** Whether Vitest's full name for a test ends in this title, after its describes. */
function named(title: string, name: string): boolean {
  const parts = title.replace(/\\(.)/g, '$1').split(FILLED);
  const starts = name.split(' > ').map((_, i, all) => all.slice(i).join(' > '));
  return starts.some((text) => fits(text, parts));
}

/** Whether a comment excuses a test: on its line and, where the title can be read, of its name. */
const covers = (mark: Mark, test: Timed) =>
  !mark.refused && mark.line === test.line && (mark.title === null || named(mark.title, test.name));

/**
 * @param times what each test and setup took
 * @param marksOf the slow-test comments of a test file
 */
export function judge(times: Times, marksOf: (file: string) => readonly Mark[]): Verdict {
  const marks = new Map<string, readonly Mark[]>();
  for (const { file } of times.tests) if (!marks.has(file)) marks.set(file, marksOf(file));
  const judged = times.tests.map((test) => {
    // set just above, for every test's file
    const excused = marks.get(test.file)!.some((mark) => covers(mark, test));
    return { ...test, limit: excused ? HARD_LIMIT : LIMIT };
  });
  return {
    over: judged.filter((t) => t.ms > t.limit),
    near: judged.filter((t) => t.ms <= t.limit && t.ms > t.limit * NEAR),
    slowHooks: times.hooks.filter((h) => h.ms > HARD_LIMIT),
    refused: [...marks].flatMap(([file, found]) =>
      found.flatMap(({ name, refused }) => (refused ? [{ file, name, why: refused }] : [])),
    ),
  };
}

const keyOf = (t: Timed) => JSON.stringify([t.file, t.line, t.name]);

/**
 * The tests of `over` that are still over after their files are run again, each with its best time.
 * One that run doesn't have, or didn't pass, keeps the time it had.
 */
export function confirmed(over: readonly Judged[], next: readonly Timed[]): Judged[] {
  // Two projects, or a name used twice, give one key several times: the slowest counts.
  const again = new Map<string, number>();
  for (const t of next) again.set(keyOf(t), Math.max(t.ms, again.get(keyOf(t)) ?? 0));
  // a name two tests share: one failing leaves no time that is surely the slow one's
  const unsure = new Set(next.filter((t) => t.failed).map(keyOf));
  return over
    .map((t) => ({ ...t, ms: unsure.has(keyOf(t)) ? t.ms : Math.min(t.ms, again.get(keyOf(t)) ?? t.ms) }))
    .filter((t) => t.ms > t.limit);
}
