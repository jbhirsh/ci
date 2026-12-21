// visual-run.ts's frozen copy in a real browser: a test's page scrolled down (and a box in it) is
// frozen with where it was scrolled to, and the copy is scrolled back there before it is measured.
// Skipped where WebKit isn't installed (this repo's CI installs it).
import { existsSync } from 'node:fs';
import { webkit } from 'playwright';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FROZEN, RESCROLLED } from './visual-run.ts';

const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

const PAGE = `<!doctype html><body style="margin:0"><div style="height:3000px">
  <div id="box" style="margin-top:900px;height:100px;overflow:auto"><div style="height:600px">inside</div></div>
</div>`;

describe.skipIf(!hasBrowser)('the frozen copy, in a real browser', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await webkit.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('keeps where the page and a box in it were scrolled, and opens there again', async () => {
    const page = await browser.newPage({ viewport: { width: 402, height: 600 } });
    await page.setContent(PAGE);
    await page.evaluate(() => {
      document.getElementById('box')!.scrollTop = 250;
      window.scrollTo(0, 800);
    });
    const { html } = await page.evaluate<{ html: string }>(FROZEN);
    expect(html).toContain('data-lint-scroll="0 800"');
    expect(html).toContain('data-lint-scroll="0 250"');
    // the test's page is left without the marks
    expect(await page.evaluate(() => document.querySelectorAll('[data-lint-scroll]').length)).toBe(
      0,
    );
    const copy = await browser.newPage({ viewport: { width: 402, height: 600 } });
    await copy.setContent(html);
    expect(await copy.evaluate(() => window.scrollY)).toBe(0);
    await copy.evaluate(RESCROLLED);
    expect(
      await copy.evaluate(() => [window.scrollY, document.getElementById('box')!.scrollTop]),
    ).toEqual([800, 250]);
    await page.close();
    await copy.close();
  });

  it('marks nothing on a page at its top', async () => {
    const page = await browser.newPage({ viewport: { width: 402, height: 600 } });
    await page.setContent(PAGE);
    const { html } = await page.evaluate<{ html: string }>(FROZEN);
    expect(html).not.toContain('data-lint-scroll');
    await page.close();
  });
});
