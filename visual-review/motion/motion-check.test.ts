// The reduced-motion check (motion-check.ts) in a real browser: a page that passes and one failing
// page for each kind of motion it finds. Skipped where WebKit isn't installed (this repo's CI installs it).
import { existsSync } from 'node:fs';
import { webkit } from 'playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { describeProblems, motionAfterEach, motionProblems } from './motion-check.ts';
import type { MotionTest } from './motion-check.ts';

const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

const SPIN = '@keyframes spin{to{transform:rotate(360deg)}}';
const HONOR =
  '@media (prefers-reduced-motion: reduce){*,*::before,*::after{animation-duration:0.01ms!important;animation-iteration-count:1!important;transition-duration:0.01ms!important}}';
const shell = (body: string, css = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><style>body{margin:0;font:16px system-ui}${css}</style></head><body><main>${body}</main></body></html>`;

describe.skipIf(!hasBrowser)('motionProblems, in a real browser', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await webkit.launch();
    page = await browser.newPage({ viewport: { width: 402, height: 700 } });
  });
  afterAll(async () => {
    await browser.close();
  });
  const check = async (html: string) => {
    await page.setContent(html);
    return motionProblems(page as never);
  };

  it('passes a still page', async () => {
    expect(await check(shell('<p>Games</p>'))).toEqual([]);
  });

  it('passes a spinner that the reduced-motion rule stops', async () => {
    const css = `${SPIN}.s{width:20px;height:20px;animation:spin 1s linear infinite;background:#000}${HONOR}`;
    expect(
      await check(shell('<div class="s" role="status" aria-label="Loading"></div>', css)),
    ).toEqual([]);
  });

  it('passes a motion that only plays when reduced motion is off', async () => {
    const css = `${SPIN}@media (prefers-reduced-motion: no-preference){.s{animation:spin 1s linear infinite}}.s{width:20px;height:20px;background:#000}`;
    expect(await check(shell('<div class="s"></div>', css))).toEqual([]);
  });

  it('finds a spinner that keeps spinning, naming it', async () => {
    const css = `${SPIN}.s{width:20px;height:20px;animation:spin 1s linear infinite;background:#000}`;
    expect(await check(shell('<div class="s" aria-label="Loading"></div>', css))).toEqual([
      {
        what: 'still moves with reduced motion on: animation "spin", for ever',
        where: 'div.s "Loading"',
      },
    ]);
  });

  it('finds a finite animation that is long enough to see', async () => {
    const css = `@keyframes pop{from{opacity:0}to{opacity:1}}.p{animation:pop 5s}`;
    const found = await check(shell('<p class="p">Hello</p>', css));
    expect(found.map((f) => f.what)).toEqual([
      'still moves with reduced motion on: animation "pop"',
    ]);
  });

  it('finds a transition in flight', async () => {
    await page.setContent(
      shell('<button class="b">Go</button>', '.b{transform:none;transition:transform 5s}'),
    );
    await page.evaluate(
      `(() => { const b = document.querySelector('.b'); b.getBoundingClientRect(); b.style.transform = 'translateX(100px)'; })()`,
    );
    const found = await motionProblems(page as never);
    expect(found).toEqual([
      {
        what: 'still moves with reduced motion on: transition of transform',
        where: 'button.b "Go"',
      },
    ]);
  });

  it('finds an animation a script started', async () => {
    await page.setContent(shell('<p class="x">Hi</p>'));
    await page.evaluate(
      `document.querySelector('.x').animate([{opacity:0},{opacity:1}], {duration: 4000, iterations: Infinity})`,
    );
    const found = await motionProblems(page as never);
    expect(found.map((f) => f.what)).toEqual([
      'still moves with reduced motion on: a scripted animation, for ever',
    ]);
  });

  it('reports one element once, however many animations it plays', async () => {
    const css = `${SPIN}.s{width:20px;height:20px;background:#000;animation:spin 1s linear infinite,spin 2s linear infinite}`;
    expect(await check(shell('<div class="s"></div>', css))).toHaveLength(1);
  });

  it('finds a moving svg, which has no layout box of its own, and not one with no size', async () => {
    const css = `${SPIN}.v{animation:spin 1s linear infinite}`;
    const drawn =
      '<svg class="v" width="20" height="20" aria-label="Busy"><circle cx="10" cy="10" r="8"/></svg>';
    const flat = '<svg class="v" width="0" height="0" aria-label="Flat"></svg>';
    expect((await check(shell(drawn + flat, css))).map((f) => f.where)).toEqual(['svg "Busy"']);
  });

  it('ignores an empty box however far it has turned, as a spin makes it drawn part of each turn', async () => {
    const css = `@keyframes quarter{from{transform:rotate(45deg)}to{transform:rotate(45deg)}}.e{animation:quarter 1s linear infinite}`;
    expect(await check(shell('<div class="e"></div>', css))).toEqual([]);
  });

  it('ignores motion nobody can see: hidden, display none or empty', async () => {
    const css = `${SPIN}.a{width:20px;height:20px;animation:spin 1s linear infinite;visibility:hidden}.b{display:none;animation:spin 1s linear infinite}.c{animation:spin 1s linear infinite}`;
    expect(
      await check(shell('<div class="a"></div><div class="b"></div><div class="c"></div>', css)),
    ).toEqual([]);
  });

  it('lets an element the code marks with a reason keep moving, and its children', async () => {
    const css = `${SPIN}.s{width:20px;height:20px;background:#000;animation:spin 1s linear infinite}`;
    expect(
      await check(
        shell(
          '<div data-motion-ok="the only sign the map is loading"><div class="s"></div></div>',
          css,
        ),
      ),
    ).toEqual([]);
  });

  it('does not let a blank reason pass either', async () => {
    const css = `${SPIN}.s{width:20px;height:20px;background:#000;animation:spin 1s linear infinite}`;
    expect(
      await check(shell('<div data-motion-ok="  "><div class="s"></div></div>', css)),
    ).toHaveLength(1);
  });

  it('does not let a mark with no reason pass', async () => {
    const css = `${SPIN}.s{width:20px;height:20px;background:#000;animation:spin 1s linear infinite}`;
    expect(
      await check(shell('<div data-motion-ok=""><div class="s"></div></div>', css)),
    ).toHaveLength(1);
  });

  it('leaves reduced motion on for the rest of the test', async () => {
    await check(shell('<p>x</p>'));
    expect(await page.evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`)).toBe(
      true,
    );
  });
});

describe('describeProblems', () => {
  it('names the criterion, the element and what it does, a line each', () => {
    expect(
      describeProblems([
        { what: 'still moves', where: 'div.a' },
        { what: 'still moves', where: 'p.b' },
      ]),
    ).toBe('WCAG 2.3.3: div.a still moves\nWCAG 2.3.3: p.b still moves');
  });
});

describe('motionAfterEach', () => {
  const hook = () => {
    let run: Parameters<MotionTest['afterEach']>[0] = async () => undefined;
    motionAfterEach({ afterEach: (h) => (run = h) });
    return run;
  };
  const fake = (found: unknown) => ({
    emulateMedia: vi.fn(async () => undefined),
    evaluate: vi.fn(async () => found),
  });

  it('fails the test, listing what moves', async () => {
    const page = fake([{ what: 'still moves', where: 'div.a' }]);
    await expect(
      hook()({ page: page as never }, { status: 'passed', expectedStatus: 'passed' }),
    ).rejects.toThrow(
      '1 thing(s) still move with reduced motion on:\nWCAG 2.3.3: div.a still moves',
    );
    expect(page.emulateMedia).toHaveBeenCalledWith({ reducedMotion: 'reduce' });
  });

  it('passes a test whose page is still', async () => {
    await expect(
      hook()({ page: fake([]) as never }, { status: 'passed', expectedStatus: 'passed' }),
    ).resolves.toBeUndefined();
  });

  it('leaves a test that already failed alone, touching nothing', async () => {
    const page = fake([{ what: 'x', where: 'y' }]);
    await hook()({ page: page as never }, { status: 'failed', expectedStatus: 'passed' });
    expect(page.emulateMedia).not.toHaveBeenCalled();
  });
});
