// show-test.ts in real WebKit against page.ts's page, instant pauses
// (test-play.ts), and on a stub page.

import { webkit } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openScenario, runs, warm } from '../test-play.ts';
import scenario from './show-test.ts';
import type { Browser, Page } from 'playwright';
import type { Helpers } from '../../../gif/cli.ts';

describe('show-test, before it plays', () => {
  it('waits for the slower test in Needs attention, then starts beside the card', async () => {
    const moves: string[] = [];
    const page = {
      locator: (selector: string) => ({
        waitFor: () => {
          moves.push(`wait ${selector}`);

          return Promise.resolve();
        },
      }),
    } as unknown as Page;
    const gif = {
      glide: (_page: Page, where: { x: number; y: number }) => {
        moves.push(`glide ${where.x},${where.y}`);
        return Promise.resolve(where);
      },
    } as unknown as Helpers;
    await scenario.ready?.(page, gif);
    expect(moves).toEqual(['wait #attention [data-go^="test:"]', 'glide 200,160']);
  });
});

describe.skipIf(!runs)('show-test, in WebKit', () => {
  let browser: Browser;
  let opened: Awaited<ReturnType<typeof openScenario>>;
  beforeAll(async () => {
    browser = await webkit.launch();
    await warm(browser);
    // Loading the report is setup, as in measures.integration.test.ts: the test is the play on it.
    opened = await openScenario(browser, scenario, true);
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('opens the tree down to the slower test and brings its row into view', async () => {
    const { page, play } = opened;
    const row = page.locator('#tree [data-ti]', {
      hasText: 'plays the scenario against the routed page',
    });
    expect(await row.count()).toBe(0);
    await play();
    await row.waitFor();
    for (const id of ['gif/', 'gif/cli.test.ts', 'gif/cli.test.ts › recordSide']) {
      expect(await page.locator(`#tree [data-id="${id}"]`).getAttribute('aria-expanded')).toBe('true');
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
  });
});
