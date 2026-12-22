// What an animation ends by fading out stays out of the calmed page, in a real WebKit page.
import { existsSync } from 'node:fs';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { CALM, MARK_GONE } from './capture.ts';

const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

describe.skipIf(!hasBrowser)('the calmed page, in a real browser', () => {
  it('hides what fades out, and nothing that stays, loops or only fades in', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(
        `<style>
          @keyframes out { to { opacity: 0 } } @keyframes in { from { opacity: 0 } to { opacity: 1 } }
          .gone { animation: out 2s forwards } .both { animation: out 2s both } .back { animation: out 2s }
          .loop { animation: out 2s infinite forwards } .arrive { animation: in 2s forwards }
          .ripple::after { content: ''; animation: out 2s forwards } .later { animation: out 1s 60s forwards }
          .reversed { animation: out 2s reverse forwards } .fadedIn { animation: in 2s reverse forwards }
          .there { animation: out 2s 2 alternate forwards } .stagger { animation: out 2s .1s forwards }
        </style>
        <p class="gone">a</p><p class="both">b</p><p class="back">c</p><p class="loop">d</p><p class="arrive">e</p>
        <p class="ripple">f</p><p class="later">g</p><p class="reversed">h</p><p class="fadedIn">i</p>
        <p class="there">j</p><p class="stagger">k</p><div class="gone"><p style="visibility:visible">l</p></div>`,
      );
      await page.evaluate(MARK_GONE);
      await page.addStyleTag({ content: CALM });
      const shown = await page.evaluate<string[]>(
        `[...document.querySelectorAll('p')].map((p) => getComputedStyle(p).visibility)`,
      );
      // f to h stay: a pseudo-element's fade, a fade still a minute off, one played backwards; i ends
      // faded, j fades and comes back, k fades after a short stagger, l is held hidden inside a faded box
      expect(shown).toEqual(
        'hidden hidden visible visible visible visible visible visible hidden visible hidden hidden'.split(' '),
      );
    } finally {
      await browser.close();
    }
  });
});
