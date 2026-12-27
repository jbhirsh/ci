// The harder conditions measured on a visual test's live page, scripts running (ci#356). The frozen
// copy has no scripts, so a fit-by-script "+3" row read as clipped. The owner chose the live page.
// Mocks keep the frozen copy (state.ts).

import { CALM, fromViewportTop, MARGIN, MARK_GONE, NARROW, STRESS, withInk } from './capture.ts';
import type { Condition } from './capture.ts';
import { MEASURE } from './measure.ts';
import { wordsNearControls } from './rules.ts';
import type { Screen, Stress } from './types.ts';

/** What this needs of Playwright's page: scripts run in it, its size, and a picture of it. */
export type LivePage = {
  evaluate: <T>(script: string) => Promise<T>;
  viewportSize: () => { width: number; height: number } | null;
  setViewportSize: (size: { width: number; height: number }) => Promise<void>;
  screenshot: (o: { clip: { x: number; y: number; width: number; height: number } }) => Promise<Buffer>;
};

/**
 * Runs a condition's script, recording its changes for `UNDO`. A change is undone only while the
 * value is still the script's; the page may have set its own.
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
 * Waits for two unchanged frames, `most` at most (restless pages are measured as is). A frame is a
 * 1ms timeline animation, where resizes arrive. An installed Playwright clock (resumed by the
 * axe scan) puts requestAnimationFrame on timers.
 */
export const settledWithin = (most: number) => `(async () => {
  let frames = 0;
  let quiet = 0;
  let changed = false;
  const watch = new MutationObserver(() => { changed = true; });
  watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  while (quiet < 2 && frames < ${most}) {
    await document.documentElement.animate([], 1).finished;
    frames += 1;
    quiet = changed ? 0 : quiet + 1;
    changed = false;
  }
  watch.disconnect();
  return frames;
})()`;
export const SETTLED = settledWithin(60);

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
 * Adds CALM under its own name, for removal. Hides condition-caused scrolls from page scripts. Users
 * with those settings had them from the start, so a scroll-closing pop-up stays open.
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
// undo-caused scroll events arrive next frame, before its animation callbacks: still hide them
export const UNCALMED = `new Promise((done) => requestAnimationFrame(() => {
  document.getElementById('__lint-calm')?.remove();
  for (const e of document.querySelectorAll('[data-lint-gone]')) e.removeAttribute('data-lint-gone');
  removeEventListener('scroll', window.__lintQuiet, true);
  delete window.__lintQuiet;
  done(true);
}))`;

/**
 * Stops the page painting, so a long page's resizes cost far less. It still lays out and answers hit
 * tests, so it is measured the same. A measured contrast would read this opacity, and no stress rule
 * reads contrast.
 */
export const UNPAINTED = `(() => {
  const s = document.createElement('style');
  s.id = '__lint-unpainted';
  s.textContent = 'html { opacity: 0 !important; }';
  document.head.append(s);
  return true;
})()`;
export const PAINTED = `(() => {
  document.getElementById('__lint-unpainted')?.remove();
  return true;
})()`;

/** How far past a box its ink can be read: the margin round a glyph, and a pixel's rounding. */
const INK_REACH = MARGIN + 1;

/**
 * The screen as the unpainted page lays it out now, measured as a capture measures one. It is
 * painted and pictured, for its ink, only when words come near enough a control to run into it.
 */
export async function measureLive(page: LivePage): Promise<Screen> {
  await page.evaluate(SETTLED);
  await page.evaluate('document.fonts.ready.then(() => true)');
  const screen = await page.evaluate<Screen>(`(window.__lintScope = '', window.__lintFeature = [], ${MEASURE})`);
  const scrolled = await page.evaluate<number>('window.scrollY');
  fromViewportTop(screen, scrolled);
  if (!wordsNearControls(screen, INK_REACH)) return screen;
  await page.evaluate(PAINTED);
  const png = await page.screenshot({
    clip: { x: 0, y: 0, width: screen.width, height: screen.height },
  });
  await page.evaluate(UNPAINTED);
  const scale = await page.evaluate<number>('devicePixelRatio');
  return withInk(screen, png, scale);
}

/**
 * Signals a resize, then restores. A self-sizing script (a keyword row watching its box) then
 * re-measures larger words, though its box kept size.
 */
export async function nudge(page: LivePage, size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize({ width: size.width - 1, height: size.height });
  await page.evaluate(SETTLED);
  await page.setViewportSize(size);
}

/** Every harder condition, in the order they are measured. */
export const CONDITIONS = Object.keys(STRESS) as Condition[];

/** Runs `measure` on the page calmed and unpainted, and leaves the page as it was, even after a failure. */
export async function calmed<T>(page: LivePage, measure: () => Promise<T>): Promise<T> {
  await page.evaluate(MARK_GONE);
  await page.evaluate(CALMED);
  try {
    await page.evaluate(UNPAINTED);
    return await measure();
  } finally {
    await page.evaluate(PAINTED);
    await page.evaluate(UNCALMED);
  }
}

/** The calmed page under one condition, measured, with the condition taken back off. */
export async function measureUnder(
  page: LivePage,
  condition: Condition,
  size: { width: number; height: number },
): Promise<Screen> {
  let build: Screen;
  await page.evaluate(SCROLLS);
  if (condition === 'a 320px screen') {
    await page.setViewportSize({ width: NARROW, height: size.height });
    try {
      build = await measureLive(page);
    } finally {
      await page.setViewportSize(size);
    }
  } else {
    await page.evaluate(applying(STRESS[condition]));
    try {
      await nudge(page, size);
      build = await measureLive(page);
    } finally {
      await page.evaluate(UNDO);
    }
  }
  // the page's scripts answer the undo too, and the page is where it was, before the next condition
  await page.evaluate(SETTLED);
  await page.evaluate(RESCROLL);
  return build;
}

/**
 * Each harder condition, measured live and undone. 320px narrows the page's own viewport, then
 * restores it. A test names the `conditions` it needs, as each costs a measure.
 */
export function liveStress(page: LivePage, conditions: Condition[] = CONDITIONS): Promise<Stress[]> {
  const size = page.viewportSize() ?? { width: 402, height: 874 };
  return calmed(page, async () => {
    // the page as it stands, so conditions are held only to what they broke. It gets the same resize, so
    // recomputed state (hover) matches.
    await nudge(page, size);
    const before = await measureLive(page);
    const out: Stress[] = [];
    for (const condition of conditions)
      out.push({ condition, build: await measureUnder(page, condition, size), before });
    return out;
  });
}
