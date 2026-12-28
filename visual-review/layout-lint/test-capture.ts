// The layout lint's browser tests share one WebKit per file, as a new one for each cost about 500 ms.
// They share one page too, as opening one costs about 100 ms. Each capture loads its own document.

import { existsSync } from 'node:fs';
import { webkit } from 'playwright';
import type { Page as WebPage } from 'playwright';
import { afterAll, beforeAll } from 'vitest';
import { capture, launch, SCALE } from './capture.ts';
import type { Browser, Condition, Step } from './capture.ts';
import { FRAMES_AT_ONCE } from '../../lib/test-page.ts';

/**
 * One browser and page for a file whose code launches its own, passed in place of `launch`. Its `close`
 * leaves both open, and a "new" page is that one page at the size and scheme asked for.
 */
export function sharedLaunch(): typeof launch {
  return sharedBrowser(1) as unknown as typeof launch;
}

/**
 * A `capture` `open` over one browser and page for the file. Call it at the top level of a test file or
 * `describe`. One
 * page, so a test awaits each capture before the next.
 */
export function sharedOpen(): () => Promise<Browser> {
  const open = sharedBrowser(SCALE);
  // the first capture starts the ink thread: not the first test's time
  beforeAll(async () => {
    if (existsSync(webkit.executablePath()))
      await capture('data:text/html,<p>ready</p>', [], 402, 300, open, undefined, true);
  });
  return open;
}

/** The browser both share, on a page of `deviceScaleFactor`, which stays as the page was opened. */
function sharedBrowser(deviceScaleFactor: number): () => Promise<Browser> {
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
      deviceScaleFactor,
      colorScheme: 'dark',
    })) as unknown as WebPage;
    await page.addInitScript(FRAMES_AT_ONCE);
  });
  afterAll(() => browser?.close());
  return open;
}

/** What a test may ask of a shared capture, past the page's address. */
export type Read = {
  steps?: readonly Step[];
  width?: number;
  height?: number;
  /** runs the axe scan, which takes as long as the rest of a small capture */
  axe?: boolean;
  scope?: string;
  condition?: Condition;
  /**
   * The page has to fit the screen. A short screen draws faster, but nothing is found below it. This
   * fails a test whose piece is there.
   */
  fits?: boolean;
};

/** `capture` through `sharedOpen`, reading only the inked rows. */
export function sharedCapture(): (url: string, options?: Read) => ReturnType<typeof capture> {
  const open = sharedOpen();
  return async (url, { steps = [], width = 402, height = 874, axe = false, scope, condition, fits = false } = {}) => {
    const got = await capture(url, steps, width, height, open, scope, true, undefined, false, condition, 'dark', axe);
    if (fits && (got.pageHeight ?? 0) > height)
      throw new Error(`the page is ${got.pageHeight}px tall, more than the ${height}px screen this test gives it`);
    return got;
  };
}
