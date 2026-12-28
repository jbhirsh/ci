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
