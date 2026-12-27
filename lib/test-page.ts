// One WebKit page for a test file. Opening one costs about 100 ms, more than most tests spend on
// what they check.

import { existsSync } from 'node:fs';
import { webkit } from 'playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll } from 'vitest';

type Viewport = { width: number; height: number };

/**
 * Returns the file's page at `viewport`, with a new document, no routes and no listeners. Call it at
 * the top level of a file or `describe`.
 *
 * All else stays: storage, cookies, the pointer's place, init scripts and a clock.
 */
export function sharedPage(viewport: Viewport = { width: 1280, height: 720 }): (size?: Viewport) => Promise<Page> {
  let browser: Browser | undefined;
  let page: Page;
  // without WebKit the browser tests are skipped, and the file's other tests still run
  beforeAll(async () => {
    if (!existsSync(webkit.executablePath())) return;
    browser = await webkit.launch();
    page = await browser.newPage({ viewport });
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
