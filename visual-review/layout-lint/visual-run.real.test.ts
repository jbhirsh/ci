// visual-run.ts's frozen copy in a real browser: a scrolled page and box are restored to their
// scroll before measuring. Skipped without WebKit (this repo's CI installs it).
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { axeViolations } from '../axe/axe-check.ts';
import { capture } from './capture.ts';
import type { Browser as LintBrowser } from './capture.ts';
import { lintState } from './state.ts';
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
  position = 'sticky',
) => `<!doctype html><html lang="en"><title>t</title><body style="margin:0;font:16px system-ui;background:#fff;color:#000">
<main style="height:240px;overflow:auto"><h1>Hi</h1><div style="height:20px"></div>
<div style="margin:0 20px;width:200px;background:#eee;border-radius:8px;padding:30px 12px 2px"><p style="margin:0">Words</p><p style="margin:0">More words</p></div>
<div style="height:40px"></div><div id="bar" style="position:${position};bottom:0;height:${bar}px;background:#ddd">Bar</div></main>`;

describe.skipIf(!hasBrowser)('a screen the axe scan has been over, in a real browser', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await webkit.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });
  // the lint's pictures come from this file's browser: starting one each took as long as the lint
  const shared = async () => {
    const pages: Awaited<ReturnType<Browser['newPage']>>[] = [];
    return {
      newPage: async (options: Parameters<Browser['newPage']>[0]) => {
        const page = await browser.newPage(options);
        pages.push(page);
        return page;
      },
      close: async () => {
        for (const page of pages) await page.close();
      },
    } as unknown as LintBrowser;
  };
  const linting = (input: Parameters<typeof lintState>[0]) =>
    lintState(input, (...args: Parameters<typeof capture>) => {
      args[4] = shared;
      return capture(...args);
    });
  // the screen under test is just past a phone's width, so it gets no harder conditions. It is no
  // wider, as the lint pictures it at 4x. Cases share it: opening one takes a fifth of a test's time.
  let screen: Awaited<ReturnType<Browser['newPage']>>;
  const lint = async (bar: number, position?: string) => {
    await screen.setContent(lopsided(bar, position));
    const out = mkdtempSync(path.join(tmpdir(), 'vr-'));
    const found = await lintVisualState(screen as never, 'card', out, async () => undefined, linting);
    return found ?? '';
  };
  // a browser's first lint also loads what every later one reuses
  beforeAll(async () => {
    screen = await browser.newPage({ viewport: { width: 501, height: 240 } });
    await lint(20);
  });

  // the scan and the lint each take most of a test's time, so each is tried on its own.
  // the scan leaves the bar as the lint's cases below set it
  it.each([
    ['puts a sticky bar back for a generated shot', true, 'sticky'],
    ["leaves it in the flow after a hand-written test's scan", false, 'static'],
  ])('%s', async (_, restick, position) => {
    const page = await browser.newPage({ viewport: { width: 501, height: 240 } });
    await page.setContent(lopsided(200));
    await axeViolations(page as never, { restick });
    expect(await page.evaluate(() => getComputedStyle(document.getElementById('bar')!).position)).toBe(position);
    await page.close();
  });

  it('is judged as shot: what a sticky bar covers stays covered', async () => {
    expect(await lint(200)).not.toContain('padded');
  });

  it('is judged with the bar out of the way once it sits in the flow', async () => {
    expect(await lint(200, 'static')).toContain('padded');
  });

  it('still judges what no bar covers', async () => {
    expect(await lint(20)).toContain('padded');
  });
});
