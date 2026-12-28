// visual-run.ts's frozen copy in a real browser: a scrolled page and box are restored to their
// scroll before measuring. Skipped without WebKit (this repo's CI installs it).
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { beforeAll, describe, expect, it } from 'vitest';
import { axeViolations } from '../axe/axe-check.ts';
import { capture } from './capture.ts';
import { lintState } from './state.ts';
import { sharedOpen } from './test-capture.ts';
import { sharedPage } from '../../lib/test-page.ts';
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
  const fresh = sharedPage({ width: 402, height: 600 });

  it('keeps where the page and a box in it were scrolled, and opens there again', async () => {
    const page = await fresh();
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
    const copy = await fresh();
    await copy.setContent(html);
    expect(await copy.evaluate(() => window.scrollY)).toBe(0);
    await copy.evaluate(RESCROLLED);
    expect(await copy.evaluate(() => [window.scrollY, document.getElementById('box')!.scrollTop])).toEqual([800, 250]);
  });

  it('marks nothing on a page at its top', async () => {
    const page = await fresh();
    await page.setContent(PAGE);
    const { html } = await page.evaluate<{ html: string }>(FROZEN);
    expect(html).not.toContain('data-lint-scroll');
  });
});

/** A card with far more room above its words than below, and a sticky bar over it or under it. */
const lopsided = (
  bar: number,
  position = 'sticky',
) => `<!doctype html><html lang="en"><title>t</title><body style="margin:0;font:16px system-ui;background:#fff;color:#000">
<main style="height:170px;overflow:auto"><h1 style="margin:0">Hi</h1><div style="height:20px"></div>
<div style="margin:0 20px;width:200px;background:#eee;border-radius:8px;padding:30px 12px 2px"><p style="margin:0">Words</p><p style="margin:0">More words</p></div>
<div style="height:40px"></div><div id="bar" style="position:${position};bottom:0;height:${bar}px;background:#ddd">Bar</div></main>`;

describe.skipIf(!hasBrowser)('a screen the axe scan has been over, in a real browser', () => {
  // the lint's pictures come from this file's page: opening one each took as long as the lint
  const shared = sharedOpen();
  const linting = (input: Parameters<typeof lintState>[0]) =>
    lintState(input, (...args: Parameters<typeof capture>) => {
      args[4] = shared;
      return capture(...args);
    });
  // the screen under test is just past a phone's width, so it gets no harder conditions. It is no
  // wider, as the lint pictures it at 4x. Cases share it: opening one takes a fifth of a test's time.
  const fresh = sharedPage({ width: 501, height: 170 });
  const lint = async (bar: number, position?: string) => {
    const screen = await fresh();
    await screen.setContent(lopsided(bar, position));
    const out = mkdtempSync(path.join(tmpdir(), 'vr-'));
    const found = await lintVisualState(screen as never, 'card', out, async () => undefined, linting);
    return found ?? '';
  };
  // a browser's first lint also loads what every later one reuses
  beforeAll(async () => {
    await lint(20);
  });

  // the scan and the lint each take most of a test's time, so each is tried on its own.
  // the scan leaves the bar as the lint's cases below set it
  it.each([
    ['puts a sticky bar back for a generated shot', true, 'sticky'],
    ["leaves it in the flow after a hand-written test's scan", false, 'static'],
  ])('%s', async (_, restick, position) => {
    const page = await fresh();
    await page.setContent(lopsided(130));
    await axeViolations(page as never, { restick });
    expect(await page.evaluate(() => getComputedStyle(document.getElementById('bar')!).position)).toBe(position);
  });

  it('is judged as shot: what a sticky bar covers stays covered', async () => {
    expect(await lint(130)).not.toContain('padded');
  });

  it('is judged with the bar out of the way once it sits in the flow', async () => {
    expect(await lint(130, 'static')).toContain('padded');
  });

  it('still judges what no bar covers', async () => {
    expect(await lint(20)).toContain('padded');
  });
});
