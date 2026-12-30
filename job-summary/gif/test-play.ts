// Plays a report-page scenario in real WebKit, served as the GIF tool does,
// instantly. A broken one fails in Check. CI installs WebKit (ci.yml).

import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { glide } from '../../gif/moves.ts';
import { PAGE_ORIGIN, routePage } from '../../gif/route.ts';
import { buildPage } from './page.ts';
import type { Browser, Page } from 'playwright';
import type { Helpers, Scenario } from '../../gif/cli.ts';

/** Whether the scenarios' tests run: always in CI, elsewhere when WebKit is installed. */
export const runs = Boolean(process.env.CI) || existsSync(webkit.executablePath());

/** Scrolls the page by `dy` if a wheel turn at x, y would reach it, and says whether it did. */
const WHEEL = `(x, y, dy) => {
  for (let e = document.elementFromPoint(x, y); e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
    const s = getComputedStyle(e);
    if (s.position === 'fixed' || (/auto|scroll/.test(s.overflowY) && e.scrollHeight > e.clientHeight)) return false;
  }
  window.scrollBy({ top: dy, behavior: 'instant' });
  return true;
}`;

/** The moves, at once: no glide, no press held, the page scrolled in one go. */
const instant = (): Helpers => {
  // where the pointer was last put: what a wheel turn would scroll
  let pointer = { x: 0, y: 0 };
  return {
    glide: async (page, target) => (pointer = await glide(page, target, 0)),
    click: async (page, target) => {
      const at = (pointer = await glide(page, target, 0));
      await page.mouse.down();
      await page.mouse.up();
      return at;
    },
    clickInShot: async (page, target) => {
      await target.click();
    },
    hold: async () => {},
    drag: () => {
      return Promise.reject(new Error('the report page has nothing to drag'));
    },
    // Not the mouse wheel, which WebKit eases over a fifth of a second. A box that scrolls by itself,
    // or a fixed one, keeps the wheel from the page: that fails here.
    scroll: async (page, dy) => {
      const moved = await (page as Page).evaluate(`(${WHEEL})(${pointer.x}, ${pointer.y}, ${dy})`);
      if (!moved) throw new Error('the pointer is over something that takes the wheel from the page');
    },
    swipe: () => {
      return Promise.reject(new Error('the report page has nothing to swipe'));
    },
    side: 'after',
    origin: PAGE_ORIGIN,
  };
};

/** A browser's first page, click and scroll load what every later one reuses: setup, not a test's time. */
export async function warm(browser: Browser) {
  const page = await browser.newPage();
  await page.setContent('<button style="margin-bottom:2000px">ready</button>');
  await page.locator('button').click();
  await page.evaluate(`window.scrollBy({ top: 100, behavior: 'instant' })`);
  await page.close();
}

/**
 * Opens the built page in `browser` as `scenario` asks (its window, or a
 * phone's), its pauses made instant. So is the page's smooth scroll, unless `motion` keeps it.
 *
 * @returns the page, the instant moves, and `play`, which plays it all
 */
export async function openScenario(browser: Browser, scenario: Scenario, motion = false) {
  const dir = mkdtempSync(path.join(tmpdir(), 'scenario-'));
  buildPage(dir);
  const context = await browser.newContext({
    viewport: scenario.viewport ?? { width: 402, height: 874 },
    colorScheme: scenario.colorScheme ?? 'light',
    reducedMotion: motion ? 'no-preference' : 'reduce',
  });
  await routePage(context, dir);
  const page = await context.newPage();
  await page.goto(PAGE_ORIGIN + (scenario.path ?? '/'));
  // drawn, so the play is not timed with the page's first frame
  await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
  const gif = instant();
  return {
    page,
    gif,
    play: async () => {
      await scenario.ready?.(page, gif);
      await scenario.play(page, gif);
    },
    close: () => context.close(),
  };
}
