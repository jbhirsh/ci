// What a PR adds to the coverage check's facts (ci#317, step 2), compared with
// the base's: the screens and sheets the crawl finds that the base's crawl did
// not (a new feature), the handwritten scenarios it adds (each is a state the
// crawl can't reach, so a growing list is the thing to watch), and the
// exceptions it adds. A base with no coverage data (a main from before the
// check) has nothing to compare with, so it adds nothing: the first PR after
// the check lands is never held for the whole app's worth. Pure: both sides'
// facts come in, the differences go out.

import { readExceptions, readSidecar } from './compare.ts';
import type { Facts } from './compare.ts';

export interface Delta {
  /** keys the crawl finds on the head and not on the base */
  newKeys: string[];
  /** handwritten scenarios (by shot name) on the head and not on the base */
  handwritten: string[];
  /** exceptions (by key) in the head's file and not in the base's */
  exceptions: string[];
}

/** The handwritten shots' names of a side. */
function handwrittenOf(facts: Facts): Set<string> {
  return new Set(
    readSidecar(facts.sidecar)
      .shots.filter((s) => !s.generated)
      .map((s) => s.name),
  );
}

/** Whether a side holds any coverage data at all. */
function hasData(facts: Facts): boolean {
  return facts.offered.length > 0 || readSidecar(facts.sidecar).shots.length > 0;
}

/**
 * The delta of a head over its base.
 *
 * @param head the PR's facts
 * @param base the base's facts, or null when its shots hold none
 */
export function delta(head: Facts, base: Facts | null): Delta {
  const none: Delta = { newKeys: [], handwritten: [], exceptions: [] };
  if (!base || !hasData(base)) return none;
  const keys = new Set(base.offered.map((o) => o.key));
  const written = handwrittenOf(base);
  const excepted = new Set(readExceptions(base.exceptions).entries.map((e) => e.key));
  return {
    newKeys: head.offered.map((o) => o.key).filter((k) => !keys.has(k)),
    handwritten: [...handwrittenOf(head)].filter((n) => !written.has(n)),
    exceptions: readExceptions(head.exceptions)
      .entries.map((e) => e.key)
      .filter((k) => !excepted.has(k)),
  };
}
