// The report page's "Needs attention" card: tapping the slower test's "Show ↓"
// opens the tree and scrolls to it. The first of this repo's scenarios
// (ci#176); the GIF self-test needs at least one.

import type { Scenario } from '../../../gif/cli.ts';

/** The slower test's item in Needs attention. */
const SLOWER_TEST = '#attention [data-go^="test:"]';

export default {
  path: '/',
  ready: async (page, gif) => {
    await page.locator(SLOWER_TEST).waitFor();
    // Start beside the card, off its items.
    await gif.glide(page, { x: 200, y: 160 });
  },
  play: async (page, gif) => {
    await page.waitForTimeout(1000);
    await gif.click(page, page.locator(SLOWER_TEST).locator('.go'));
    // Held while the page glides to the row, then off it, into the margin.
    await page.waitForTimeout(1000);
    await gif.glide(page, { x: 390, y: 600 });
    await page.waitForTimeout(2000);
  },
} satisfies Scenario;
