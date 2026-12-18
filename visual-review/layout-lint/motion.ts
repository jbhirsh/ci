// The motion length rule (ci#317, step 7): how long the page's transitions and finite animations
// run, read before the lint calms the page. DESIGN.md's range is 150 to 250ms: shorter reads as a
// flicker, longer as a wait. It only warns, never fails, as the plan decided: the length of a
// transition is a taste the owner judges on the review page. One warning for each distinct length
// of each kind of motion (every button sharing `transition-colors` is one line, not forty).
// Reduced motion, which fails, is the visual run's own check (visual-review/motion/).

import type { Finding, Screen } from './types.ts';

/** The shortest and longest a transition or animation may run, in ms (DESIGN.md). */
export const MOTION_MIN_MS = 150;
export const MOTION_MAX_MS = 250;

/** Warnings for the motion on the screen that runs outside the range, one for each kind and length. */
export function motionLengths(screen: Screen): Finding[] {
  const seen = new Map<string, { count: number; first: NonNullable<Screen['motion']>[number] }>();
  for (const m of screen.motion ?? []) {
    if (m.ms >= MOTION_MIN_MS && m.ms <= MOTION_MAX_MS) continue;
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
