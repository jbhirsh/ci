// The axe scan (axe-check.ts) in a real browser: a pass, a failure per rule family, steady-page
// steps and the hook. Skipped without WebKit (this repo's CI installs it).
import { existsSync } from 'node:fs';
import { webkit } from 'playwright';
import type { Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { axeAfterEach, axeViolations, criterion, describeViolations as describeFound } from './axe-check.ts';
import { sharedPage } from '../../lib/test-page.ts';
import type { AxeTest } from './axe-check.ts';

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
  // The page for a test that changes more than the content. The last of them installs a clock, which stays.
  const apart = sharedPage();
  const open = async (html: string): Promise<Page> => {
    await shared.setContent(html);
    return shared as unknown as Page;
  };
  beforeAll(async () => {
    browser = await webkit.launch();
    shared = await browser.newPage();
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
    // the other page: the unwritable `axe` would outlive the content on the shared one
    const page = await apart();
    await page.setContent(sticky());
    const before = await page.evaluate(positions);
    await page.evaluate(`Object.defineProperty(window, 'axe', { value: {}, writable: false })`);
    await expect(axeViolations(page, { restick: true })).rejects.toThrow();
    expect(await page.evaluate(positions)).toEqual(before);
  });

  it('installs no clock in a page that had none', async () => {
    const page = await apart();
    await page.setContent(GOOD);
    await axeViolations(page as unknown as Page);
    await page.goto('data:text/html,<p>next</p>');
    expect(await page.evaluate(() => new Date().getFullYear())).toBeGreaterThan(2000);
  });

  it('scans after a test paused the page clock, and after smooth scrolling and a running animation', async () => {
    const page = await apart();
    await page.clock.install();
    await page.setContent(
      inMain(
        '<style>html{scroll-behavior:smooth}@keyframes f{to{opacity:1}}p{animation:f 100ms}</style><p>Moving words</p>',
      ),
    );
    await page.clock.pauseAt(new Date(Date.now() + 60_000));
    expect(await axeViolations(page as unknown as Page)).toEqual([]);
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
  // a browser's first scan compiles axe, which later ones reuse
  beforeAll(async () => {
    if (!hasBrowser) return;
    const page = await fresh();
    await page.setContent(GOOD);
    await axeViolations(page as unknown as Page);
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
    const good = await fresh();
    await good.setContent(GOOD);
    await expect(run(good as unknown as Page)).resolves.toBeUndefined();
  });
  it.skipIf(!hasBrowser)('fails a broken page with the list, unless its test already failed', async () => {
    const { test, run } = hookOf();
    axeAfterEach(test);
    const bad = await fresh();
    await bad.setContent(FAILING['a control with no name'][1]);
    await expect(run(bad as unknown as Page, 'failed')).resolves.toBeUndefined();
    await expect(run(bad as unknown as Page)).rejects.toThrow(
      /axe found \d+ broken rule.*button-name \(critical, WCAG 4\.1\.2\)/s,
    );
  });
  it.skipIf(!hasBrowser)('walks a few of a long list where the test says another walks it', async () => {
    const { test, run } = hookOf();
    axeAfterEach(test);
    const list = await fresh();
    // the fifth button shows no ring
    const rows = Array.from({ length: 8 }, (_, i) => `<li><button>Play ${i + 1}</button></li>`).join('');
    await list.setContent(
      GOOD.replace(
        '</main>',
        `<ul>${rows}</ul></main><style>li:nth-child(5) button:focus-visible{outline:none}</style>`,
      ),
    );
    await expect(run(list as unknown as Page)).rejects.toThrow(/keyboard walk found 1 problem/);
    await expect(
      run(list as unknown as Page, 'passed', undefined, [{ type: 'other' }, { type: 'keys-walked-in' }]),
    ).resolves.toBeUndefined();
    // another annotation is no leave to walk fewer
    await expect(run(list as unknown as Page, 'passed', undefined, [{ type: 'other' }])).rejects.toThrow(
      /keyboard walk found 1 problem/,
    );
  });
  // axe passes this page: its one control shows no ring at all while it has focus
  it.skipIf(!hasBrowser).each([
    ['walks the keyboard after a clean scan, with time added for it, and fails what it finds', undefined, 120_000],
    // the lint's hook ran first and added two minutes
    ['adds the walk’s time on top of what other hooks added', 120_000, 240_000],
  ])('%s', async (_, hookTime, limit) => {
    const { test, run } = hookOf();
    axeAfterEach(test);
    const page = await fresh();
    await page.setContent(
      '<!doctype html><html lang="en"><head><title>t</title><style>button{outline:none}</style></head><body><main><h1>Page</h1><button>Go</button></main></body></html>',
    );
    timeouts.length = 0;
    await expect(run(page as unknown as Page, 'passed', hookTime)).rejects.toThrow(
      /the keyboard walk found \d+ problem/,
    );
    expect(timeouts).toEqual([limit]);
  });
});
