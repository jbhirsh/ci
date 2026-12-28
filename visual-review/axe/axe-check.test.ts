// The axe scan (axe-check.ts) in a real browser: a pass, a failure per rule family, steady-page
// steps and the hook. Skipped without WebKit (this repo's CI installs it).
import { existsSync } from 'node:fs';
import { webkit } from 'playwright';
import type { Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { axeAfterEach, axeViolations, criterion, describeViolations as describeFound } from './axe-check.ts';
import { sharedPage } from '../../lib/test-page.ts';
import type { AxeTest } from './axe-check.ts';

// Sending axe's 1.5 MB to a page and defining it takes twice as long as a scan. A window keeps its axe when
// its content is replaced, so these tests send it to each window once.
const axeSent = vi.hoisted(() => ({ is: false }));
vi.mock('axe-core', async (original) => {
  const axe = await original<{ default: typeof import('axe-core') }>();
  const source = () => (axeSent.is ? '/* the window has axe */' : axe.default.source);
  return { default: Object.defineProperty({ ...axe.default }, 'source', { get: source }) };
});

const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

/** A page that passes every rule: one main, one h1, named controls, readable colours, a roomy button. */
const GOOD = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fine</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;background:#000;color:#fff;font:16px system-ui"><main>
<h1>Games</h1><h2>Shelf</h2><button style="min-width:44px;min-height:44px">Save</button></main></body></html>`;

/** `body` inside the good page's shell, so a page fails only on what it adds. */
const inMain = (body: string) => GOOD.replace('<h1>Games</h1>', `<h1>Games</h1>${body}`);

const FAILING: Record<string, [string, string]> = {
  'a control with no name': ['button-name', inMain('<button style="min-width:44px;min-height:44px"></button>')],
  'ARIA that does not exist': ['aria-valid-attr', inMain('<div aria-nope="1">x</div>')],
  'a skipped heading level': ['heading-order', inMain('<h4>Deep</h4>')],
  'no main landmark': ['landmark-one-main', GOOD.replace('<main>', '<div>').replace('</main>', '</div>')],
  'text with too little contrast': [
    'color-contrast',
    inMain('<p style="color:#555;background:#000">Faint words here</p>'),
  ],
  'a target under 24px': [
    'target-size',
    inMain(
      '<button aria-label="x" style="width:12px;height:12px;padding:0"></button><button aria-label="y" style="width:12px;height:12px;padding:0"></button>',
    ),
  ],
  'a viewport that blocks zoom': [
    'meta-viewport',
    GOOD.replace('initial-scale=1', 'initial-scale=1, user-scalable=no'),
  ],
};

describe.skipIf(!hasBrowser)('axeViolations, in a real browser', () => {
  let browser: Awaited<ReturnType<typeof webkit.launch>>;
  // One page for the tests that only set HTML. A new one each cost about one scan.
  let shared: Awaited<ReturnType<typeof browser.newPage>>;
  // the page for a test that needs a window never sent axe
  const apart = sharedPage();
  const open = async (html: string): Promise<Page> => {
    await shared.setContent(html);
    return shared as unknown as Page;
  };
  beforeAll(async () => {
    browser = await webkit.launch();
    shared = await browser.newPage();
    // the window's first scan defines and compiles axe, which later ones reuse
    await axeViolations(await open(GOOD));
    axeSent.is = true;
  });
  afterAll(async () => {
    await browser.close();
  });

  it('finds nothing on a page that follows the rules', async () => {
    expect(await axeViolations(await open(GOOD))).toEqual([]);
  });

  for (const [what, [rule, html]] of Object.entries(FAILING)) {
    it(`reports ${what} as ${rule}`, async () => {
      const found = await axeViolations(await open(html));
      expect(found.map((v) => v.rule)).toContain(rule);
    });
  }

  // Two 12px buttons side by side break target-size. Here they are the page behind a modal.
  const small = (name: string) => `<button aria-label="${name}" style="width:12px;height:12px;padding:0"></button>`;
  const underSheet = (inSheet: string, sheet = 'aria-modal="true"') =>
    inMain(
      `${small('x')}${small('y')}<div style="position:fixed;inset:0;background:rgba(0,0,0,.6)">
<div role="dialog" ${sheet} aria-label="s" style="position:absolute;left:0;right:0;bottom:0;height:100px">${inSheet}</div></div>`,
    );
  const sized = async (html: string) =>
    (await axeViolations(await open(html)))
      .filter((v) => v.rule === 'target-size')
      .flatMap((v) => v.offenders.map((o) => o.target));

  it('leaves out a small target behind an open modal, which nobody can tap', async () => {
    expect(await sized(underSheet(''))).toEqual([]);
  });

  it('keeps a small target inside the modal', async () => {
    const found = await sized(underSheet(small('a') + small('b')));
    expect(found).toHaveLength(2);
    expect(found.join()).not.toMatch(/"[xy]"/);
  });

  it('keeps a small target behind a pop-up that is not modal and does not cover it', async () => {
    const html = inMain(`${small('x')}${small('y')}<div role="dialog" aria-label="s">Note</div>`);
    expect(await sized(html)).toHaveLength(2);
  });

  it('keeps a small target that can still be hit while a modal is open', async () => {
    const html = inMain(`${small('x')}${small('y')}<div role="dialog" aria-modal="true" aria-label="s">Note</div>`);
    expect(await sized(html)).toHaveLength(2);
  });

  it('keeps a small target that is off screen while a modal is open', async () => {
    const html = underSheet('').replace('<h1>Games</h1>', '<h1>Games</h1><div style="height:2000px"></div>');
    expect(await sized(html)).toHaveLength(2);
  });

  it('keeps a small target behind a modal that is mounted but hidden', async () => {
    const hidden = underSheet('').replace('position:fixed;', 'visibility:hidden;position:fixed;');
    expect(await sized(hidden)).toHaveLength(2);
  });

  it('keeps a small target under a bar that holds a hidden modal', async () => {
    for (const hidden of ['display:none', 'visibility:hidden']) {
      const html = underSheet('').replace('style="position:absolute', `style="${hidden};position:absolute`);
      expect(await sized(html)).toHaveLength(2);
    }
  });

  it('keeps a small target in a shadow root inside the modal', async () => {
    const page = await open(underSheet('<span id="host"></span>'));
    await page.evaluate(
      `document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '${small('a')}${small('b')}'`,
    );
    const found = (await axeViolations(page)).find((v) => v.rule === 'target-size');
    expect(found?.offenders).toHaveLength(2);
  });

  it('names the criterion and the element of a WCAG rule', async () => {
    const found = await axeViolations(await open(FAILING['a control with no name'][1]));
    const v = found.find((f) => f.rule === 'button-name');
    expect(v?.wcag).toContain('4.1.2');
    expect(v?.offenders[0].target).toContain('button');
  });

  const sticky = () =>
    inMain(
      '<header style="position:sticky;top:0;height:60px;background:#fff">Bar</header><p style="position:relative">Text</p><footer style="position:sticky !important;bottom:0">Foot</footer><style>nav{position:sticky}</style><nav aria-label="n">Tabs</nav>',
    );
  const positions = `[...document.querySelectorAll('header, p, footer, nav')].map((e) => [getComputedStyle(e).position, e.style.position, e.style.getPropertyPriority('position'), e.hasAttribute('style')])`;

  it('scans with sticky bars in their place in the page, so they cover nothing, then puts them back when asked', async () => {
    const page = await open(sticky());
    const before = await page.evaluate(positions);
    // every position the header takes while the scan runs
    await page.evaluate(`window.seen = []; new MutationObserver(() => window.seen.push(document.querySelector('header').style.position))
      .observe(document.querySelector('header'), { attributes: true })`);
    await axeViolations(page, { restick: true });
    expect(await page.evaluate('window.seen')).toEqual(['static', 'sticky']);
    expect(await page.evaluate(positions)).toEqual(before);
  });

  it("leaves sticky bars in the flow unless asked, for a test's layout lint", async () => {
    const page = await open(sticky());
    await axeViolations(page);
    expect(await page.evaluate(`getComputedStyle(document.querySelector('header')).position`)).toBe('static');
  });

  it('puts sticky bars back when the scan cannot run', async () => {
    // the other page: its window was never sent axe
    const page = await apart();
    await page.setContent(sticky());
    const before = await page.evaluate(positions);
    await expect(axeViolations(page, { restick: true })).rejects.toThrow('axe');
    expect(await page.evaluate(positions)).toEqual(before);
  });

  it('installs no clock in a page that had none', async () => {
    // the other page, as going elsewhere loses the shared one's axe
    const page = await apart();
    await page.setContent(GOOD);
    axeSent.is = false;
    try {
      await axeViolations(page as unknown as Page);
    } finally {
      axeSent.is = true;
    }
    await page.goto('data:text/html,<p>next</p>');
    expect(await page.evaluate(() => new Date().getFullYear())).toBeGreaterThan(2000);
  });

  it('scans after a test paused the page clock, and after smooth scrolling and a running animation', async () => {
    // the last test on the shared page, as a clock stays on it
    await shared.clock.install();
    const page = await open(
      inMain(
        '<style>html{scroll-behavior:smooth}@keyframes f{to{opacity:1}}p{animation:f 50ms}</style><p>Moving words</p>',
      ),
    );
    await page.clock.pauseAt(new Date(Date.now() + 60_000));
    expect(await axeViolations(page)).toEqual([]);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior)).toBe('auto');
  });
});

