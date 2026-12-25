// The motion length rule (ci#317, step 7): transition and finite animation lengths, read before
// calming. DESIGN.md's range is 150 to 250ms. It only warns, as planned: the owner judges taste on
// the review page.

import type { Finding, Screen } from './types.ts';

/** The shortest and longest a transition or animation may run, in ms (DESIGN.md). */
export const MOTION_MIN_MS = 150;
export const MOTION_MAX_MS = 250;

/** Under this no motion is seen: a reduced-motion style sets `0.01ms` so that its end events still fire. */
const STILL_MS = 1;

/**
 * Warnings for the motion on the screen that runs outside the range, one for each kind and length.
 * Shorter reads as flicker, longer as waiting. Reduced motion fails elsewhere (visual-review/motion/).
 */
export function motionLengths(screen: Screen): Finding[] {
  const seen = new Map<string, { count: number; first: NonNullable<Screen['motion']>[number] }>();
  for (const m of screen.motion ?? []) {
    if (m.ms < STILL_MS || (m.ms >= MOTION_MIN_MS && m.ms <= MOTION_MAX_MS)) continue;
    const key = `${m.what}|${m.ms}`;
    const got = seen.get(key);
    if (got) got.count++;
    else seen.set(key, { count: 1, first: m });
  }
  return [...seen.values()].map(({ count, first }) => ({
    rule: 'motion' as const,
    severity: 'warning' as const,
    item: first.target,
    title: `${first.what} runs ${first.ms}ms on ${first.target}${count > 1 ? ` and ${count - 1} more` : ''}`,
    measured: `${first.ms}ms (between ${MOTION_MIN_MS} and ${MOTION_MAX_MS} reads as smooth)`,
    at: first.box,
  }));
}
