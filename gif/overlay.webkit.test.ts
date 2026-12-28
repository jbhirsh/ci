// The overlay in real WebKit, including the arrow in screencast frames. The
// screencast sends only repainted areas, so a badly repainted arrow leaves a
// trail a screenshot can't show. Checks poll frames, with no other waits.
//
// CI installs WebKit (ci.yml); elsewhere it runs if installed.

import { existsSync } from 'node:fs';
import { webkit } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { found } from '../lib/test-page.ts';
import { FIRST_FRAME_MS, showPointer } from './record.ts';
import type { Browser, Page } from 'playwright';

const runs = Boolean(process.env.CI) || existsSync(webkit.executablePath());

const VIEWPORT = { width: 400, height: 600 };

/** Whether a frame shows the page with the dark arrow below and right of `at`. The first can be black. */
async function arrowAt(decoder: Page, frame: Buffer, at: { x: number; y: number }) {
  return decoder.evaluate(
    async ({ src, at }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const g = canvas.getContext('2d') as CanvasRenderingContext2D;
      g.drawImage(img, 0, 0);
      const dark = (x: number, y: number, w: number, h: number) => {
        const { data } = g.getImageData(x, y, w, h);
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] + data[i + 1] + data[i + 2] < 150) return true;
        }
        return false;
      };
      return !dark(img.width - 20, img.height - 20, 20, 20) && dark(at.x, at.y, 14, 18);
    },
    { src: `data:image/jpeg;base64,${frame.toString('base64')}`, at },
  );
}

describe.skipIf(!runs)('the overlay, in WebKit', () => {
  let browser: Browser;
  // a blank page the screencast's frames are read on
  let decoder: Page;
  beforeAll(async () => {
    browser = await webkit.launch();
    decoder = await browser.newPage();
  });
  afterAll(async () => {
    await browser.close();
  });

  describe('on a still page', () => {
    let context: Awaited<ReturnType<Browser['newContext']>>;
    let page: Page;
    let latest: Buffer | undefined;
    const showsArrow = (at: { x: number; y: number }) => () => (latest ? arrowAt(decoder, latest, at) : false);
    const from = { x: 100, y: 150 };
    // As long as the recorder allows for a frame: a hang limit, never the success path.
    const limit = { timeout: FIRST_FRAME_MS, interval: 5 };
    // Loading the page and starting its screencast are setup: the test is the glide over it.
    beforeAll(async () => {
      context = await browser.newContext({ viewport: VIEWPORT });
      await showPointer(context);
      page = await context.newPage();
      await context.route('http://still.test/', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<body style="margin:0;background:#f6f4ef"><h1>A still page</h1></body>',
        }),
      );
      await page.goto('http://still.test/');
      const screencast = page.screencast;
      if (!screencast) throw new Error("this Playwright's page has no screencast");
      await screencast.start({ size: VIEWPORT, quality: 90, onFrame: ({ data }) => (latest = data) });
      await page.mouse.move(from.x, from.y);
      await vi.waitFor(async () => expect(await showsArrow(from)()).toBe(true), limit);
    });
    afterAll(async () => {
      await page?.screencast?.stop();
      await context?.close();
    });

    it('leaves no arrow behind where the pointer was, in the screencast of a still page', async () => {
      const mid = { x: 200, y: 300 };
      const to = { x: 300, y: 450 };
      // A glide, as a scenario's is: the arrow passes through mid on its way.
      await page.mouse.move(to.x, to.y, { steps: 10 });
      await expect.poll(showsArrow(to), limit).toBe(true);
      expect(await showsArrow(from)()).toBe(false);
      expect(await showsArrow(mid)()).toBe(false);
    });
  });

  describe('on a page of its own', () => {
    let context: Awaited<ReturnType<Browser['newContext']>>;
    let page: Page;
    beforeAll(async () => {
      context = await browser.newContext({ viewport: VIEWPORT });
      await showPointer(context);
      page = await context.newPage();
    });
    afterAll(async () => {
      await context?.close();
    });

    it("labels keys typed back to back with the names Node gives through showPointer's binding", async () => {
      await context.route('http://typing.test/', (route) =>
        route.fulfill({ contentType: 'text/html', body: '<body><input></body>' }),
      );
      await page.goto('http://typing.test/');
      await page.evaluate(() => document.querySelector('input')?.focus());
      const label = async () => (await found(page, '[data-pr-gif="key"]'))[0]?.text;
      const limit = { timeout: FIRST_FRAME_MS, interval: 5 };

      // Back to back, with no delay, as a scenario may type.
      await page.keyboard.type('cat m');
      await expect.poll(label, limit).toBe('cat m');
      await page.keyboard.press('Control+k');
      await expect.poll(label, limit).toBe('Ctrl+K');
    });

    it.each([
      // Below the box, where the page has nowhere to scroll.
      ['draws no wheel arrow when the wheel scrolls nothing', { x: 200, y: 400 }, ''],
      ['draws the wheel arrow when the wheel scrolls a box', { x: 200, y: 100 }, '↓'],
    ])('%s', async (_, at, drawn) => {
      await context.route('http://scroll.test/', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<body style="margin:0"><div id="box" style="height:200px;overflow:auto"><div style="height:900px"></div></div></body>',
        }),
      );
      await page.goto('http://scroll.test/');
      // The arrow's text, which stays after it fades: its opacity is back at 0 after 400 ms.
      const arrow = async () => (await found(page, '[data-pr-gif="wheel"]'))[0]?.text;
      await page.mouse.move(at.x, at.y);
      await page.mouse.wheel(0, 100);
      // Two frames on, past the scroll event a moving wheel sends.
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      await expect.poll(arrow, { timeout: FIRST_FRAME_MS, interval: 5 }).toBe(drawn);
    });
  });
});
