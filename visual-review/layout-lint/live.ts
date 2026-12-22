// The harder conditions (200% text, wider spacing, text twice as long, a long typed name, a 320px
// screen) measured on a visual test's own page, with its scripts running (ci#356). The frozen copy
// the rest of the lint reads has no scripts, so a row an app fits by script (a "+3" that counts the
// keywords that don't fit) kept its first fit there under every condition and read as clipped: the
// owner chose the live page. Each condition is applied, the page's scripts are let answer it, the
// screen is measured, and the condition is taken back off before the next, so the test's page ends
// as it was. A mock still has no scripts to run, and keeps its frozen copy (state.ts).

import { CALM, fromViewportTop, MARK_GONE, NARROW, STRESS, withInk } from './capture.ts';
import type { Condition } from './capture.ts';
import { MEASURE } from './measure.ts';
import type { Screen, Stress } from './types.ts';

/** What this needs of Playwright's page: scripts run in it, its size, and a picture of it. */
export type LivePage = {
  evaluate: <T>(script: string) => Promise<T>;
  viewportSize: () => { width: number; height: number } | null;
  setViewportSize: (size: { width: number; height: number }) => Promise<void>;
  screenshot: (o: { clip: { x: number; y: number; width: number; height: number } }) => Promise<Buffer>;
};

/**
 * Runs a condition's script with every change it makes recorded, so `UNDO` can take exactly those
 * back off: each record with the value the script left, which is undone only while it is still
 * that value (the page's own scripts may have answered with one of their own since).
 */
export const applying = (script: string) => `(() => {
  const watch = new MutationObserver(() => {});
  watch.observe(document, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true, characterDataOldValue: true });
  ${script};
  const records = watch.takeRecords();
  watch.disconnect();
  window.__lintUndo = records.map((r) => ({
    r,
    now: r.type === 'characterData' ? r.target.data : r.type === 'attributes' ? r.target.getAttribute(r.attributeName) : null,
  })).reverse();
  return records.length;
})()`;

/** Takes the last condition's changes back off, newest first. */
export const UNDO = `(() => {
  for (const { r, now } of window.__lintUndo ?? []) {
    if (r.type === 'characterData') {
      if (r.target.data === now) r.target.data = r.oldValue;
    } else if (r.type === 'attributes') {
      if (r.target.getAttribute(r.attributeName) !== now) continue;
      if (r.oldValue === null) r.target.removeAttribute(r.attributeName);
      else r.target.setAttribute(r.attributeName, r.oldValue);
    } else {
      for (const n of r.addedNodes) if (n.parentNode === r.target) n.remove();
      const before = r.nextSibling && r.nextSibling.parentNode === r.target ? r.nextSibling : null;
      for (const n of r.removedNodes) r.target.insertBefore(n, before);
    }
  }
  delete window.__lintUndo;
  return true;
})()`;

/**
 * Waits until the page's own scripts have answered: two frames in a row with no change to the
 * page, or sixty frames at most (a page that never rests is measured as it is then). A frame is a
 * one-millisecond animation on the document's timeline, which ends in the browser's own frame, where
 * a resize is told to the page: a test that installed a clock (Playwright's page.clock, which the
 * accessibility scan resumes) has requestAnimationFrame on its timers instead.
 */
export const SETTLED = `(async () => {
  let frames = 0;
  let quiet = 0;
  let changed = false;
  const watch = new MutationObserver(() => { changed = true; });
  watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  while (quiet < 2 && frames < 60) {
    await document.documentElement.animate([], 1).finished;
    frames += 1;
    quiet = changed ? 0 : quiet + 1;
    changed = false;
  }
  watch.disconnect();
  return frames;
})()`;

/** Notes where the page and each box in it are scrolled to, so a condition's undoing can put them back. */
export const SCROLLS = `(() => {
  window.__lintScroll = [[document.scrollingElement, document.scrollingElement.scrollLeft, document.scrollingElement.scrollTop]];
  for (const e of document.querySelectorAll('*'))
    if (e.scrollLeft || e.scrollTop) window.__lintScroll.push([e, e.scrollLeft, e.scrollTop]);
  return window.__lintScroll.length;
})()`;
/** Scrolls the page and its boxes back to where SCROLLS found them: larger words moved what was in view. */
export const RESCROLL = `(() => {
  for (const [e, left, top] of window.__lintScroll ?? []) e.scrollTo({ left, top, behavior: 'instant' });
  delete window.__lintScroll;
  return true;
})()`;

