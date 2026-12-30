// measures.ts and measures-wide.ts in real WebKit, instant pauses (test-play.ts).

import { webkit } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openScenario, runs, warm } from '../test-play.ts';
import wide from './measures-wide.ts';
import phone, { PARTS } from './measures.ts';
import type { Browser } from 'playwright';
import { fakePage } from './test-measures.ts';

describe('measures, on a page that answers as told', () => {
  it('takes a window with no size as none high, and stops at a target with no box', async () => {
    const low = fakePage({}, null);
    await phone.play(low.page, low.gif);
    // Every part is below a window of no height: each turns to it.
    expect(low.moves.filter((m) => m.startsWith('scroll'))).toEqual([
      'scroll 84',
      ...Array<string>(6).fill('scroll 136'),
    ]);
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

    /** What the page shows, read in one go. `detail` is the text just after the chosen row. */
    const shown = () =>
      opened.page.evaluate(`(() => {
        const is = (selector, attribute) => document.querySelector(selector).getAttribute(attribute) === 'true';
        const row = (name) => [...document.querySelectorAll('#measures .wrow')].find((r) => r.textContent.includes(name));
        const detail = document.querySelector('#measures .wrow.sel + .detail');
        const box = detail?.getBoundingClientRect();
        const root = document.documentElement;
        return {
          lane: is('#measures-card button.sum[data-op="games"]', 'aria-expanded'),
          cold: is('#measures-card .mswitch button[data-mode="cold"]', 'aria-selected'),
          bgg: row('Games.bgg')?.getAttribute('aria-expanded') === 'true',
          database: row('Opening the database')?.getAttribute('aria-expanded') === 'true',
          detail: detail && detail.textContent,
          inWindow: !!box && box.top >= 0 && box.bottom <= window.innerHeight,
          // never scrolls sideways, open or closed: notes hold long URLs
          sideways: root.scrollWidth - root.clientWidth,
        };
      })()`);
    const before = {
      lane: false,
      cold: false,
      bgg: false,
      database: false,
      detail: null,
      inWindow: false,
      sideways: 0,
    };
    const lane = { ...before, lane: true };
    const picked = { ...lane, bgg: true, detail: expect.stringContaining('Games.bgg') as unknown, inWindow: true };
    // the picked row stays picked in the other start, wherever its details are then
    const cold = { ...picked, cold: true, inWindow: expect.any(Boolean) as unknown };
    const after: Record<string, object> = {
      'opens games': lane,
      'picks Games.bgg': picked,
      'shows the cold start': cold,
      // its details are what the scenario ends on
      'picks its database row': {
        ...lane,
        cold: true,
        database: true,
        detail: expect.stringContaining('db-open;dur=249') as unknown,
        inWindow: true,
      },
    };

    // in order, on one page: each part starts where the one before it ended. A test run alone plays
    // the parts before its own first
    let played = 0;
    it.each(PARTS.map(({ does }, n) => [does, n] as const))('%s', async (does, n) => {
      const { page, gif } = opened;
      if (played === 0) {
        expect(await shown()).toEqual(before);
        await scenario.ready(page, gif);
      }
      while (played <= n) await PARTS[played++].play(page, gif);
      expect(await shown()).toEqual(after[does]);
    });
  });
});
