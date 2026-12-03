// Opens a page at a phone's width, takes a 4x screenshot and measures it (ci#250): the items from
// the page itself (measure.ts) and each icon's or label's ink from the screenshot's pixels. The
// pictures this makes are the lint's evidence, so the page is made calm first: animations and
// transitions off, no caret, no focus ring, the pointer parked off the page.

import { readFileSync } from 'node:fs';
import { importFromApp } from '../../lib/app.ts';
import { PIXELS } from '../../lib/pixels.ts';
import { inkBox, scaleBox } from './ink.ts';
import { MEASURE } from './measure.ts';
import type { Item, Screen } from './types.ts';

/** Device pixels for each CSS pixel: ink is read at 4x so a half pixel is two whole ones. */
export const SCALE = 4;
/** CSS pixels cut round an icon's box when reading its ink. */
const MARGIN = 2;

/** A step to reach a state before capturing it. */
export type Step =
  | { click: string }
  | { fill: [string, string] }
  | { press: string }
  | { wait: string }
  | { goto: string };

export type Page = {
  goto: (url: string) => Promise<unknown>;
  click: (s: string) => Promise<void>;
  fill: (s: string, v: string) => Promise<void>;
  keyboard: { press: (k: string) => Promise<void> };
  locator: (s: string) => { waitFor: () => Promise<void> };
  addStyleTag: (o: { content: string }) => Promise<unknown>;
  mouse: { move: (x: number, y: number) => Promise<void> };
  evaluate: <T>(s: string) => Promise<T>;
  screenshot: (o: {
    fullPage: boolean;
    clip: { x: number; y: number; width: number; height: number };
  }) => Promise<Buffer>;
};
export type Browser = {
  newPage: (o: {
    viewport: { width: number; height: number };
    deviceScaleFactor: number;
    colorScheme: 'dark';
  }) => Promise<Page>;
  close: () => Promise<void>;
};

const CALM =
  '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}*:focus{outline:none!important}';

export async function launch(): Promise<Browser> {
  const mod = (await importFromApp('playwright').catch(() => import('playwright'))) as {
    chromium?: { launch: (o?: { executablePath?: string }) => Promise<Browser> };
    default?: { chromium: { launch: (o?: { executablePath?: string }) => Promise<Browser> } };
  };
  const chromium = mod.chromium ?? mod.default?.chromium;
  if (!chromium) throw new Error("playwright has no chromium: install the app's dependencies");
  // A browser the runner already has (the session's pre-installed one) beats the version's own.
  const executablePath = process.env.LAYOUT_LINT_CHROMIUM;
  return chromium.launch(executablePath ? { executablePath } : undefined);
}

/** Runs the steps, then measures the screen. */
export async function capture(
  url: string,
  steps: readonly Step[],
  width = 402,
  height = 874,
  open: () => Promise<Browser> = launch,
  scope?: string,
): Promise<{ screen: Screen; png: Buffer }> {
  const browser = await open();
  try {
    // dark, as every screen is reviewed (claude-rules/CLAUDE.md)
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: SCALE,
      colorScheme: 'dark',
    });
    await page.goto(url);
    for (const s of steps) {
      if ('click' in s) await page.click(s.click);
      else if ('fill' in s) await page.fill(s.fill[0], s.fill[1]);
      else if ('press' in s) await page.keyboard.press(s.press);
      else if ('goto' in s) await page.goto(s.goto);
      else await page.locator(s.wait).waitFor();
    }
    await page.addStyleTag({ content: CALM });
    await page.mouse.move(0, 0);
    const screen = await page.evaluate<Screen>(
      `(window.__lintScope = ${JSON.stringify(scope ?? '')}, ${MEASURE})`,
    );
    // the page as tall as its content: a screen under review is one screen (visual review fails a
    // shot over 2.4 times its width, ci#247), so the lint is pointed at one screen's state
    // not fullPage: that re-lays the page out taller, so a sheet sized in viewport units (85svh)
    // would be drawn differently from where it was measured
    const png = await page.screenshot({
      fullPage: false,
      clip: { x: 0, y: 0, width: screen.width, height: screen.height },
    });
    return { screen: withInk(screen, png), png };
  } finally {
    await browser.close();
  }
}

/** Adds each item's ink, read from the screenshot's own pixels. */
export function withInk(screen: Screen, png: Buffer): Screen {
  const image = PIXELS.read(png);
  const items = screen.items.map((it): Item => {
    const drawn = it as Item & { drawsInk?: boolean; inkInset?: number };
    if (!drawn.drawsInk) return it;
    // a margin round the glyph, so the background is sampled outside it (an icon reaching its corner)
    const m = drawn.inkInset ? 0 : MARGIN;
    const b = it.box;
    const region = scaleBox({ x: b.x - m, y: b.y - m, w: b.w + 2 * m, h: b.h + 2 * m }, SCALE);
    const ink = inkBox(image, region, (drawn.inkInset ?? 0) * SCALE);
    const rest: Partial<typeof drawn> = { ...drawn };
    delete rest.drawsInk;
    delete rest.inkInset;
    return { ...(rest as Item), ink: ink ? scaleBox(ink, 1 / SCALE) : null };
  });
  return { ...screen, items };
}

/** Reads a steps file an agent wrote. */
export function stepsOf(file: string): Step[] {
  const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  if (!Array.isArray(v)) throw new Error(`${file}: expected a list of steps`);
  return v as Step[];
}