/**
 * Puts CALM on the page under a name of its own, so it can be taken off again, and keeps from the
 * page's scripts the scrolls the conditions cause (larger words move what is in view, and the undoing
 * puts it back): a person with those settings had them from the start, so a pop-up that closes when
 * the page is scrolled stays open, as the test left it.
 */
export const CALMED = `(() => {
  const s = document.createElement('style');
  s.id = '__lint-calm';
  s.textContent = ${JSON.stringify(CALM)};
  document.head.append(s);
  window.__lintQuiet = (e) => e.stopImmediatePropagation();
  addEventListener('scroll', window.__lintQuiet, true);
  return true;
})()`;
// the scroll events the undoing caused are delivered at the next frame, before its animation callbacks: the page must still not see them
export const UNCALMED = `new Promise((done) => requestAnimationFrame(() => {
  document.getElementById('__lint-calm')?.remove();
  for (const e of document.querySelectorAll('[data-lint-gone]')) e.removeAttribute('data-lint-gone');
  removeEventListener('scroll', window.__lintQuiet, true);
  delete window.__lintQuiet;
  done(true);
}))`;

/** The screen as the page draws it now, measured as a capture measures one, with its ink. */
export async function measureLive(page: LivePage): Promise<Screen> {
  await page.evaluate(SETTLED);
  await page.evaluate('document.fonts.ready.then(() => true)');
  const screen = await page.evaluate<Screen>(`(window.__lintScope = '', window.__lintFeature = [], ${MEASURE})`);
  const scrolled = await page.evaluate<number>('window.scrollY');
  fromViewportTop(screen, scrolled);
  const png = await page.screenshot({
    clip: { x: 0, y: 0, width: screen.width, height: screen.height },
  });
  const scale = await page.evaluate<number>('devicePixelRatio');
  return withInk(screen, png, scale);
}

/**
 * Tells the page its size changed, and puts it back: a script that fits by size (a row of keywords
 * that hides what doesn't fit, watching only its own box) measures the words again, as it would if
 * it had drawn the larger or longer words itself, when the row's own box kept its size.
 */
export async function nudge(page: LivePage, size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize({ width: size.width - 1, height: size.height });
  await page.evaluate(SETTLED);
  await page.setViewportSize(size);
}

/**
 * Each harder condition, measured on the live page and taken back off: the screen at 320px is the
 * page's own viewport made that narrow, then put back.
 */
export async function liveStress(page: LivePage): Promise<Stress[]> {
  const size = page.viewportSize() ?? { width: 402, height: 874 };
  const out: Stress[] = [];
  await page.evaluate(MARK_GONE);
  await page.evaluate(CALMED);
  try {
    // the page as it stands, so a condition is held only to what it broke; told of a resize as the
    // conditions are, so what the browser works out again then (what the pointer rests over) is the same
    await nudge(page, size);
    const before = await measureLive(page);
    for (const condition of Object.keys(STRESS) as Condition[]) {
      await page.evaluate(SCROLLS);
      if (condition === 'a 320px screen') {
        await page.setViewportSize({ width: NARROW, height: size.height });
        try {
          out.push({ condition, build: await measureLive(page), before });
        } finally {
          await page.setViewportSize(size);
        }
      } else {
        await page.evaluate(applying(STRESS[condition]));
        try {
          await nudge(page, size);
          out.push({ condition, build: await measureLive(page), before });
        } finally {
          await page.evaluate(UNDO);
        }
      }
      // the page's scripts answer the undo too, and the page is where it was, before the next condition
      await page.evaluate(SETTLED);
      await page.evaluate(RESCROLL);
    }
  } finally {
    await page.evaluate(UNCALMED);
  }
  return out;
}
