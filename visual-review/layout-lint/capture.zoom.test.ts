// The 200% text condition grows fields and boxes with the words in them, in a real WebKit page.
import { existsSync } from 'node:fs';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { STRESS } from './capture.ts';

const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

describe.skipIf(!hasBrowser)('text at 200%, in a real browser', () => {
  it('doubles fields and boxes with no text of their own, so one sized in em grows', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(
        '<p style="font-size:14px">Score</p><label style="font-size:16px;display:block;width:5em"></label><input style="font-size:16px" value="0"><textarea style="font-size:12px"></textarea><select style="font-size:15px"><option>one</option></select>',
      );
      await page.evaluate(STRESS['text at 200%']);
      const sizes = await page.evaluate<string[]>(
        `['p', 'label', 'input', 'textarea', 'select'].map((s) => getComputedStyle(document.querySelector(s)).fontSize)`,
      );
      expect(sizes).toEqual(['28px', '32px', '32px', '24px', '30px']);
    } finally {
      await browser.close();
    }
  });

  it('leaves an icon its size, and still grows a button that holds one', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(
        '<span style="font-size:18px;display:inline-block;width:18px;overflow:hidden"><svg width="1em" height="1em"></svg></span><button style="font-size:20px"><svg width="1em" height="1em"></svg></button>',
      );
      await page.evaluate(STRESS['text at 200%']);
      const sizes = await page.evaluate<string[]>(
        `['span', 'span svg', 'button', 'button svg'].map((s) => getComputedStyle(document.querySelector(s)).fontSize)`,
      );
      expect(sizes).toEqual(['18px', '18px', '40px', '40px']);
    } finally {
      await browser.close();
    }
  });
});
