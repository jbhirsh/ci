// show-test.ts played in real WebKit against the page page.ts builds, its
// pauses and moves made instant (test-play.ts), and where it starts on a page
// that only says what it was asked.

import { webkit } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openScenario, runs } from '../test-play.ts';
import scenario from './show-test.ts';
import type { Browser, Page } from 'playwright';
import type { Helpers } from '../../../gif/cli.ts';

describe('show-test, before it plays', () => {
  it('waits for the slower test in Needs attention, then starts beside the card', async () => {
    const moves: string[] = [];
    const page = {
      locator: (selector: string) => ({
        waitFor: async () => {
          moves.push(`wait ${selector}`);
        },
      }),
    } as unknown as Page;
    const gif = {
      glide: async (_page: Page, where: { x: number; y: number }) => {
        moves.push(`glide ${where.x},${where.y}`);
        return where;
      },
    } as unknown as Helpers;
    await scenario.ready?.(page, gif);
    expect(moves).toEqual(['wait #attention [data-go^="test:"]', 'glide 200,160']);
  });
});

describe.skipIf(!runs)('show-test, in WebKit', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await webkit.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('opens the tree down to the slower test and brings its row into view', async () => {
    const { page, play, close } = await openScenario(browser, scenario);
    const row = page.locator('#tree [data-ti]', {
      hasText: 'plays the scenario against the routed page',
    });
    expect(await row.count()).toBe(0);
    await play();
    await row.waitFor();
    for (const id of ['gif/', 'gif/cli.test.ts', 'gif/cli.test.ts › recordSide']) {
      expect(await page.locator(`#tree [data-id="${id}"]`).getAttribute('aria-expanded')).toBe(
        'true',
      );
    }
    // Once the page's smooth scroll has brought the row on screen.
    await row.evaluate(
      (el) =>
        new Promise<void>((done) => {
          const seen = new IntersectionObserver(
            (entries) => {
              if (entries.some((e) => e.intersectionRatio === 1)) {
                seen.disconnect();
                done();
              }
            },
            { threshold: 1 },
          );
          seen.observe(el);
        }),
    );
    await close();
  });
});
