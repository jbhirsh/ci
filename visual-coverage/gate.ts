// What the coverage check adds to the `Visual changes` status (ci#317, step 2).
// Pure: the PR's GIF verdict, what it adds to the coverage facts, and the
// state of its owner boxes come in, and what the status needs to say goes out.
//
// A PR is held for two things, each cleared only by the owner's tick in the
// description's Checklist (the push hook refuses an agent's):
//   - a feature without a GIF (gif-need.ts): ticked "No GIF needed: <reason>"
//     (it clears the GIF check itself, read in the verdict), and
//   - exceptions or handwritten scenarios the PR adds (delta.ts): ticked
//     "New exceptions approved", so the list of what the crawl can't reach
//     never grows without the owner's eye on it.

import { createHash } from 'node:crypto';
import { blanked } from '../visual-review/status.ts';
import type { Coverage } from '../visual-review/status.ts';
import type { Delta } from './delta.ts';
import type { Verdict } from './gif-need.ts';

/** The "New exceptions approved" box: ticked, open, or not in the description. */
export type ExceptionsBox = 'ticked' | 'open' | 'missing';

/** The box's line: its `[x]` is group 1. (A function, so every read has a pattern of its own.) */
function boxPattern(): RegExp {
  return /^[ \t>]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\][ \t]+(?:[*_]*you:[*_]*[ \t]*)?[*_]*new exceptions approved\b/gim;
}

/** The description's "New exceptions approved" box; one in a comment or a code fence doesn't count, and several count as ticked only when all are. */
export function exceptionsBoxOf(body: string | null | undefined): ExceptionsBox {
  const found = [...blanked(body ?? '').matchAll(boxPattern())];
  if (found.length === 0) return 'missing';
  return found.every((m) => m[1] !== ' ') ? 'ticked' : 'open';
}

/**
 * What the status must say for coverage, or undefined when the PR needs nothing.
 *
 * @param verdict the GIF verdict (gif-check.ts)
 * @param delta what the head adds to the base's coverage (delta.ts)
 * @param box the "New exceptions approved" box
 */
export function coverageGate(
  verdict: Verdict,
  delta: Pick<Delta, 'handwritten' | 'exceptions'>,
  box: ExceptionsBox,
): Coverage | undefined {
  const added = [...delta.exceptions, ...delta.handwritten];
  if (verdict.needs.length === 0 && added.length === 0) return undefined;
  const hash = createHash('sha256')
    .update(JSON.stringify([verdict.needs, added]))
    .digest('hex')
    .slice(0, 8);
  const problems: string[] = [];
  if (verdict.missing.length > 0) {
    problems.push(`${verdict.needs[0]} has no GIF (${verdict.missing[0]})`);
  }
  if (added.length > 0 && box !== 'ticked') {
    problems.push(
      box === 'open'
        ? `${added.length} new exception${added.length === 1 ? '' : 's'}: tick "New exceptions approved" once you've looked`
        : `${added.length} new exception${added.length === 1 ? '' : 's'}: add the "New exceptions approved" box to the Checklist`,
    );
  }
  const what =
    verdict.needs.length > 0 && added.length > 0
      ? 'GIF in place, new exceptions approved'
      : verdict.needs.length > 0
        ? 'GIF in place'
        : 'New exceptions approved';
  return { blocked: problems.length > 0 ? problems.join('; ') : null, what, hash };
}
