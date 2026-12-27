// The review page's browser-only behavior: tooltips stay on screen, and zoomed pictures center in
// their layer. Skipped without a browser (see measure.real.test.ts).
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { webkit } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { capture, launch } from './capture.ts';

/** The few Playwright calls these tests use (the library itself comes from the app, with no types here). */
type Loc = {
  count(): Promise<number>;
  nth(i: number): Loc;
  first(): Loc;
  locator(s: string): Loc;
  hover(): Promise<void>;
  textContent(): Promise<string | null>;
  isVisible(): Promise<boolean>;
  getAttribute(n: string): Promise<string | null>;
  allTextContents(): Promise<string[]>;
  click(o?: { timeout?: number }): Promise<void>;
  evaluate<T>(f: (e: Element) => T): Promise<T>;
};
type Pg = Loc & {
  goto(u: string): Promise<unknown>;
  evaluate<T>(f: () => T): Promise<T>;
  close(): Promise<void>;
  mouse: { move(x: number, y: number): Promise<void>; click(x: number, y: number): Promise<void> };
};
type Br = {
  newPage(o: { viewport: { width: number; height: number } }): Promise<Pg>;
  close(): Promise<void>;
};
import { options } from './contrast-math.ts';
import { pageHtml } from './page.ts';
import type { PageState } from './page.ts';
import { sharedOpen } from './test-capture.ts';

const open = sharedOpen();
// WebKit, as an iPhone draws, and only WebKit: these run where it is installed (this repo's CI installs it)
const webkitThere = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();
const hasBrowser = webkitThere;

const picture = (dir: string, name: string, w: number, h: number) => {
  const p = new PNG({ width: w, height: h });
  p.data.fill(120);
  writeFileSync(path.join(dir, name), PNG.sync.write(p));
};

const build = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pg-'));
  picture(dir, 'a-mock.png', 402, 300);
  picture(dir, 'a-build.png', 402, 300);
  const row = {
    n: 1,
    mark: 'fix' as const,
    kind: 'differs' as const,
    title: 'Save is a bit lower',
    detail: 'x',
    item: 'i1',
    rule: 'matches-mock' as const,
    buildAt: { x: 20, y: 120, w: 100, h: 30 },
    mockAt: { x: 20, y: 110, w: 100, h: 30 },
    parts: [{ dir: 'lower', label: 'Lower', amount: '110 → 120px' }],
  };
  const state: PageState = {
    name: 'a',
    mock: { file: 'a-mock.png', width: 402, height: 300 },
    build: { file: 'a-build.png', width: 402, height: 300 },
    rows: [
      row as never,
      {
        n: 2,
        mark: 'matched',
        kind: 'matched',
        title: '10 passing checks on the whole screen',
        detail: 'ok',
      },
    ],
    checks: [
      { label: 'Centring', steps: ['one', 'two'], what: 'centred', n: 6 },
      { label: 'Tap areas', steps: ['one'], what: 'taps', n: 4 },
    ],
  };
  const file = path.join(dir, 'index.html');
  writeFileSync(file, pageHtml({ title: 'Test page', states: [state], lintOutput: '' }));
  return `file://${file}`;
};

