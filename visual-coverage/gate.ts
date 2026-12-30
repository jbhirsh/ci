// What the coverage check adds to the `Visual changes` status (ci#317, step 2). Pure: verdict, new
// coverage facts and owner boxes in; the status's needs out.
//
// Only the owner ticks the Checklist boxes that waive a hold; the push hook refuses an agent's.
//
// A feature without a GIF needs one, or a ticked "No GIF needed: <reason>". Added exceptions or handwritten
// scenarios need "New exceptions approved", so that list never grows unseen.

import { createHash } from 'node:crypto';
import { blanked } from '../visual-review/status.ts';
import type { Coverage } from '../visual-review/status.ts';
import type { Delta } from './delta.ts';
import type { Verdict } from './gif-need.ts';

/** The "New exceptions approved" box: ticked, open, or not in the description. */
export type ExceptionsBox = 'ticked' | 'open' | 'missing';

/** The box's line: its `[x]` is group 1. (A function, so every read has a pattern of its own.) */
function boxPattern(): RegExp {
  return /^[ \t>]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\][ \t]+[*_]*(?:you:[*_]*(?:[ \t]+[*_]*)?)?new exceptions approved\b/gim;
}

/**
 * The description's "New exceptions approved" box. One in a comment or code fence doesn't count; several count only
 * if all are ticked.
 */
export function exceptionsBoxOf(body: string | null | undefined): ExceptionsBox {
  const found = [...blanked(body ?? '').matchAll(boxPattern())];
  if (found.length === 0) return 'missing';
  return found.every((m) => m[1] !== ' ') ? 'ticked' : 'open';
}

/** What still blocks: a GIF that is missing, or new exceptions nobody has ticked. */
function blockedBy(verdict: Verdict, added: number, box: ExceptionsBox): string[] {
  const problems: string[] = [];
  if (verdict.missing.length > 0) {
    problems.push(`${verdict.needs[0]} has no GIF (${verdict.missing[0]})`);
  }
  if (added > 0 && box !== 'ticked') {
    const what = `${added} new exception${added === 1 ? '' : 's'}`;
    problems.push(
      box === 'open'
        ? `${what}: tick "New exceptions approved" once you've looked`
        : `${what}: add the "New exceptions approved" box to the Checklist`,
    );
  }
  return problems;
}

/** What a gate that passes says is in place. */
function passedAs(gif: boolean, exceptions: boolean) {
  if (gif && exceptions) return 'GIF in place, new exceptions approved';
  return gif ? 'GIF in place' : 'New exceptions approved';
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
  const problems = blockedBy(verdict, added.length, box);
  const what = passedAs(verdict.needs.length > 0, added.length > 0);
  return { blocked: problems.length > 0 ? problems.join('; ') : null, what, hash };
}
