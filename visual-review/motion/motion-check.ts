// The reduced-motion check in real WebKit (ci#317, step 7). jbhirsh/ci's sync copies this file into each web app's
// tests: edit it in jbhirsh/ci, never in an app.
//
//   import { test } from './fixtures';
//   import { motionAfterEach } from './motion-check';
//   motionAfterEach(test);
//
// It turns on `prefers-reduced-motion: reduce` on each test's final page, failing on movement (WCAG 2.3.3).

import type { Page } from '@playwright/test';

/**
 * One thing still moving, in words a person can act on. An app honoring the setting ends
 * animations at once (0.01ms). A needed one (the only spinner) gets `data-motion-ok="why"`, after
 * owner approval.
 */
export type MotionProblem = { what: string; where: string };

/**
 * Every visible playing animation, by name and place. Run in-page with the setting on; reading
 * animations restyles first, so ending rules have applied.
 */
const MOVING = `(() => {
  const describe = (e) => {
    const t = e.tagName.toLowerCase();
    const id = e.id ? '#' + e.id : '';
    const name = (e.getAttribute('aria-label') || e.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 30);
    const cls = typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\\s+/)[0] : '';
    return t + id + (id ? '' : cls) + (name ? ' "' + name + '"' : '');
  };
  const seen = new Set();
  const found = [];
  for (const a of document.getAnimations()) {
    if (a.playState !== 'running' && a.playState !== 'pending') continue;
    const timing = a.effect?.getComputedTiming();
    const target = a.effect?.target;
    if (!timing || !(target instanceof Element) || !target.isConnected) continue;
    // a frame is the shortest a person could see; an animation the setting cut to a blink has ended by then
    if (timing.iterations !== Infinity && timing.endTime <= 1) continue;
    // the layout box, not the drawn one: a spin turns an empty box into a drawn one for part of each turn
    const box = target instanceof HTMLElement ? { width: target.offsetWidth, height: target.offsetHeight } : target.getBoundingClientRect();
    if (box.width === 0 || box.height === 0 || getComputedStyle(target).visibility === 'hidden') continue;
    let excused = false;
    for (let p = target; p; p = p.parentElement) if ((p.getAttribute('data-motion-ok') || '').trim()) excused = true;
    if (excused) continue;
    const kind = a.animationName ? 'animation "' + a.animationName + '"' : a.transitionProperty ? 'transition of ' + a.transitionProperty : 'a scripted animation';
    const key = describe(target) + kind;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ what: 'still moves with reduced motion on: ' + kind + (timing.iterations === Infinity ? ', for ever' : ''), where: describe(target) });
  }
  return found;
})()`;

/**
 * Turns reduced motion on, reporting visible animations still looping or longer than a frame. A
 * script reading the setting only at startup is judged as started, unless the run sets reduced
 * motion (BoardGames does).
 */
export async function motionProblems(page: Page): Promise<MotionProblem[]> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  return page.evaluate<MotionProblem[]>(MOVING);
}

/** A check's problems as the text a failing test shows. */
export function describeProblems(found: readonly MotionProblem[]): string {
  return found.map((p) => `WCAG 2.3.3: ${p.where} ${p.what}`).join('\n');
}

/** The part of Playwright's `test` this file needs: its afterEach, which also gets the test's info. */
type TestInfo = { status?: string; expectedStatus: string };
export type MotionTest = {
  afterEach: (hook: (fixtures: { page: Page }, info: TestInfo) => Promise<void>) => void;
};

/**
 * Checks every page this file's tests end on, failing if it still moves under reduced motion. Call
 * once, at the spec's top. Hand-driven frames aren't seen. Runs after the screenshot, so a failure
 * never stops shot uploads.
 */
export function motionAfterEach(test: MotionTest): void {
  test.afterEach(async ({ page }, info) => {
    // A test that already failed (or timed out) reports that; its page may be gone.
    if (info.status !== info.expectedStatus) return;
    const found = await motionProblems(page);
    if (!found.length) return;
    const list = describeProblems(found);
    throw new Error(`${found.length} thing(s) still move with reduced motion on:\n${list}`);
  });
}