describe('criterion', () => {
  it('reads a success criterion out of axe tag', () => {
    expect(criterion('wcag143')).toBe('1.4.3');
    expect(criterion('wcag2111')).toBe('2.1.11');
  });
  it('ignores a tag that names no criterion', () => {
    for (const tag of ['wcag2a', 'wcag21aa', 'cat.aria', 'best-practice', 'xwcag143', 'wcag143a'])
      expect(criterion(tag)).toBeNull();
  });
});

describe('describe', () => {
  const v = (over: object) => ({
    rule: 'button-name',
    impact: 'critical',
    wcag: ['4.1.2'],
    help: 'Buttons must have discernible text',
    offenders: [{ target: '#x', summary: 'Element has no text' }],
    ...over,
  });
  it('shows the rule, its criterion and each element', () => {
    expect(describeFound([v({})])).toBe(
      'button-name (critical, WCAG 4.1.2): Buttons must have discernible text\n    #x — Element has no text',
    );
  });
  it('says best practice when no criterion applies, and omits an empty summary', () => {
    expect(describeFound([v({ wcag: [], offenders: [{ target: '#y', summary: '' }] })])).toBe(
      'button-name (critical, best practice): Buttons must have discernible text\n    #y',
    );
  });
});

describe('axeAfterEach', () => {
  const fresh = sharedPage(undefined, { framesAtOnce: true });
  let page: Page;
  // the window's first scan defines and compiles axe, which later ones reuse
  beforeAll(async () => {
    if (!hasBrowser) return;
    axeSent.is = false;
    page = (await fresh()) as unknown as Page;
    await page.setContent(GOOD);
    await axeViolations(page);
    axeSent.is = true;
  });
  const timeouts: number[] = [];
  const hookOf = (): {
    test: AxeTest;
    run: (page: Page, status?: string, hookTime?: number, annotations?: { type: string }[]) => Promise<void>;
  } => {
    let hook: Parameters<AxeTest['afterEach']>[0] | undefined;
    return {
      test: { afterEach: (h) => (hook = h) },
      run: (page, status = 'passed', hookTime, annotations) =>
        hook!(
          { page },
          {
            status,
            expectedStatus: 'passed',
            timeout: 30_000,
            setTimeout: (ms) => void timeouts.push(ms),
            hookTime,
            annotations,
          },
        ),
    };
  };
  it('registers one hook', () => {
    const { test } = hookOf();
    let n = 0;
    axeAfterEach({ afterEach: () => n++ });
    axeAfterEach(test);
    expect(n).toBe(1);
  });
  it.skipIf(!hasBrowser)('passes a clean page', async () => {
    const { test, run } = hookOf();
    axeAfterEach(test);
    await page.setContent(GOOD);
    await expect(run(page)).resolves.toBeUndefined();
  });
  it.skipIf(!hasBrowser)('fails a broken page with the list, unless its test already failed', async () => {
    const { test, run } = hookOf();
    axeAfterEach(test);
    await page.setContent(FAILING['a control with no name'][1]);
    await expect(run(page, 'failed')).resolves.toBeUndefined();
    await expect(run(page)).rejects.toThrow(/axe found \d+ broken rule.*button-name \(critical, WCAG 4\.1\.2\)/s);
  });
  // the fifth of eight buttons shows no ring
  const longList = GOOD.replace(
    '</main>',
    `<ul>${Array.from({ length: 8 }, (_, i) => `<li><button>Play ${i + 1}</button></li>`).join('')}</ul></main>
    <style>li:nth-child(5) button:focus-visible{outline:none}</style>`,
  );
  it.skipIf(!hasBrowser).each([
    ['a test with no annotation', undefined],
    ['a test with another annotation, which is no leave to walk fewer', [{ type: 'other' }]],
  ])('walks a long list whole for %s', async (_, annotations) => {
    const { test, run } = hookOf();
    axeAfterEach(test);
    await page.setContent(longList);
    await expect(run(page, 'passed', undefined, annotations)).rejects.toThrow(/keyboard walk found 1 problem/);
  });
  it.skipIf(!hasBrowser)('walks a few of a long list where the test says another walks it', async () => {
    const { test, run } = hookOf();
    axeAfterEach(test);
    await page.setContent(longList);
    await expect(
      run(page, 'passed', undefined, [{ type: 'other' }, { type: 'keys-walked-in' }]),
    ).resolves.toBeUndefined();
  });
  // axe passes this page: its one control shows no ring at all while it has focus
  it.skipIf(!hasBrowser).each([
    ['walks the keyboard after a clean scan, with time added for it, and fails what it finds', undefined, 120_000],
    // the lint's hook ran first and added two minutes
    ['adds the walk’s time on top of what other hooks added', 120_000, 240_000],
  ])('%s', async (_, hookTime, limit) => {
    const { test, run } = hookOf();
    axeAfterEach(test);
    await page.setContent(
      '<!doctype html><html lang="en"><head><title>t</title><style>button{outline:none}</style></head><body><main><h1>Page</h1><button>Go</button></main></body></html>',
    );
    timeouts.length = 0;
    await expect(run(page, 'passed', hookTime)).rejects.toThrow(/the keyboard walk found \d+ problem/);
    expect(timeouts).toEqual([limit]);
  });
});
