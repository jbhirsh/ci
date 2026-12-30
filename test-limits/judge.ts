// Which timed tests break the limits (ci#483). A file named `*.integration.test.*` holds
// integration tests: they may start a program, and each has 500 ms. Every other test file holds
// unit tests: they start no program, and each has 100 ms. A slow-test comment gives a unit test up
// to 500 ms. On a slow runner the 100 ms stretches, never past 500 ms. A comment covers the test call under it and each of its cases, never a `describe`.

import { must } from '../lib/must.ts';
import { isIntegrationFile, type Mark } from './exceptions.ts';
import type { Timed, Times } from './reporter.ts';

export const LIMIT = 100;
export const HARD_LIMIT = 500;
/** A test this close to its limit is listed before it fails. */
const NEAR = 0.8;

/** `base` is the limit before a slow runner stretched it. */
export type Judged = Timed & { limit: number; base?: number };
export type Verdict = {
  over: Judged[];
  near: Judged[];
  slowHooks: Timed[];
  /** Comments that can cover no test, or that an integration test has no use for. */
  refused: { file: string; name: string; why: string }[];
  /** Unit test files that started a program, each with the first. */
  started: { file: string; program: string }[];
};

/** The values Vitest fills into a title: `${x}`, `%s` and `$name`. */
const FILLED = /\$\{[^}]*\}|%[sdifjoc#$%]|\$[\w.#]+/;

/** Whether `text` is the fixed `parts` of a title in order, with anything between them. */
function fits(text: string, parts: readonly string[]): boolean {
  const last = must(parts.at(-1));
  const first = must(parts[0]);
  if (parts.length === 1) return text === last;
  if (!text.startsWith(first)) return false;
  let from = first.length;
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
 * @param times what each test and setup took, and the programs started
 * @param marksOf the slow-test comments of a test file
 */
export function judge(times: Times, marksOf: (file: string) => readonly Mark[]): Verdict {
  const marks = new Map<string, readonly Mark[]>();
  for (const { file } of times.tests) if (!marks.has(file)) marks.set(file, marksOf(file));
  const judged = times.tests.map((test) => {
    // set just above, for every test's file
    const excused = isIntegrationFile(test.file) || must(marks.get(test.file)).some((mark) => covers(mark, test));
    return { ...test, limit: excused ? HARD_LIMIT : LIMIT };
  });
  return {
    over: judged.filter((t) => t.ms > t.limit),
    near: judged.filter((t) => t.ms <= t.limit && t.ms > t.limit * NEAR),
    slowHooks: times.hooks.filter((h) => h.ms > HARD_LIMIT),
    refused: [...marks].flatMap(([file, found]) =>
      found.flatMap(({ name, refused }) => {
        const why = isIntegrationFile(file) ? 'an integration test has 500 ms without one' : refused;
        return why ? [{ file, name, why }] : [];
      }),
    ),
    started: startedByUnit(times),
  };
}

// only the run's own files: a test that runs Vitest itself leaves records of the inner run's
function startedByUnit({ tests, starts }: Times) {
  const unit = new Set(tests.map((t) => t.file).filter((file) => !isIntegrationFile(file)));
  const first = new Map<string, string>();
  starts?.forEach(({ file, program }) => {
    if (unit.has(file) && !first.has(file)) first.set(file, program);
  });
  return [...first].map(([file, program]) => ({ file, program }));
}

const keyOf = (t: Timed) => JSON.stringify([t.file, t.line, t.name]);

/** The limit of a test on a runner `factor` times slower: 500 ms stays where it is. */
const stretched = (limit: number, factor: number) =>
  limit === HARD_LIMIT ? limit : Math.min(HARD_LIMIT, Math.round(limit * factor));

/**
 * The tests still over after their files run again, each at its closest to the limit. One that
 * run lacks, or didn't pass, keeps its time.
 *
 * @param over the slow ones
 * @param next the new times
 * @param factor the runner's slowness
 */
export function confirmed(over: readonly Judged[], next: readonly Timed[], factor = 1): Judged[] {
  // Two projects, or a name used twice, give one key several times: the slowest counts.
  const again = new Map<string, number>();
  for (const t of next) again.set(keyOf(t), Math.max(t.ms, again.get(keyOf(t)) ?? 0));
  // a name two tests share: one failing leaves no time that is surely the slow one's
  const unsure = new Set(next.filter((t) => t.failed).map(keyOf));
  return over
    .map((t) => {
      const ms = unsure.has(keyOf(t)) ? undefined : again.get(keyOf(t));
      const limit = stretched(t.base ?? t.limit, factor);
      return ms !== undefined && ms / limit < t.ms / t.limit ? { ...t, ms, limit, base: t.base ?? t.limit } : t;
    })
    .filter((t) => t.ms > t.limit);
}
