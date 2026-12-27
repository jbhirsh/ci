// live.ts on a real page with scripts: each condition is answered by the page's script, then
// undone. Skipped without WebKit (this repo's CI installs it).
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applying, CONDITIONS, liveStress, SETTLED, settledWithin, UNDO } from './live.ts';
import { stressFindings } from './rules.ts';
import type { Condition } from './capture.ts';

const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

// a row of keywords fitted by script, as apps do: overflow words hide behind a "+N", recounted on
// each resize
const FITTED = `<div id="row" style="margin:20px;height:20px;display:flex;gap:6px;overflow:hidden;white-space:nowrap">
  <span>Worker placement</span><span>Engine building</span><span>Deck building</span><span>Bluffing</span><b id="more"></b>
</div>`;
const FITTING = `<script>
  const row = document.getElementById('row');
  const more = document.getElementById('more');
  const fit = () => {
    const words = [...row.querySelectorAll('span')];
    words.forEach((w) => (w.hidden = false));
    more.textContent = '+0';
    let hidden = 0;
    for (let i = words.length - 1; i >= 0 && row.scrollWidth > row.clientWidth; i--) {
      words[i].hidden = true;
      hidden += 1;
      more.textContent = '+' + hidden;
    }
    more.hidden = hidden === 0;
  };
  new ResizeObserver(fit).observe(row);
  fit();
</script>`;

const file = (body: string) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'live-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px system-ui;background:#000;color:#fff">${body}`,
  );
  return `file://${f}`;
};

describe.skipIf(!hasBrowser)('liveStress, in a real browser', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await webkit.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });
  const open = async (body: string) => {
    page = await browser.newPage({ viewport: { width: 402, height: 600 } });
    await page.goto(file(body));
    return page;
  };

  // a keyword that runs past the row's right edge (20px in from the screen's) is cut off
  const WORDS = /Worker|Engine|Deck|Bluffing/;
  const clipped = (s: Awaited<ReturnType<typeof liveStress>>) =>
    s.flatMap((c) =>
      c.build.items
        .filter((i) => i.kind === 'text' && WORDS.test(i.label))
        .filter((i) => i.box.x + i.box.w > c.build.width - 20 + 0.5)
        .map((i) => `${c.condition}: ${i.label}`),
    );

  it.each(CONDITIONS)("lets the page's own script answer %s", async (condition) => {
    const live = await liveStress(await open(FITTED + FITTING), [condition]);
    expect(live.map((s) => s.condition)).toEqual([condition]);
    expect(clipped(live)).toEqual([]);
    await page.close();
  });

  it('cuts the row off where no script runs, as in the frozen copy', async () => {
    // the row keeps its first fit at 200% text
    expect(clipped(await liveStress(await open(FITTED), ['text at 200%']))).not.toEqual([]);
    await page.close();
  });

  it.each(CONDITIONS)('ends with the page exactly as it began after %s', async (condition) => {
    // the fitting script only hears a resize of its row, which the narrow screen's undoing is
    const script = condition === 'a 320px screen' ? FITTING : '';
    const p = await open(
      `${FITTED}<p style="font-size:20px">Two words</p><h2 data-lint-input>Ada <b id="b">L</b></h2>${script}`,
    );
    const before = await p.evaluate(() => document.documentElement.outerHTML);
    const bold = await p.evaluate(() => {
      (window as unknown as { b: unknown }).b = document.getElementById('b');
      return true;
    });
    expect(bold).toBe(true);
    const [stressed] = await liveStress(p, [condition]);
    if (condition === 'a long name') {
      // put in place of the typed one, and taken back off
      expect(stressed.build.items.some((i) => i.label.includes('Wolfeschlegelsteinhausenberger'))).toBe(true);
    }
    if (condition === 'a 320px screen') expect(stressed.build.width).toBe(320);
    expect(await p.evaluate(() => document.documentElement.outerHTML)).toBe(before);
    expect(p.viewportSize()).toEqual({ width: 402, height: 600 });
    // the same nodes are back, not copies
    expect(await p.evaluate(() => document.getElementById('b') === (window as unknown as { b: unknown }).b)).toBe(true);
    expect(await p.evaluate(() => document.getElementById('__lint-calm'))).toBeNull();
    await p.close();
  });

  // The default sequence, as production runs it, on one fitted page: a test a condition, in order.
  // Only the last undo leaves the script's row refitted, as it resizes the screen.
  describe('the default sequence on one fitted page', () => {
    let fitted: Page;
    let before = '';
    const html = () => fitted.evaluate(() => document.documentElement.outerHTML);
    beforeAll(async () => {
      fitted = await open(FITTED + FITTING);
      before = await html();
    });
    afterAll(async () => {
      await fitted?.close();
    });
    it.each(CONDITIONS.slice(0, -1))('runs %s', async (condition) => {
      expect((await liveStress(fitted, [condition])).map((s) => s.condition)).toEqual([condition]);
    });
    it('ends with the page as it began after the last one', async () => {
      await liveStress(fitted, CONDITIONS.slice(-1));
      expect(await html()).toBe(before);
    });
  });

  it("keeps a value the page's own script wrote after the condition did", async () => {
    const p = await open('<p id="t" style="color:red">one two</p>');
    await p.evaluate(
      applying(
        "document.getElementById('t').firstChild.data = 'one two one two'; document.getElementById('t').style.color = 'blue'",
      ),
    );
    await p.evaluate(() => {
      document.getElementById('t')!.firstChild!.textContent = 'the page wrote this';
      document.getElementById('t')!.style.color = 'green';
    });
    await p.evaluate(UNDO);
    expect(await p.evaluate(() => document.getElementById('t')!.outerHTML)).toBe(
      '<p id="t" style="color: green;">the page wrote this</p>',
    );
    // and a second undo, with nothing recorded, changes nothing
    expect(await p.evaluate(UNDO)).toBe(true);
    await p.close();
  });

  it("lets the page's script answer where a test installed a clock, which takes requestAnimationFrame over", async () => {
    const p = await browser.newPage({ viewport: { width: 402, height: 600 } });
    await p.clock.install();
    await p.goto(file(FITTED + FITTING));
    await p.clock.resume();
    const stress = await liveStress(p, ['text at 200%']);
    const twice = stress.find((s) => s.condition === 'text at 200%')!;
    const counted = twice.build.items.find((i) => /^"\+\d+"$/.test(i.label));
    expect(counted?.label).toMatch(/\+[1-9]/);
    await p.close();
  });

  it("keeps the conditions' scrolls from the page, and puts the page back where it was", async () => {
    const p = await open(
      `<div style="height:3000px"><p style="width:300px">${'Words that grow larger and move what is below them. '.repeat(30)}</p><p id="tip">Open</p></div><script>addEventListener('scroll', () => { document.getElementById('tip').textContent = 'Closed'; });</script>`,
    );
    // a scroll is told next frame: wait, so the page's earlier listener sees the test's scroll
    // before the fresh start
    await p.evaluate(
      () =>
        new Promise((seen) => {
          addEventListener('scroll', seen, { once: true });
          window.scrollTo(0, 400);
        }),
    );
    await p.evaluate(() => (document.getElementById('tip')!.textContent = 'Open'));
    await liveStress(p, ['text at 200%']);
    expect(await p.evaluate(() => [window.scrollY, document.getElementById('tip')!.textContent])).toEqual([
      400,
      'Open',
    ]);
    await p.close();
  });

  it('measures a quiet page after two frames, with a cap of sixty', async () => {
    expect(SETTLED).toBe(settledWithin(60));
    const quiet = await open('<p>still</p>');
    expect(await quiet.evaluate(SETTLED)).toBe(2);
    await quiet.close();
  });

  it('measures a page that never rests at its cap of frames', async () => {
    const busy = await open(
      "<p id='n'>0</p><script>const tick = () => { n.textContent = String(+n.textContent + 1); requestAnimationFrame(tick); }; tick();</script>",
    );
    // a lower cap, as sixty frames take a second
    expect(await busy.evaluate(settledWithin(10))).toBe(10);
    await busy.close();
  });
});

