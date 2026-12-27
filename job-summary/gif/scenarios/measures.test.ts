// measures.ts and measures-wide.ts in real WebKit, instant pauses
// (test-play.ts), and moves on a stub page.

import { webkit } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openScenario, runs, warm } from '../test-play.ts';
import wide from './measures-wide.ts';
import phone, { wheelStop, wheelTurn } from './measures.ts';
import type { Browser, Page } from 'playwright';
import type { Helpers } from '../../../gif/cli.ts';

describe('wheelStop', () => {
  it('moves by the turn, to the pixel, held between the top and the furthest the page scrolls', () => {
    expect(wheelStop(100, 50, 2000, 800)).toBe(150);
    expect(wheelStop(100, 50.6, 2000, 800)).toBe(151);
    expect(wheelStop(10, -50, 2000, 800)).toBe(0);
    expect(wheelStop(1150, 100, 2000, 800)).toBe(1200);
    expect(wheelStop(0, 50, 600, 800)).toBe(0);
  });
});

describe('wheelTurn', () => {
  it('turns nothing for a box in the window, or its top to the margin when asked', () => {
    expect(wheelTurn({ y: 100, height: 20 }, 874, false)).toBe(0);
    expect(wheelTurn({ y: 100, height: 20 }, 874, true)).toBe(84);
  });

  it('brings a box above the window to its top, and one below to its bottom', () => {
    expect(wheelTurn({ y: -50.4, height: 20 }, 874, false)).toBe(-66);
    expect(wheelTurn({ y: 850, height: 20 }, 874, false)).toBe(12);
    // At the margin is not above it: one too tall for the window goes by its bottom.
    expect(wheelTurn({ y: 16, height: 900 }, 874, false)).toBe(58);
  });

  it('turns a whole pixel, but not for less than one', () => {
    expect(wheelTurn({ y: 15, height: 20 }, 874, false)).toBe(-1);
    expect(wheelTurn({ y: 15.4, height: 20 }, 874, false)).toBe(0);
    expect(wheelTurn({ y: 100, height: 20 }, 874, false)).toBe(0);
  });
});

/** A part of the page, as the fake page places it. */
type Box = { x: number; y: number; width: number; height: number };

/** A stub page: boxes by selector and text, window and scroll, recording moves in order. */
function fakePage(boxes: Record<string, Box | null>, viewport: { height: number } | null) {
  const moves: string[] = [];
  const at = (where: { x: number; y: number } | { key: string }) =>
    'key' in where ? where.key : `${where.x},${where.y}`;
  const page = {
    locator: (selector: string, options?: { hasText?: string }) => {
      const key = options?.hasText ? `${selector} "${options.hasText}"` : selector;
      return {
        key,
        boundingBox: async () => (key in boxes ? boxes[key] : { x: 100, y: 100, width: 200, height: 20 }),
        waitFor: async () => {
          moves.push(`wait ${key}`);
        },
        toString: () => `locator(${key})`,
      };
    },
    viewportSize: () => viewport && { width: 402, ...viewport },
    evaluate: async () => [1000, 5000, 874],
    waitForFunction: async (expression: string) => {
      moves.push(`until ${expression}`);
    },
  } as unknown as Page;
  const gif = {
    hold: async () => {},
    glide: async (_page: Page, where: { x: number; y: number }) => {
      moves.push(`glide ${at(where)}`);
      return where;
    },
    click: async (_page: Page, target: { key: string }) => {
      moves.push(`click ${at(target)}`);
      return { x: 0, y: 0 };
    },
    scroll: async (_page: Page, dy: number) => {
      moves.push(`scroll ${dy}`);
    },
  } as unknown as Helpers;
  return { page, gif, moves };
}

describe('measures, on a page that answers as told', () => {
  const GAMES = '#measures-card button.sum[data-op="games"]';
  const COLD = '#measures-card .mswitch button[data-mode="cold"]';
  const ROW = '#measures .wrow';

  it('brings the card to the top, then clicks each part, turning only for one out of view', async () => {
    const { page, gif, moves } = fakePage(
      { [`${ROW} "Games.bgg"`]: { x: 0, y: 900, width: 402, height: 40 } },
      { height: 874 },
    );
    await phone.ready?.(page, gif);
    await phone.play(page, gif);
    expect(moves).toEqual([
      `wait ${GAMES}`,
      'glide 200,120',
      'glide 200,500',
      // The card, in the window already, still goes up to its top.
      'scroll 84',
      'until Math.abs(window.scrollY - 1084) < 1',
      `click ${GAMES}`,
      // Its row, below the window, up to its bottom.
      'scroll 82',
      'until Math.abs(window.scrollY - 1082) < 1',
      `click ${ROW} "Games.bgg"`,
      `click ${COLD}`,
      `click ${ROW} "Opening the database"`,
    ]);
  });

  it('takes a window with no size as none high, and stops at a target with no box', async () => {
    const low = fakePage({}, null);
    await phone.play(low.page, low.gif);
    // Every part is below a window of no height: each turns to it.
    expect(low.moves.filter((m) => m.startsWith('scroll'))).toEqual(['scroll 84', ...Array(6).fill('scroll 136')]);
    const gone = fakePage({ '#measures-card': null }, { height: 874 });
    await expect(phone.play(gone.page, gone.gif)).rejects.toThrow('measures: locator(#measures-card) has no box');
  });
});

describe.skipIf(!runs)('measures, in WebKit', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await webkit.launch();
    await warm(browser);
    // the report's first load and first click cost more than later ones too
    const first = await openScenario(browser, phone);
    await first.page.locator('#measures-card button.sum[data-op="games"]').click();
    await first.close();
  });
  afterAll(async () => {
    await browser?.close();
  });

  describe.each([
    ['measures.ts', phone],
    ['measures-wide.ts', wide],
  ])('%s', (_, scenario) => {
    let opened: Awaited<ReturnType<typeof openScenario>>;
    // Loading the report is setup: the test is the play on it.
    beforeAll(async () => {
      opened = await openScenario(browser, scenario);
    });
    afterAll(async () => {
      await opened?.close();
    });

    it('opens games, picks Games.bgg, then the cold start and its database row', async () => {
      const { page, play } = opened;
      // Never scrolls sideways, open or closed: notes hold long URLs.
      const sideways = () =>
        page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(await sideways()).toBe(0);
      await play();
      expect(await sideways()).toBe(0);
      const lane = page.locator('#measures-card button.sum[data-op="games"]');
      expect(await lane.getAttribute('aria-expanded')).toBe('true');
      const cold = page.locator('#measures-card .mswitch button[data-mode="cold"]');
      expect(await cold.getAttribute('aria-selected')).toBe('true');
      const db = page.locator('#measures .wrow', { hasText: 'Opening the database' });
      expect(await db.getAttribute('aria-expanded')).toBe('true');
      // Its details, just after its row, are what the scenario ends on.
      const detail = page.locator('#measures .wrow.sel + .detail');
      expect(await detail.textContent()).toContain('db-open;dur=249');
      const box = await detail.boundingBox();
      const window = page.viewportSize();
      expect(box && window && box.y >= 0 && box.y + box.height <= window.height).toBe(true);
    });
  });
});
