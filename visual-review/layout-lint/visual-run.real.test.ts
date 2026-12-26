// visual-run.ts's frozen copy in a real browser: a scrolled page and box are restored to their
// scroll before measuring. Skipped without WebKit (this repo's CI installs it).
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { axeViolations } from '../axe/axe-check.ts';
import { FROZEN, lintVisualState, RESCROLLED } from './visual-run.ts';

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
    expect(await page.evaluate(() => document.querySelectorAll('[data-lint-scroll]').length)).toBe(0);
    const copy = await browser.newPage({ viewport: { width: 402, height: 600 } });
    await copy.setContent(html);
    expect(await copy.evaluate(() => window.scrollY)).toBe(0);
    await copy.evaluate(RESCROLLED);
    expect(await copy.evaluate(() => [window.scrollY, document.getElementById('box')!.scrollTop])).toEqual([800, 250]);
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

/** A card with far more room above its words than below, and a sticky bar over it or under it. */
const lopsided = (
  bar: number,
) => `<!doctype html><html lang="en"><title>t</title><body style="margin:0;font:16px system-ui;background:#fff;color:#000">
<main style="height:600px;overflow:auto"><h1>Hi</h1><div style="height:380px"></div>
<div style="margin:0 20px;width:200px;background:#eee;border-radius:8px;padding:30px 12px 2px"><p style="margin:0">Words</p><p style="margin:0">More words</p></div>
<div style="height:40px"></div><div style="position:sticky;bottom:0;height:${bar}px;background:#ddd">Bar</div></main>`;

describe.skipIf(!hasBrowser)('a screen the axe scan has been over, in a real browser', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await webkit.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });
  // `restick` as a generated shot's scan asks; a hand-written test's scan leaves bars in the flow
  const lint = async (bar: number, restick = true) => {
    const page = await browser.newPage({ viewport: { width: 1470, height: 600 } });
    await page.setContent(lopsided(bar));
    await axeViolations(page as never, { restick });
    const out = mkdtempSync(path.join(tmpdir(), 'vr-'));
    const found = await lintVisualState(page as never, 'card', out, async () => undefined);
    await page.close();
    return found ?? '';
  };

  it('is judged as shot: what a sticky bar covers stays covered', async () => {
    expect(await lint(200)).not.toContain('padded');
  });

  it("is judged with the bar out of the way after a hand-written test's scan", async () => {
    expect(await lint(200, false)).toContain('padded');
  });

  it('still judges what no bar covers', async () => {
    expect(await lint(20)).toContain('padded');
  });
});
