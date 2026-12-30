// The layout lint's browser tests share one WebKit per file, as a new one for each cost about 500 ms.
// They share one page too, as opening one costs about 100 ms. Each capture loads its own document.

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import axe from 'axe-core';
import { webkit } from 'playwright';
import type { Page as WebPage } from 'playwright';
import { afterAll, beforeAll } from 'vitest';
import { capture, launch, SCALE } from './capture.ts';
import type { Browser, Condition } from './capture.ts';
import type { Step } from './types.ts';
import { FRAMES_AT_ONCE } from '../../lib/test-page.ts';
import { lint } from './rules.ts';
import type { Item, Screen } from './types.ts';

/**
 * One browser and page for a file whose code launches its own, passed in place of `launch`. Its `close`
 * leaves both open, and a "new" page is that one page at the size and scheme asked for.
 */
export function sharedLaunch(): typeof launch {
  return sharedBrowser(1);
}

/**
 * A `capture` `open` over one browser and page for the file. Call it at the top level of a test file or
 * `describe`. One
 * page, so a test awaits each capture before the next.
 */
export function sharedOpen(): () => Promise<Browser> {
  const open = sharedBrowser(SCALE);
  // The first capture starts the ink thread. The first shadow, round corner and icon make WebKit
  // compile what draws them. No test waits for either.
  beforeAll(async () => {
    if (existsSync(webkit.executablePath())) await capture(READY, [], { width: 402, height: 300, open, band: true });
  });
  return open;
}

const READY = `data:text/html,${encodeURIComponent(
  '<button style="border:1px solid;border-radius:8px;box-shadow:0 4px 12px #0004"><svg width="20" height="20"><circle cx="10" cy="10" r="8" fill="none" stroke="red"/></svg>Ready</button>',
)}`;

/** The browser both share, on a page of `deviceScaleFactor`, which stays as the page was opened. */
function sharedBrowser(deviceScaleFactor: number): () => Promise<Browser> {
  let browser: Browser;
  let page: WebPage;
  let now = '';
  // the shared page stands in for a browser: capture's close leaves it open
  const open = (): Promise<Browser> =>
    Promise.resolve({
      newPage: async (options) => {
        const { viewport, colorScheme } = options;
        // the last capture's request listeners
        page.removeAllListeners();
        // each call waits on the browser, and most captures ask for what the last one had
        const asked = JSON.stringify([viewport, colorScheme]);
        if (asked !== now) {
          await page.setViewportSize(viewport);
          await page.emulateMedia({ colorScheme });
          now = asked;
        }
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

/**
 * The page with each document put in one lasting window, which is sent axe once. Its 1.5 MB take a page
 * longer to load than a small capture does. A window keeps its axe when its content is replaced.
 */
function axeOnce(open: () => Promise<Browser>): () => Promise<Browser> {
  // the first scan compiles axe, which the tests' scans reuse
  beforeAll(async () => {
    if (!existsSync(webkit.executablePath())) return;
    const viewport = { width: 402, height: 300 };
    const page = await (await open()).newPage({ viewport, deviceScaleFactor: SCALE, colorScheme: 'dark' });
    await page.evaluate(`${axe.source};\nwindow.axe.run(document).then(() => true)`);
  });
  return async () => {
    const browser = await open();
    return {
      ...browser,
      newPage: async (options) => {
        const page = (await browser.newPage(options)) as unknown as WebPage;
        return new Proxy(page, {
          get(target, name) {
            if (name === 'goto') return (url: string) => target.setContent(readFileSync(fileURLToPath(url), 'utf8'));
            if (name === 'evaluate')
              return (script: string) =>
                target.evaluate(script.startsWith(axe.source) ? script.slice(axe.source.length) : script);
            const value: unknown = Reflect.get(target, name);
            return typeof value === 'function' ? (value.bind(target) as unknown) : value;
          },
        }) as unknown as Awaited<ReturnType<Browser['newPage']>>;
      },
    };
  };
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
   * Takes the picture and reads its ink, a third of a small capture's time. Without it, whatever asks
   * for ink fails the test. `oneRule` judges a rule that never does.
   */
  ink?: boolean;
  /**
   * The page has to fit the screen. A short screen draws faster, but nothing is found below it. This
   * fails a test whose piece is there.
   */
  fits?: boolean;
};

/** `capture` through `sharedOpen`, reading only the inked rows. `axeInWindow` is for a file that scans every page. */
export function sharedCapture({ axeInWindow = false } = {}): (
  url: string,
  options?: Read,
) => ReturnType<typeof capture> {
  const shared = sharedOpen();
  const open = axeInWindow ? axeOnce(shared) : shared;
  return async (
    url,
    { steps = [], width = 402, height = 874, axe = false, scope, condition, ink = false, fits = false } = {},
  ) => {
    const got = await capture(url, steps, {
      width,
      height,
      open,
      scope,
      band: true,
      keep: false,
      condition,
      scheme: 'dark',
      axe,
      picture: ink,
    });
    if (!ink) got.screen.items = got.screen.items.map(withoutInk);
    if (fits && (got.pageHeight ?? 0) > height)
      throw new Error(`the page is ${got.pageHeight}px tall, more than the ${height}px screen this test gives it`);
    return got;
  };
}

/** The rules that read ink. */
const READS_INK = new Set(['centred', 'aligned', 'padded', 'overlapping']);

/** Whether a test of this rule needs `ink: true`. */
export const readsInk = (rule: string) => READS_INK.has(rule);

/** What `lint` finds by one rule that reads no ink, on a screen captured without it. */
export function oneRule(screen: Screen, rule: string) {
  if (readsInk(rule)) throw new Error(`${rule} reads ink, so its capture needs \`ink: true\``);
  // the other rules run too: they find no ink, and what they say is dropped
  const items = screen.items.map(
    (i) =>
      Object.defineProperties(
        {},
        { ...Object.getOwnPropertyDescriptors(i), ink: { value: undefined, enumerable: true } },
      ) as Item,
  );
  return lint({ ...screen, items }).filter((f) => f.rule === rule);
}

/** An item as `withInk` leaves it, but its ink was never read, so asking for it throws. */
function withoutInk(item: Item): Item {
  const { drawsInk, ...rest } = item as Item & { drawsInk?: boolean; inkInset?: number; faint?: boolean };
  delete rest.inkInset;
  delete rest.faint;
  if (!drawsInk) return rest;
  return Object.defineProperty(rest, 'ink', {
    enumerable: true,
    get: () => {
      throw new Error('this test reads ink, so its capture needs `ink: true`');
    },
  });
}
