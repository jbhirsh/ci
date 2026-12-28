// The report's "Where the time went" card (ci#151), on a phone in light. It
// opens the games lane, then picks `Games.bgg`, Cold start and "Opening the
// database". Each step is held for viewers.

import type { Locator, Page } from 'playwright';
import type { Helpers, Scenario } from '../../../gif/cli.ts';

/** The games request's lane. */
const GAMES = '#measures-card button.sum[data-op="games"]';
/** The card's Cold start tab. */
const COLD = '#measures-card .mswitch button[data-mode="cold"]';
/** A part's row in the opened lane, by its name. */
const row = (page: Page, name: string) => page.locator('#measures .wrow', { hasText: name });

/** How far from the window's edges a target is brought, in CSS pixels. */
export const MARGIN = 16;

/** Where the wheel stops: `dy` from `scrollY`, clamped to the page's scroll range. */
export function wheelStop(scrollY: number, dy: number, scrollHeight: number, innerHeight: number) {
  return Math.round(Math.max(Math.min(scrollY + dy, scrollHeight - innerHeight), 0));
}

/**
 * The whole-pixel wheel turn bringing a box into a `height` window, MARGIN from the edge (`top` forces the top). 0
 * if within a pixel or visible.
 */
export function wheelTurn(box: { y: number; height: number }, height: number, top: boolean) {
  let dy = 0;
  if (top || box.y < MARGIN) dy = box.y - MARGIN;
  else if (box.y + box.height > height - MARGIN) dy = box.y + box.height - (height - MARGIN);
  return Math.abs(dy) < 1 ? 0 : Math.round(dy);
}

/**
 * Scrolls `target` into the window, as far as wheelTurn says, with the wheel
 * as a person would. Returns once the page is where the wheel took it: the
 * next glide aims at where the target is then.
 */
async function bring(page: Page, gif: Helpers, target: Locator, { top = false } = {}) {
  const box = await target.boundingBox();
  if (!box) throw new Error(`measures: ${target.toString()} has no box`);
  const { height } = page.viewportSize() ?? { height: 0 };
  const turn = wheelTurn(box, height, top);
  if (!turn) return;
  // Computed here. The page gets text, never a function's source, which
  // Stryker instruments with helpers the page lacks (CLAUDE.md).
  const [scrollY, scrollHeight, innerHeight] = (await page.evaluate(
    '[window.scrollY, document.documentElement.scrollHeight, window.innerHeight]',
  )) as [number, number, number];
  const to = wheelStop(scrollY, turn, scrollHeight, innerHeight);
  await gif.scroll(page, turn);
  await page.waitForFunction(`Math.abs(window.scrollY - ${to}) < 1`);
}

/** Glides to `target`, brought into view first, and clicks it. */
async function pick(page: Page, gif: Helpers, target: Locator) {
  await bring(page, gif, target);
  await gif.click(page, target);
}

/** What the scenario does, a part at a time. measures.integration.test.ts plays each part and looks at the page after it. */
export const PARTS: { does: string; play: Scenario['play'] }[] = [
  {
    does: 'opens games',
    play: async (page, gif) => {
      await gif.hold(800);
      // Over the card, then the card brought up to the window's top.
      await gif.glide(page, { x: 200, y: 500 });
      await bring(page, gif, page.locator('#measures-card'), { top: true });
      await gif.hold(600);
      await pick(page, gif, page.locator(GAMES));
      await gif.hold(1400);
    },
  },
  {
    does: 'picks Games.bgg',
    play: async (page, gif) => {
      await pick(page, gif, row(page, 'Games.bgg'));
      await bring(page, gif, page.locator('#measures .detail'));
      await gif.hold(2200);
    },
  },
  {
    does: 'shows the cold start',
    play: async (page, gif) => {
      await pick(page, gif, page.locator(COLD));
      await gif.hold(1400);
    },
  },
  {
    does: 'picks its database row',
    play: async (page, gif) => {
      await pick(page, gif, row(page, 'Opening the database'));
      await bring(page, gif, page.locator('#measures .detail'));
      await gif.hold(2600);
    },
  },
];

export default {
  path: '/',
  viewport: { width: 402, height: 874 },
  colorScheme: 'light',
  ready: async (page, gif) => {
    await page.locator(GAMES).waitFor();
    // Start in the page's margin, beside Needs attention.
    await gif.glide(page, { x: 200, y: 120 });
  },
  play: async (page, gif) => {
    for (const { play } of PARTS) await play(page, gif);
  },
} satisfies Scenario;
