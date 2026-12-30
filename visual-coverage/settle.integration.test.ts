// When a click is done (settle.ts), in real WebKit: one page and one way of opening late in each test.
// The test's own routes serve the pages, with no server.
//
// A held answer counts frames, which the in-page script doesn't. A page's timer would count among the
// click's own, and hide a settle that ignores requests.

import { existsSync } from 'node:fs';
import { webkit } from 'playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { found, tap } from '../lib/test-page.ts';
import { panelStep } from './panels.ts';
import { beforeClick, settle, Unsettled, watch } from './settle.ts';

const runs = Boolean(process.env.CI) || existsSync(webkit.executablePath());

/** Longer than two frames, in ms. */
const LATER = 100;
/** As many frames as that, drawn before a held answer is given. */
const FRAMES = 6;
const DRAWN = `new Promise((done) => { let left = ${FRAMES}; const draw = () => (--left ? requestAnimationFrame(draw) : done()); requestAnimationFrame(draw); })`;

const SHOW = `const show = (name) => { document.querySelector('h1').textContent = name; };`;
/** Asks for something the test holds back for FRAMES frames. */
const SLOW = `fetch('/slow')`;

const PAGES: Record<string, { body?: string; script: string }> = {
  chunk: { script: `b.onclick = async () => (await import('/late.js')).default(show);` },
  fetch: { script: `b.onclick = async () => { await ${SLOW}; show('Late'); };` },
  // The app keeps its own setTimeout, as React does.
  timer: { script: `const later = window.setTimeout; b.onclick = () => later(() => show('Late'), ${LATER});` },
  waterfall: { script: `b.onclick = async () => { await fetch('/now'); await ${SLOW}; show('Late'); };` },
  then: { script: `b.onclick = () => setTimeout(async () => { await ${SLOW}; show('Late'); }, ${LATER});` },
  finish: {
    script: `b.onclick = () => { b.animate([{ opacity: 0 }, { opacity: 1 }], ${LATER}).onfinish = async () => { await ${SLOW}; show('Late'); }; };`,
  },
  fade: {
    body: `<style>#d { visibility: hidden; transition: visibility 0s ${LATER}ms; } #d.on { visibility: visible; }</style><p id="d">Late</p>`,
    script: `b.onclick = () => d.classList.add('on');`,
  },
  // A click done at once, beside a page's poll and stream, and its own timer past the cap.
  inert: {
    script: `const poll = () => setTimeout(poll, 5); poll(); new EventSource('/never');
      b.onclick = () => { setTimeout(() => {}, 60000); show('Late'); };`,
  },
  // Polls begun at load. One is set after an `await`, which no chain can tell: only the count ends it.
  // The other keeps sending requests.
  polls: {
    script: `const poll = async () => { await 0; setTimeout(poll, 5); }; poll();
      setInterval(() => fetch('/now'), 60);
      b.onclick = () => show('Late');`,
  },
  // A tab, and a flow's button, each of which changes only once a slow answer is in.
  tab: {
    body: `<section aria-label="Panel"><div role="tablist"><button role="tab" aria-selected="false">Slow</button></div></section>`,
    script: `document.querySelector('[role=tab]').onclick = async () => { await ${SLOW}; show('Late'); };`,
  },
  flow: { script: `b.onclick = async () => { await ${SLOW}; show('Late'); };` },
  hang: { script: `b.onclick = () => fetch('/never');` },
};

describe.skipIf(!runs)('a click is read once the page is done, in WebKit', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await webkit.launch();
    page = await browser.newPage();
    await page.route('http://app.test/**', async (route) => {
      const path = new URL(route.request().url()).pathname.slice(1);
      if (path === 'never') return;
      if (path === 'now') return route.fulfill({ body: 'Now' });
      if (path === 'slow' || path === 'late.js') {
        await page.evaluate(DRAWN);
        return path === 'slow'
          ? route.fulfill({ body: 'Late' })
          : route.fulfill({ contentType: 'text/javascript', body: `export default (show) => show('Late');` });
      }
      const { body = '', script } = PAGES[path] ?? { script: '' };
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><h1>Ready</h1><button id="b">Open</button>${body}<script>${SHOW}\n${script}</script>`,
      });
    });
    await watch(page);
  });
  afterAll(async () => {
    await browser?.close();
  });

  const load = async (name: string) => {
    await watch(page);
    await page.goto(`http://app.test/${name}`);
    await settle(page);
  };
  const click = async (name: string) => {
    await load(name);
    await beforeClick(page);
    await tap(page, '#b');
    await settle(page);
  };

  const clicked = Object.keys(PAGES).filter((name) => !['hang', 'fade', 'tab', 'flow'].includes(name));
  it.each(clicked)('finds what the %s page opens', async (name) => {
    await click(name);
    expect((await found(page, 'h1'))[0].text).toBe('Late');
  });

  // `click` tells a covered control from a slow runner by these words of Playwright's.
  it('gives up on a covered control, in the words Playwright logs for one', async () => {
    await page.setContent('<button>Open</button><div style="position:fixed;inset:0"></div>');
    // A loaded runner may log no cover within the first limit: each retry gets four times as long.
    let log = '';
    for (const timeout of [100, 400, 1600, 6400]) {
      log = await page
        .getByRole('button')
        .click({ trial: true, timeout })
        .then(() => 'clicked', String);
      if (log.includes('intercepts pointer events')) break;
    }
    expect(log).toMatch(/locator resolved to[^]*intercepts pointer events/);
  });

  it('waits for a CSS transition', async () => {
    await click('fade');
    expect((await found(page, '#d'))[0].shown).toBe(true);
  });

  it.each([
    { name: 'tab', step: { kind: 'tab', scope: 'body', name: 'Slow', panelAt: 0, nth: 0 } },
    // the page's only button
    { name: 'flow', step: { kind: 'flow', scope: 'body', name: 'Open', nth: 0 } },
  ] as const)('ends a $name step once the page is done', async ({ name, step }) => {
    await load(name);
    await panelStep(page, step);
    expect((await found(page, 'h1'))[0].text).toBe('Late');
  });

  it('fails a page that never finishes, naming what it waited for', async () => {
    await load('hang');
    await beforeClick(page);
    const asked = page.waitForRequest('**/never');
    await tap(page, '#b');
    await asked;
    // the request is never answered, so any limit is reached
    const done = settle(page, 20);
    await expect(done).rejects.toThrow(Unsettled);
    await expect(done).rejects.toThrow('/never');
  });
});
