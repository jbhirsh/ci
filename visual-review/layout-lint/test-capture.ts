// The layout lint's browser tests share one WebKit and one page per file. A new one for each capture
// cost about 500 ms. Each capture still loads its own document.

import { existsSync } from 'node:fs';
import { webkit } from 'playwright';
import type { Page as WebPage } from 'playwright';
import { afterAll, beforeAll } from 'vitest';
import { capture, launch, SCALE } from './capture.ts';
import type { Browser, Step } from './capture.ts';

/**
 * A `capture` `open` over one browser and page for the file. Call it at the top level of a test file or
 * `describe`. One
 * page, so a test awaits each capture before the next.
 */
export function sharedOpen(): () => Promise<Browser> {
  let browser: Browser;
  let page: WebPage;
  // the shared page stands in for a browser: capture's close leaves it open
  const open = async (): Promise<Browser> => ({
    newPage: async (options) => {
      const { viewport, colorScheme } = options;
      // the last capture's request listeners
      page.removeAllListeners();
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme });
      return page as unknown as Awaited<ReturnType<Browser['newPage']>>;
    },
    close: async () => {},
  });
  // without WebKit the browser tests are skipped, and the file's other tests still run
  beforeAll(async () => {
    if (!existsSync(webkit.executablePath())) return;
    browser = await launch();
    page = (await browser.newPage({
      viewport: { width: 402, height: 874 },
      deviceScaleFactor: SCALE,
      colorScheme: 'dark',
    })) as unknown as WebPage;
    // the first capture starts the ink thread: not the first test's time
    await capture('data:text/html,<p>ready</p>', [], 402, 874, open);
  });
  afterAll(() => browser?.close());
  return open;
}

/**
 * `capture` through `sharedOpen`, reading only the inked rows. The axe scan is off unless a test asks:
 * it takes as long as the rest of a small capture.
 */
export function sharedCapture(): (
  url: string,
  options?: { steps?: readonly Step[]; width?: number; height?: number; axe?: boolean },
) => ReturnType<typeof capture> {
  const open = sharedOpen();
  const read = (url: string, { steps = [] as readonly Step[], width = 402, height = 874, axe = false } = {}) =>
    capture(url, steps, width, height, open, undefined, true, undefined, false, undefined, 'dark', axe);
  return read;
}
