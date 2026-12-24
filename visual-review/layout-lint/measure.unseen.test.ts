// Words painted in no colour (a PDF page's text layer over its drawing) are not text on the screen,
// in a real WebKit page; words a gradient fills or an outline draws are.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { capture } from './capture.ts';
import { INVENTORY, type Entry } from './inventory.ts';
import { MEASURE } from './measure.ts';

const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

const measured = async (style: string) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'unseen-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>t</title><body style="margin:0;font:14px/1.2 system-ui;background:#fff;color:#000"><main><h1 style="font-size:20px;margin:8px">Rules</h1><p style="margin:8px;font-size:6px;${style}">The goal of the game</p></main>`,
  );
  const { screen } = await capture(`file://${f}`, [], 402, 700);
  return screen.items.find((i) => i.font && i.label.includes('goal'));
};

describe.skipIf(!hasBrowser)('words no one can see, in a real browser', () => {
  it.each(['color:transparent', 'color:rgba(0,0,0,0)', '-webkit-text-fill-color:transparent'])(
    'leaves out words styled %s',
    async (style) => {
      expect(await measured(style)).toBeUndefined();
    },
  );

  it.each([
    'color:#000',
    'color:rgba(0,0,0,0.5)',
    'color:transparent;text-shadow:0 0 1px #000',
    'color:transparent;-webkit-text-stroke:1px #000',
    'color:transparent;background:linear-gradient(red,blue);-webkit-background-clip:text',
  ])('measures words styled %s', async (style) => {
    expect((await measured(style))?.font?.size).toBe(6);
  });
});

describe.skipIf(!hasBrowser)('the same words, around them and to the coverage gate', () => {
  // The browser starts and closes in hooks, so a hang there fails as a hook's and a hang in a
  // page call fails as the test's (ci#423's run timed out in one of the three).
  let browser: Browser;
  beforeAll(async () => {
    browser = await webkit.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('measures a child of a gradient-filled heading, and names no unseen line', async () => {
    const page = await browser.newPage();
    await page.setContent(
      '<h1 style="background:linear-gradient(red,blue);-webkit-background-clip:text;color:transparent"><span>Gradient heading</span></h1><p style="color:transparent">Text layer line</p>',
    );
    const names = ((await page.evaluate(INVENTORY)) as Entry[]).filter((e) => e.role === 'text').map((e) => e.name);
    expect(names).toEqual(['Gradient heading']);
    const screen = (await page.evaluate(MEASURE)) as { items: { label: string; font?: unknown }[] };
    expect(screen.items.filter((i) => i.font).map((i) => i.label)).toEqual(['"Gradient heading"']);
  });
});
