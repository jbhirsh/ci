// One WebKit page for a test file. Opening one costs about 100 ms, more than most tests spend on
// what they check.

import { existsSync } from 'node:fs';
import { webkit } from 'playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll } from 'vitest';

type Viewport = { width: number; height: number };

/**
 * Answers a page's frame callbacks at once, for `addInitScript`. A drawn frame is up to 17 ms away, and
 * a page at rest is the same before it.
 */
export const FRAMES_AT_ONCE = `(() => {
  const { port1, port2 } = new MessageChannel();
  const due = [];
  port1.onmessage = () => due.shift()?.(performance.now());
  window.requestAnimationFrame = (f) => { due.push(f); port2.postMessage(0); return 0; };
})()`;

/**
 * Returns the file's page at `viewport`: a new document, without routes or listeners. All else stays,
 * as a clock or an init script. Call it once, in the file or a `describe`. `framesAtOnce` is for
 * tests needing no real frame.
 */
export function sharedPage(
  viewport: Viewport = { width: 1280, height: 720 },
  { framesAtOnce = false } = {},
): (size?: Viewport) => Promise<Page> {
  let browser: Browser | undefined;
  let page: Page;
  // without WebKit the browser tests are skipped, and the file's other tests still run
  beforeAll(async () => {
    if (!existsSync(webkit.executablePath())) return;
    browser = await webkit.launch();
    page = await browser.newPage({ viewport });
    if (framesAtOnce) await page.addInitScript(FRAMES_AT_ONCE);
  });
  afterAll(() => browser?.close());
  return async (size = viewport) => {
    page.removeAllListeners();
    await page.unrouteAll();
    await page.setViewportSize(size);
    await page.goto('about:blank');
    return page;
  };
}

/** What a test reads of an element. `label` is its `aria-label`, if any, and `x` and `y` its middle. */
export type Found = { text: string; shown: boolean; label: string | null; x: number; y: number };

/** The one Playwright call `found` needs. */
type Evaluates = { evaluate(script: string): Promise<unknown> };

/** Reads `Found` in the page. It is text, as Stryker's marks in a function's source would fail there. */
const READ = `(asked, middle) => {
  const shown = (e) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility === 'visible';
  };
  const [container, inside] = asked.split(':visible');
  const every = [...document.querySelectorAll(container)];
  const within = (e) => (inside.trim() ? [...e.querySelectorAll(':scope ' + inside)] : [e]);
  const all = inside === undefined ? every : every.filter(shown).flatMap(within);
  all[middle]?.scrollIntoView({ block: 'center', behavior: 'instant' });
  return all.map((e) => {
    const r = e.getBoundingClientRect();
    return {
      text: e.textContent,
      shown: shown(e),
      label: e.getAttribute('aria-label'),
      x: r.x + r.width / 2,
      y: r.y + r.height / 2,
    };
  });
}`;

/** `found`, once the element at `middle`, if there is one, is scrolled to the middle of the screen. */
const read = (page: Evaluates, selector: string, middle = -1) =>
  page.evaluate(`(${READ})(${JSON.stringify(selector)}, ${middle})`) as Promise<Found[]>;

/**
 * The elements a CSS selector finds, in order. A locator costs 45 ms on each new document, as
 * Playwright sends its script there. `:visible` may stand once, after a container.
 */
export const found = (page: Evaluates, selector: string): Promise<Found[]> => read(page, selector);

/**
 * A real click on the nth element `found` finds, scrolled into view first. Playwright's own click also
 * waits two drawn frames in case the element moves, so this is for a still page.
 */
export async function tap(
  page: Evaluates & { mouse: { click(x: number, y: number): Promise<void> } },
  selector: string,
  nth = 0,
): Promise<void> {
  const at = (await read(page, selector, nth))[nth] as Found | undefined;
  if (!at?.shown) throw new Error(`nothing to tap: ${selector}, number ${nth + 1}`);
  await page.mouse.click(at.x, at.y);
}