// Four ways a stressed screen fails, each on a page that breaks it. Stressed screens are measured
// unpainted and mostly unpictured, and these findings must survive that.
const BROKEN: [string, Condition, string, RegExp][] = [
  [
    'runs off the screen',
    'a 320px screen',
    '<div style="margin-left:200px;width:180px;height:44px">Wide note</div>',
    /a 320px screen: .*runs off the edge/,
  ],
  [
    'is cut short',
    'text at 200%',
    '<div style="width:90px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">Short label</div>',
    /text at 200%: .*is cut short/,
  ],
  [
    'is hidden by its box',
    'text at 200%',
    '<div style="height:20px;overflow:hidden"><p style="margin:0">One line</p></div>',
    /text at 200%: .*partly hidden/,
  ],
  [
    'has words running into a button',
    'text at 200%',
    '<div style="position:relative;height:44px"><span style="position:absolute;left:0;top:10px;white-space:nowrap">A note about it</span><button style="position:absolute;left:120px;top:0;width:60px;height:44px">Go</button></div>',
    /text at 200%: .*runs into/,
  ],
];

describe.skipIf(!hasBrowser)('liveStress on broken pages', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await webkit.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it.each(BROKEN)('finds that a page %s, and leaves it painted', async (_, condition, body, finding) => {
    const page = await browser.newPage({ viewport: { width: 402, height: 600 } });
    await page.goto(file(body));
    const titles = stressFindings(await liveStress(page as never, [condition])).map((f) => f.title);
    expect(titles.join('\n')).toMatch(finding);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).opacity)).toBe('1');
    await page.close();
  });
});