describe.skipIf(!hasBrowser)('the review page, in a real browser', () => {
  // one browser for the file's pages: starting one each took as long as the test on it
  let browser: Br;
  // a browser's first clicks and its first big page also load what every later one reuses
  beforeAll(async () => {
    browser = (await launch()) as unknown as Br;
    await withPage(multi(), 1470, async (page) => {
      await page.locator('#platform .seg button >> nth=1').click();
      await page.locator('#platform .seg button >> nth=0').click();
      await page.locator('.over:visible figure >> nth=1').click();
    });
  });
  afterAll(async () => {
    await browser?.close();
  });
  /** A new page at `url`, with its cards open unless asked not to. */
  const openPage = async (url: string, width: number, { height = 900, opened = true } = {}) => {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.goto(url);
    if (opened)
      await page.evaluate(() => document.querySelectorAll('.card.shut .hd').forEach((h) => (h as HTMLElement).click()));
    return page;
  };

  const withPage = async (
    url: string,
    width: number,
    run: (p: Pg) => Promise<void>,
    how: { height?: number; opened?: boolean } = {},
  ) => {
    const page = await openPage(url, width, how);
    try {
      await run(page);
    } finally {
      await page.close();
    }
  };

  /** A test on a page loaded before it. Loading is setup: the test is what is done on the page. */
  const onPage = (
    title: string,
    url: () => string,
    width: number,
    run: (p: Pg) => Promise<void>,
    how: { height?: number; opened?: boolean } = {},
  ) =>
    describe(`on a ${width}px page`, () => {
      let page: Pg;
      beforeAll(async () => {
        page = await openPage(url(), width, how);
      });
      afterAll(async () => {
        await page?.close();
      });
      it(title, () => run(page));
    });

  it('holds no control inside another, names each button by its words and says its language', async () => {
    const url = build();
    await withPage(
      url,
      402,
      async (page) => {
        const m = await page.evaluate(() => ({
          lang: document.documentElement.lang,
          nested: document.querySelectorAll('button button, [role="button"] button').length,
          rows: document.querySelectorAll('.card .lr [role="button"]').length,
          renamed: [...document.querySelectorAll('button.fa')]
            .map((b) => [b.textContent ?? '', b.getAttribute('aria-label') ?? ''])
            .filter(([words, name]) => !name.startsWith(words)),
        }));
        expect(m).toMatchObject({ lang: 'en', nested: 0, renamed: [] });
        expect((m as { rows: number }).rows).toBeGreaterThan(0);
      },
      { height: 800 },
    );
  });
  onPage(
    'centres a zoomed picture in its layer, across and down',
    build,
    402,
    async (page) => {
      await page.locator('.card .lr').first().click();
      await page.locator('.card .pair figure').first().click();
      const m = await page.evaluate(() => {
        const l = document.querySelector('.zoomer');
        const c = document.querySelector('.zoomer .crop');
        if (!l || !c) return null;
        const a = l.getBoundingClientRect();
        const b = c.getBoundingClientRect();
        return {
          dx: b.left + b.width / 2 - (a.left + a.width / 2),
          dy: b.top + b.height / 2 - (a.top + a.height / 2),
          w: b.width,
          aw: a.width,
        };
      });
      expect(m).not.toBeNull();
      const got = m as { dx: number; dy: number };
      expect(Math.abs(got.dx)).toBeLessThanOrEqual(1);
      expect(Math.abs(got.dy)).toBeLessThanOrEqual(1);
    },
    { height: 800 },
  );

  /** A page of three states (two iOS, one desktop). The first has nested groups and a build-only item. */
  const multi = (): string => {
    const dir = mkdtempSync(path.join(tmpdir(), 'pg-'));
    for (const n of ['phone-default', 'phone-picked', 'desk-tags']) {
      picture(dir, `${n}-mock.png`, 402, 300);
      picture(dir, `${n}-build.png`, 402, 300);
    }
    const part = { dir: 'lower', label: 'Lower', amount: '110 → 120px' };
    const row = (n: number, more: object) => ({
      n,
      mark: 'fix',
      kind: 'differs',
      title: 'T',
      detail: 'x',
      rule: 'matches-mock',
      parts: [part],
      ...more,
    });
    const st = (name: string, rows: object[]): PageState =>
      ({
        name,
        mock: { file: `${name}-mock.png`, width: 402, height: 300 },
        build: { file: `${name}-build.png`, width: 402, height: 300 },
        rows: [...rows, { n: 99, mark: 'matched', kind: 'matched', title: 'ok', detail: 'ok' }],
        checks: [{ label: 'Centring', steps: ['one', 'two'], what: 'centred', n: 2 }],
      }) as unknown as PageState;
    const states: PageState[] = [
      {
        ...st('phone-default', [
          row(1, {
            name: 'Toolbar',
            item: 'bar',
            group: 1,
            buildAt: { x: 10, y: 100, w: 300, h: 40 },
            mockAt: { x: 10, y: 90, w: 300, h: 40 },
          }),
          row(2, {
            name: 'Keywords icon',
            item: 'ico',
            group: 2,
            buildAt: { x: 20, y: 110, w: 20, h: 20 },
            mockAt: { x: 20, y: 100, w: 20, h: 20 },
          }),
          row(3, {
            kind: 'extra',
            name: 'Sort',
            item: 'sort',
            group: 3,
            parts: undefined,
            buildAt: { x: 200, y: 110, w: 40, h: 20 },
          }),
        ]),
        containerOf: (id) => (id === 'ico' ? 'bar' : undefined),
        features: {
          mock: [{ name: 'Toolbar', box: { x: 10, y: 90, w: 392, h: 210 } }],
          build: [
            { name: 'Toolbar', box: { x: 10, y: 100, w: 300, h: 40 } },
            { name: 'Sort', box: { x: 200, y: 110, w: 40, h: 20 } },
          ],
        },
      },
      st('phone-picked', [row(1, { name: 'Chip', buildAt: { x: 0, y: 10, w: 50, h: 30 } })]),
      st('desk-tags', [
        row(1, { name: 'Tag', buildAt: { x: 0, y: 10, w: 50, h: 30 } }),
        {
          n: 2,
          mark: 'fix',
          kind: 'slip',
          title: '"Tag" is hard to read',
          detail: '',
          measured: 'contrast 2.32 to 1',
          rule: 'contrast',
          item: 't',
          buildAt: { x: 120, y: 200, w: 50, h: 20 },
          contrast: {
            fg: '#aaaaaa',
            bg: '#ffffff',
            fade: 1,
            ratio: 2.32,
            need: 4.5,
            sample: 'Tag',
          },
        } as never,
      ]),
    ];
    const file = path.join(dir, 'index.html');
    writeFileSync(file, pageHtml({ title: 'Multi', states, lintOutput: '' }));
    return `file://${file}`;
  };

  onPage(
    'toggles iOS and Desktop above the whole screen, and drops the platform from the names',
    multi,
    1470,
    async (page) => {
      expect(await page.locator('#platform .seg button').allTextContents()).toEqual(['iOS', 'Desktop']);
      expect(await page.locator('#picker .seg button').allTextContents()).toEqual(['Default', 'Picked']);
      expect(await page.locator('#state-phone-default').isVisible()).toBe(true);
      expect(await page.locator('#state-desk-tags').isVisible()).toBe(false);
      await page.locator('#platform .seg button >> nth=1').click();
      expect(await page.locator('#state-desk-tags').isVisible()).toBe(true);
      expect(await page.locator('#state-phone-default').isVisible()).toBe(false);
      // a platform with one state has no picker to choose from
      expect(await page.locator('#picker').isVisible()).toBe(false);
    },
  );

  // closed cards, as their pickers are above them
  onPage(
    "switches a platform's states with its own picker, once back on it",
    multi,
    1470,
    async (page) => {
      await page.locator('#platform .seg button >> nth=1').click();
      await page.locator('#platform .seg button >> nth=0').click();
      await page.locator('#picker .seg button >> nth=1').click();
      expect(await page.locator('#state-phone-picked').isVisible()).toBe(true);
    },
    { opened: false },
  );

  it('wraps a long picker of states into rows on a phone, so no button covers another', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'pg-'));
    const states = Array.from({ length: 12 }, (_, i) => {
      const name = `screen-${i}`;
      picture(dir, `${name}-mock.png`, 402, 300);
      picture(dir, `${name}-build.png`, 402, 300);
      return {
        name,
        mock: { file: `${name}-mock.png`, width: 402, height: 300 },
        build: { file: `${name}-build.png`, width: 402, height: 300 },
        rows: [],
        checks: [],
      } as unknown as PageState;
    });
    const file = path.join(dir, 'index.html');
    writeFileSync(file, pageHtml({ title: 'Many', states, lintOutput: '' }));
    await withPage(`file://${file}`, 402, async (page) => {
      const overlaps = await page.evaluate(() => {
        const rs = Array.from(document.querySelectorAll('#picker .seg button')).map((b) => b.getBoundingClientRect());
        let n = 0;
        for (let i = 0; i < rs.length; i++)
          for (let j = i + 1; j < rs.length; j++)
            if (
              Math.min(rs[i].right, rs[j].right) - Math.max(rs[i].left, rs[j].left) > 1 &&
              Math.min(rs[i].bottom, rs[j].bottom) - Math.max(rs[i].top, rs[j].top) > 1
            )
              n++;
        return n;
      });
      expect(overlaps).toBe(0);
    });
  });

  it('opens each feature with its whole screen and one pair of buttons labelled with what they cover', async () => {
    await withPage(multi(), 402, async (page) => {
      const labels = await page.locator('.over:visible .ovh .fa').allTextContents();
      expect(labels.map((l) => l.trim())).toEqual(['Match mock: all 3 differences', 'Accept build: all 3 differences']);
      const box = await page.locator('.over:visible .ovh .grp').evaluate((e) => {
        const r = e.getBoundingClientRect();
        return { right: r.right, vw: document.documentElement.clientWidth };
      });
      expect(box.vw - box.right).toBeLessThanOrEqual(40);
    });
  });

  it('has no separate outline of the parts: the cards are the list', async () => {
    await withPage(multi(), 402, async (page) => {
      expect(await page.locator('.tree .tl').count()).toBe(0);
      expect(await page.locator('#state-phone-default .card').count()).toBeGreaterThan(0);
    });
  });

  it('says in words that a piece is not in the mock, beside the build piece, never an empty box', async () => {
    await withPage(multi(), 402, async (page) => {
      // both pictures cover the same area, so the mock shows the same place with nothing in it
      const card = page.locator('#state-phone-default .card >> nth=2');
      expect(await card.locator('figcaption').allTextContents()).toContain('Mock: nothing here');
      expect(await card.locator('.body .crop').count()).toBe(2);
      // the component as a whole is in view with its details closed: a mock and a build, side by side
      expect(await card.locator('.comp figure').count()).toBe(2);
    });
  });

  it('starts every section closed, and a tap on its heading opens it', async () => {
    await withPage(
      multi(),
      402,
      async (page) => {
        const open = () => page.evaluate(() => document.querySelectorAll('.card:not(.shut)').length);
        expect(await open()).toBe(0);
        await page.locator('.card .hd >> nth=0').click();
        expect(await open()).toBe(1);
      },
      { height: 900, opened: false },
    );
  });

  onPage('pans a zoomed picture with the mouse, and a tap anywhere on it puts it away', multi, 402, async (page) => {
    await page.locator('.over:visible figure >> nth=1').click({ timeout: 4000 });
    await page.evaluate(() => {
      (document.querySelector('.zin') as HTMLElement).style.zoom = '8';
    });
    // no buttons on it: a tap is the only way out
    expect(await page.locator('.zbar, .zb').count()).toBe(0);
    const at = async (x: number, y: number) => {
      await page.mouse.move(x, y);
      return page.evaluate(() => {
        const l = document.querySelector('.zoomer') as HTMLElement;
        return [l.scrollLeft, l.scrollWidth - l.clientWidth, l.scrollTop, l.scrollHeight - l.clientHeight];
      });
    };
    const left = await at(1, 1);
    expect(left[0]).toBeLessThanOrEqual(5);
    const right = await at(401, 600);
    expect(right[1]).toBeGreaterThan(50);
    expect(right[0]).toBeGreaterThanOrEqual(right[1] * 0.99);
    expect(right[2]).toBeGreaterThan(left[2]);
    await page.mouse.click(200, 300);
    expect(await page.locator('.zoomer').count()).toBe(0);
  });

  onPage('keeps Done pressable, and asks in the page about findings with no decision', multi, 402, async (page) => {
    expect(await page.locator('#done').evaluate((e) => (e as HTMLButtonElement).disabled)).toBe(false);
    expect(await page.locator('#doneproper').getAttribute('aria-label')).toContain('Done');
    expect(await page.locator('.snap').textContent()).toContain('snapshot from');
    await page.locator('#done').click();
    const ask = await page.locator('#ask').textContent();
    expect(ask).toContain('6 findings have no decision yet. Rebuild anyway? They stay open.');
    await page.locator('#ask .sec').click();
    expect(await page.locator('#ask').count()).toBe(0);
  });

  it.each([402, 1470])('truncates no text on the page itself at %dpx: no ellipsis, no clipped label', async (width) => {
    await withPage(multi(), width, async (page) => {
      const cut = await page.evaluate(
        () =>
          [...document.querySelectorAll('body *')].filter((e) => {
            const cs = getComputedStyle(e);
            const el = e as HTMLElement;
            return (
              (cs.textOverflow === 'ellipsis' && cs.overflowX !== 'visible') ||
              (el.matches('button,h3,b,.v') && el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== 'visible')
            );
          }).length,
      );
      expect(cut).toBe(0);
    });
  });

  onPage(
    'outlines the regions of the feature when its tab is chosen, and again when the same tab is chosen again',
    multi,
    402,
    async (page) => {
      await page.locator('#picker .seg button >> nth=0').click();
      expect(await page.locator('.over:visible .feat rect').count()).toBe(3);
      await page.locator('#picker .seg button >> nth=0').click();
      expect(await page.locator('.over:visible .feat rect').count()).toBe(3);
      // every outline lies inside its picture, a stroke's half from the edge at most
      const out = await page.evaluate(() =>
        [...document.querySelectorAll('.over .feat rect')].map((r) => {
          const svg = r.closest('svg') as SVGSVGElement;
          const b = (r as SVGGraphicsElement).getBBox();
          const box = svg.getBoundingClientRect();
          return b.x >= 0 && b.y >= 0 && b.x + b.width <= box.width + 0.5 && b.y + b.height <= box.height + 0.5;
        }),
      );
      expect(out.length).toBeGreaterThan(0);
      expect(out.every(Boolean)).toBe(true);
      // a state with no region marked outlines nothing
      await page.locator('#picker .seg button >> nth=1').click();
      expect(await page.locator('.over:visible .feat').count()).toBe(0);
    },
  );

  it('takes in a word it would otherwise cut through, or stops short of it by no more than the margin', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'crop-'));
    picture(dir, 'a-mock.png', 402, 300);
    picture(dir, 'a-build.png', 402, 300);
    const box = { x: 100, y: 100, w: 40, h: 20 };
    const state: PageState = {
      name: 'a',
      mock: { file: 'a-mock.png', width: 402, height: 300 },
      build: { file: 'a-build.png', width: 402, height: 300 },
      rows: [
        {
          n: 1,
          mark: 'fix',
          kind: 'differs',
          title: 't',
          detail: '',
          name: 'Save',
          item: 'i1',
          rule: 'matches-mock',
          buildAt: box,
          mockAt: { ...box, y: 104 },
          parts: [{ dir: 'lower', label: 'Lower', amount: '4px' }],
        } as never,
      ],
      // a long label that starts inside the crop's padded box and ends far outside it
      pieces: { build: [{ x: 144, y: 98, w: 170, h: 24 }], mock: [] },
    };
    const file = path.join(dir, 'index.html');
    writeFileSync(file, pageHtml({ title: 'Crop', states: [state], lintOutput: '' }));
    await withPage(`file://${file}`, 402, async (page) => {
      const r = await page.evaluate(() =>
        (
          window as unknown as {
            __reviewRegion: (i: number, u: number, it: number) => { x: number; w: number };
          }
        ).__reviewRegion(0, 0, 0),
      );
      // whole (to 314) or cut by at most 5px (a crop narrower than the usual floor is fine)
      expect(r.x + r.w <= 149 || r.x + r.w >= 314).toBe(true);
    });
  });

  const grouped = (): string => {
    const dir = mkdtempSync(path.join(tmpdir(), 'group-'));
    const make = (name: string): PageState => {
      picture(dir, `${name}-mock.png`, 402, 300);
      picture(dir, `${name}-build.png`, 402, 300);
      return {
        name,
        mock: { file: `${name}-mock.png`, width: 402, height: 300 },
        build: { file: `${name}-build.png`, width: 402, height: 300 },
        rows: [
          {
            n: 1,
            mark: 'fix',
            kind: 'differs',
            title: 't',
            detail: '',
            name: 'Sort',
            item: 'i1',
            rule: 'matches-mock',
            buildAt: { x: 10, y: 10, w: 40, h: 20 },
            mockAt: { x: 10, y: 14, w: 40, h: 20 },
            parts: [{ dir: 'lower', label: 'Lower', amount: '4px' }],
          } as never,
        ],
        pieces: { build: [], mock: [] },
      };
    };
    const file = path.join(dir, 'index.html');
    writeFileSync(
      file,
      pageHtml({
        title: 'Group',
        states: [make('desk-tags'), make('desk-toolbar'), make('desk-toolbar--sort-open')],
        lintOutput: '',
      }),
    );
    return `file://${file}`;
  };

  onPage('shows a screen with several states as one button and a row of its states', grouped, 1470, async (page) => {
    expect(await page.locator('#picker .seg >> nth=0').locator('button').allTextContents()).toEqual([
      'Tags',
      'Toolbar',
    ]);
    // the second row is there only on a screen with states
    expect(await page.locator('#picker .seg >> nth=1').isVisible()).toBe(false);
    await page.locator('#picker .seg >> nth=0').locator('button >> nth=1').click();
    expect(await page.locator('#picker .seg >> nth=1').locator('button').allTextContents()).toEqual([
      'Closed',
      'Sort open',
    ]);
    await page.locator('#picker .seg >> nth=1').locator('button >> nth=1').click();
    expect(await page.locator('#state-desk-toolbar--sort-open').isVisible()).toBe(true);
    expect(await page.locator('#state-desk-toolbar').isVisible()).toBe(false);
  });

  it('trims away a neighbour that is mostly outside the crop instead of pulling half of it in', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'trim-'));
    picture(dir, 'a-mock.png', 402, 300);
    picture(dir, 'a-build.png', 402, 300);
    const box = { x: 200, y: 100, w: 60, h: 30 };
    const state: PageState = {
      name: 'a',
      mock: { file: 'a-mock.png', width: 402, height: 300 },
      build: { file: 'a-build.png', width: 402, height: 300 },
      rows: [
        {
          n: 1,
          mark: 'fix',
          kind: 'differs',
          title: 't',
          detail: '',
          name: 'Sort',
          item: 'i1',
          rule: 'matches-mock',
          buildAt: box,
          mockAt: box,
          parts: [{ dir: 'wider', label: 'Wider', amount: '4px' }],
        } as never,
      ],
      // the pill to the left reaches 8px into the padded box: it is cut away, not taken in whole
      pieces: { build: [], mock: [{ x: 20, y: 98, w: 180, h: 34 }] },
    };
    const file = path.join(dir, 'index.html');
    writeFileSync(file, pageHtml({ title: 'Trim', states: [state], lintOutput: '' }));
    await withPage(`file://${file}`, 402, async (page) => {
      const r = await page.evaluate(() =>
        (
          window as unknown as {
            __reviewRegion: (i: number, u: number, it: number) => { x: number; w: number };
          }
        ).__reviewRegion(0, 0, 0),
      );
      // at most the air round the piece reaches into the neighbour, not the whole pill
      expect(r.x).toBeGreaterThanOrEqual(195);
      expect(r.x).toBeLessThanOrEqual(200);
    });
  });

  it('takes a wide note under the piece in whole, rather than cutting it', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'note-'));
    picture(dir, 'a-mock.png', 402, 300);
    picture(dir, 'a-build.png', 402, 300);
    const box = { x: 62, y: 130, w: 62, h: 17 };
    const state: PageState = {
      name: 'a',
      mock: { file: 'a-mock.png', width: 402, height: 300 },
      build: { file: 'a-build.png', width: 402, height: 300 },
      rows: [
        {
          n: 1,
          mark: 'fix',
          kind: 'differs',
          title: 't',
          detail: '',
          name: 'Label',
          item: 'i1',
          rule: 'matches-mock',
          buildAt: box,
          mockAt: box,
          parts: [{ dir: 'wider', label: 'Wider', amount: '4px' }],
        } as never,
      ],
      // a note under the label, longer than it, and a text above that must not be cut
      pieces: {
        build: [
          { x: 62, y: 148.5, w: 220, h: 15 },
          { x: 62, y: 112, w: 100, h: 15 },
          { x: 30, y: 134, w: 20, h: 22 },
          { x: 18, y: 100, w: 366, h: 18 },
        ],
        mock: [],
      },
    };
    const file = path.join(dir, 'index.html');
    writeFileSync(file, pageHtml({ title: 'Note', states: [state], lintOutput: '' }));
    await withPage(`file://${file}`, 402, async (page) => {
      const r = await page.evaluate(() =>
        (
          window as unknown as {
            __reviewRegion: (i: number, u: number, it: number, s: string) => { y: number; h: number };
          }
        ).__reviewRegion(0, 0, 0, 'build'),
      );
      const cutBelow = Math.max(0, r.y + r.h - 148.5);
      const whole = r.y + r.h >= 163.5 - 1;
      expect(whole || cutBelow <= 5).toBe(true);
    });
  });

  it('keeps a piece in the middle of its crop when a title ends where the crop would start and a button row sits below', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mid-'));
    picture(dir, 'a-mock.png', 402, 300);
    picture(dir, 'a-build.png', 402, 300);
    const box = { x: 80.5, y: 112.4, w: 40.3, h: 16 };
    const state: PageState = {
      name: 'a',
      mock: { file: 'a-mock.png', width: 402, height: 300 },
      build: { file: 'a-build.png', width: 402, height: 300 },
      rows: [
        {
          n: 1,
          mark: 'fix',
          kind: 'differs',
          title: 't',
          detail: '',
          name: 'Fewest',
          item: 'i1',
          rule: 'matches-mock',
          buildAt: box,
          mockAt: box,
          parts: [{ dir: 'bolder', label: 'Bolder', amount: '' }],
        } as never,
      ],
      // a sheet title ending just left of the usual crop, and buttons under the piece, each taller than the margin
      pieces: {
        build: [
          { x: 16, y: 73.2, w: 57.2, h: 22.4 },
          { x: 78.6, y: 136.4, w: 44, h: 47.6 },
          { x: 22.6, y: 138.2, w: 44, h: 44 },
        ],
        mock: [],
      },
    };
    const file = path.join(dir, 'index.html');
    writeFileSync(file, pageHtml({ title: 'Mid', states: [state], lintOutput: '' }));
    await withPage(`file://${file}`, 402, async (page) => {
      const r = await page.evaluate(() =>
        (
          window as unknown as {
            __reviewRegion: (i: number, u: number, it: number, s: string) => { x: number; w: number };
          }
        ).__reviewRegion(0, 0, 0, 'build'),
      );
      expect(Math.abs(r.x + r.w / 2 - (80.5 + 40.3 / 2))).toBeLessThanOrEqual(12);
    });
  });

  it('keeps a piece in the middle of its crop when a button below only just reaches into it', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mid-'));
    picture(dir, 'a-mock.png', 402, 300);
    picture(dir, 'a-build.png', 402, 300);
    const box = { x: 287.3, y: 112.4, w: 28.3, h: 16 };
    const state: PageState = {
      name: 'a',
      mock: { file: 'a-mock.png', width: 402, height: 300 },
      build: { file: 'a-build.png', width: 402, height: 300 },
      rows: [
        {
          n: 1,
          mark: 'fix',
          kind: 'differs',
          title: 't',
          detail: '',
          name: 'Most',
          item: 'i1',
          rule: 'matches-mock',
          buildAt: box,
          mockAt: box,
          parts: [{ dir: 'bolder', label: 'Bolder', amount: '' }],
        } as never,
      ],
      // a button starting a pixel inside the crop's bottom edge is cut, so doesn't excuse an off-middle crop
      pieces: {
        build: [
          { x: 279.4, y: 136.4, w: 44, h: 47.6 },
          { x: 223.4, y: 138.2, w: 44, h: 44 },
          { x: 335.4, y: 138.2, w: 44, h: 44 },
          { x: 194.6, y: 152.4, w: 12.8, h: 31.6 },
          { x: 80.5, y: 112.4, w: 40.3, h: 16 },
          { x: 16, y: 73.2, w: 57.2, h: 22.4 },
          { x: 362, y: 72.4, w: 24, h: 24 },
          { x: 22.6, y: 138.2, w: 44, h: 44 },
          { x: 78.6, y: 136.4, w: 44, h: 47.6 },
          { x: 134.6, y: 138.2, w: 44, h: 44 },
        ],
        mock: [],
      },
    };
    const file = path.join(dir, 'index.html');
    writeFileSync(file, pageHtml({ title: 'Mid', states: [state], lintOutput: '' }));
    await withPage(`file://${file}`, 402, async (page) => {
      const r = await page.evaluate(() =>
        (
          window as unknown as {
            __reviewRegion: (i: number, u: number, it: number, s: string) => { x: number; w: number };
          }
        ).__reviewRegion(0, 0, 0, 'build'),
      );
      expect(Math.abs(r.x + r.w / 2 - (287.3 + 28.3 / 2))).toBeLessThanOrEqual(12);
    });
  });

  it('draws the crop of a small piece in a row inside the row, centred on the piece, and a neighbour that overlaps the piece does not hold it back', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'inrow-'));
    picture(dir, 'a-mock.png', 402, 300);
    picture(dir, 'a-build.png', 402, 300);
    const box = { x: 29, y: 134, w: 48, h: 17 };
    const mk = (name: string, pieces: { x: number; y: number; w: number; h: number }[]) => ({
      name,
      mock: { file: 'a-mock.png', width: 402, height: 300 },
      build: { file: 'a-build.png', width: 402, height: 300 },
      rows: [
        {
          n: 1,
          mark: 'fix',
          kind: 'differs',
          title: 't',
          detail: '',
          name: 'Players',
          item: 'i1',
          rule: 'matches-mock',
          buildAt: box,
          mockAt: box,
          parts: [{ dir: 'narrower', label: 'Narrower', amount: '4px' }],
        } as never,
      ],
      pieces: { build: pieces, mock: [] },
    });
    const row = { x: 16, y: 121, w: 364, h: 44 };
    // a chip that starts inside the piece's own box: no crop of the piece can part them
    const chip = { x: 70, y: 110, w: 100, h: 30 };
    const file = path.join(dir, 'index.html');
    writeFileSync(
      file,
      pageHtml({
        title: 'InRow',
        states: [mk('a', [row]), mk('b', [row, chip])] as PageState[],
        lintOutput: '',
      }),
    );
    await withPage(`file://${file}`, 402, async (page) => {
      const [a, b] = await page.evaluate(() => {
        const f = (
          window as unknown as {
            __reviewRegion: (
              i: number,
              u: number,
              it: number,
              s: string,
            ) => { x: number; y: number; w: number; h: number };
          }
        ).__reviewRegion;
        return [f(0, 0, 0, 'build'), f(1, 0, 0, 'build')];
      });
      // inside the row (it is cut by none), and its middle within 12px of the piece's
      expect(a.x).toBeGreaterThanOrEqual(15);
      expect(a.y).toBeGreaterThanOrEqual(120);
      expect(a.y + a.h).toBeLessThanOrEqual(166);
      expect(Math.abs(a.x + a.w / 2 - 53)).toBeLessThanOrEqual(12);
      // the overlapping chip is not cut around: the crop stays as it was
      expect(Math.abs(b.x + b.w / 2 - 53)).toBeLessThanOrEqual(12);
      expect(b.w).toBeLessThanOrEqual(330);
    });
  });

  it('never cuts a sliver: a small piece gets at least 64px of picture round it, read at 2x with the mock beside the build, on the app background', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sliver-'));
    picture(dir, 'a-mock.png', 402, 300);
    picture(dir, 'a-build.png', 402, 300);
    const box = { x: 100, y: 100, w: 40, h: 8 };
    const state: PageState = {
      name: 'a',
      mock: { file: 'a-mock.png', width: 402, height: 300 },
      build: { file: 'a-build.png', width: 402, height: 300 },
      rows: [
        {
          n: 1,
          mark: 'fix',
          kind: 'differs',
          title: 't',
          detail: '',
          name: 'Arrow',
          item: 'i1',
          rule: 'matches-mock',
          buildAt: box,
          mockAt: box,
          parts: [{ dir: 'bigger', label: 'Bigger', amount: '10 → 12px' }],
        } as never,
      ],
      pieces: { build: [], mock: [] },
    };
    const file = path.join(dir, 'index.html');
    writeFileSync(file, pageHtml({ title: 'Sliver', states: [state], lintOutput: '' }));
    await withPage(`file://${file}`, 402, async (page) => {
      const m = await page.evaluate(() => {
        const r = (
          window as unknown as {
            __reviewRegion: (i: number, u: number, it: number) => { w: number; h: number };
          }
        ).__reviewRegion(0, 0, 0);
        const pair = document.querySelector('.card .pair') as HTMLElement;
        const c = pair.querySelector('.crop') as HTMLElement;
        return {
          r,
          stacked: pair.classList.contains('stk'),
          w: c.getBoundingClientRect().width,
          bg: c.style.backgroundImage,
        };
      });
      expect(m.r.h).toBeGreaterThanOrEqual(64);
      expect(m.r.w).toBeGreaterThanOrEqual(120);
      // the mock and the build sit side by side, never one over the other
      expect(m.stacked).toBe(false);
      expect(m.w * 2 + 14).toBeLessThanOrEqual(402);
      // the picture's transparent pixels show the app's dark background, not the hatching of "no picture here"
      expect(m.bg).toContain('linear-gradient');
    });
  });

  it('keeps the rows of one list one height when their words run over as many lines, however long one of them is', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rows-'));
    picture(dir, 'a-mock.png', 402, 300);
    picture(dir, 'a-build.png', 402, 300);
    const box = { x: 100, y: 100, w: 40, h: 20 };
    const long = 'a very long label that wraps over a few lines at a phone width because it says so much';
    const state: PageState = {
      name: 'a',
      mock: { file: 'a-mock.png', width: 402, height: 300 },
      build: { file: 'a-build.png', width: 402, height: 300 },
      rows: [
        {
          n: 1,
          mark: 'fix',
          kind: 'differs',
          title: 't',
          detail: '',
          name: 'Save',
          item: 'i1',
          rule: 'matches-mock',
          buildAt: box,
          mockAt: { ...box, y: 104 },
          parts: [
            { dir: 'bigger', label: 'Bigger', amount: '13 → 14px' },
            {
              dir: 'box',
              label: long,
              whole: true,
              amount: 'one two three four five six seven eight',
              check: 'Alignment',
            },
            { dir: 'smaller', label: 'Smaller', amount: '15 → 14px' },
          ],
        } as never,
      ],
    };
    const file = path.join(dir, 'index.html');
    writeFileSync(file, pageHtml({ title: 'Rows', states: [state], lintOutput: '' }));
    await withPage(`file://${file}`, 402, async (page) => {
      const m = await page.evaluate(() => {
        const rows = [...document.querySelectorAll('.card .list .lr')] as HTMLElement[];
        const lines = (r: Element) => {
          const rg = document.createRange();
          let most = 0;
          const w = document.createTreeWalker(r, NodeFilter.SHOW_TEXT);
          for (let n = w.nextNode(); n; n = w.nextNode()) {
            rg.selectNodeContents(n);
            most = Math.max(most, new Set([...rg.getClientRects()].map((q) => Math.round(q.top))).size);
          }
          return most;
        };
        return rows.map((r) => [lines(r), r.getBoundingClientRect().height]);
      });
      // every group of rows with the same number of lines is one height
      for (const [n] of m) {
        const same = m.filter((x) => x[0] === n).map((x) => x[1]);
        expect(Math.max(...same) - Math.min(...same)).toBeLessThanOrEqual(0.5);
      }
    });
  });

  // the two regions the page below outlines, as a capture measures them
  const toolbar = { name: 'Toolbar', box: { x: 20, y: 20, w: 362, h: 40 } };
  const moved = { name: 'Toolbar', box: { x: 30, y: 30, w: 342, h: 40 } };
  const sort = { name: 'Sort', box: { x: 30, y: 100, w: 80, h: 44 } };

  it.each([
    ['the mock', 'margin:20px', '', [toolbar]],
    [
      'the build',
      'margin:30px',
      '<button data-lint-feature="Sort" style="margin:0 30px;height:44px;width:80px">Sort</button>',
      [moved, sort],
    ],
  ])('measures the regions marked with data-lint-feature in real WebKit, on %s', async (_, margin, more, features) => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'feat-')), 'index.html');
    writeFileSync(
      f,
      `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px system-ui;background:#000;color:#fff"><div data-lint-feature="Toolbar" style="${margin};height:40px;background:#333">Toolbar</div>${more}`,
    );
    const { screen } = await capture(`file://${f}`, [], 402, 300, open);
    expect(screen.features).toEqual(features);
  });

  it('outlines the regions a page marks with data-lint-feature, on both pictures', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'feat-'));
    picture(dir, 'mock.png', 402, 300);
    picture(dir, 'build.png', 402, 300);
    const state: PageState = {
      name: 'phone-feat',
      mock: { file: 'mock.png', width: 402, height: 300 },
      build: { file: 'build.png', width: 402, height: 300 },
      rows: [{ n: 1, mark: 'matched', kind: 'matched', title: '1 passing check', detail: '' }],
      features: { mock: [toolbar], build: [moved, sort] },
    };
    const file = path.join(dir, 'index.html');
    writeFileSync(file, pageHtml({ title: 'Feature', states: [state], lintOutput: '' }));
    await withPage(`file://${file}`, 402, async (page) => {
      const flash = () =>
        page.evaluate(() =>
          (document.getElementById('state-phone-feat') as unknown as { __flash: () => void }).__flash(),
        );
      await flash();
      expect(await page.locator('.over:visible figure .feat').count()).toBe(2);
      expect(await page.locator('.over:visible .feat rect').count()).toBe(3);
      // chosen again, it is outlined again, not twice
      await flash();
      expect(await page.locator('.over:visible figure .feat').count()).toBe(2);
    });
  });

  onPage(
    'offers colours that read from the hex of a contrast finding, from the same maths as contrast-math',
    multi,
    402,
    async (page) => {
      await page.locator('#platform .seg button >> nth=1').click();
      await page.locator('#state-desk-tags .swb').click();
      const pop = await page.locator('#pick').textContent();
      // the dialog stands clear of the row it belongs to
      const overlap = await page.evaluate(() => {
        const row = document.querySelector('#state-desk-tags .swb')?.closest('.lr');
        const dlg = document.getElementById('pick');
        if (!row || !dlg) return true;
        const r = row.getBoundingClientRect();
        const d = dlg.getBoundingClientRect();
        return r.top < d.bottom && r.bottom > d.top;
      });
      expect(overlap).toBe(false);
      for (const o of options('#aaaaaa', '#ffffff', 4.5, 1)) expect(pop).toContain(o.hex);
      expect(pop).toContain('Pick a colour that reads (needs 4.5 to 1)');
    },
  );

  onPage("offers in the page's script what contrast-math offers", multi, 402, async (page) => {
    const mine = await page.evaluate(
      () =>
        (window as unknown as { __reviewOffers: (...a: unknown[]) => unknown }).__reviewOffers(
          '#a0a0a0',
          '#ffffff',
          4.5,
          1,
        ) as { hex: string; ratio: number }[],
    );
    expect(mine).toEqual(options('#a0a0a0', '#ffffff', 4.5, 1));
    const faded = await page.evaluate(
      () =>
        (window as unknown as { __reviewOffers: (...a: unknown[]) => unknown }).__reviewOffers(
          '#1d1d1f',
          '#ffffff',
          4.5,
          0.4,
        ) as unknown[],
    );
    expect(faded).toEqual(options('#1d1d1f', '#ffffff', 4.5, 0.4));
    // and a pair whose stronger step drops below the ratio is left out on both sides
    const dips = await page.evaluate(() =>
      (window as unknown as { __reviewOffers: (...a: unknown[]) => unknown }).__reviewOffers(
        '#930696',
        '#36e01a',
        4.5,
        0.5,
      ),
    );
    expect(dips).toEqual(options('#930696', '#36e01a', 4.5, 0.5));
  });

  onPage('says on the row where a picked colour stands', multi, 402, async (page) => {
    await page.locator('#platform .seg button >> nth=1').click();
    await page.locator('#state-desk-tags .swb').click();
    await page.locator('#pick .opt >> nth=1').click();
    expect(await page.locator('#pick').count()).toBe(0);
    // the row now says where the picked colour stands
    expect(await page.locator('#state-desk-tags .ctail').first().textContent()).toContain(
      `with your pick: ${options('#aaaaaa', '#ffffff', 4.5, 1)[1].ratio} to 1`,
    );
  });
});
