// live.ts on a real page, with its scripts running: each harder condition answered by the page's
// own script, and taken back off so the page ends as it began. Skipped where WebKit isn't installed
// (this repo's CI installs it).
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applying, liveStress, SETTLED, UNDO } from './live.ts';

const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

// a row of keywords that fits by script, as an app's does: the words that don't fit are hidden
// and a "+N" counts them, again whenever the row's size changes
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

  it("lets the page's own script answer each condition, where its frozen copy can't", async () => {
    // a keyword that runs past the row's right edge (20px in from the screen's) is cut off
    const WORDS = /Worker|Engine|Deck|Bluffing/;
    const clipped = (s: Awaited<ReturnType<typeof liveStress>>) =>
      s.flatMap((c) =>
        c.build.items
          .filter((i) => i.kind === 'text' && WORDS.test(i.label))
          .filter((i) => i.box.x + i.box.w > c.build.width - 20 + 0.5)
          .map((i) => `${c.condition}: ${i.label}`),
      );
    const live = await liveStress(await open(FITTED + FITTING));
    expect(live.map((s) => s.condition)).toEqual([
      'text at 200%',
      'text spacing (WCAG 1.4.12)',
      'text twice as long',
      'a long name',
      'a 320px screen',
    ]);
    expect(clipped(live)).toEqual([]);
    // the same row with no script (as the frozen copy has it) keeps its first fit, and is cut off
    // at 200% text
    expect(clipped(await liveStress(await open(FITTED)))).not.toEqual([]);
    await page.close();
  });

  it('ends with the page exactly as it began, its size too', async () => {
    const p = await open(
      `${FITTED}<p style="font-size:20px">Two words</p><h2 data-lint-input>Ada <b id="b">L</b></h2>${FITTING}`,
    );
    const before = await p.evaluate(() => document.documentElement.outerHTML);
    const bold = await p.evaluate(() => {
      (window as unknown as { b: unknown }).b = document.getElementById('b');
      return true;
    });
    expect(bold).toBe(true);
    const stress = await liveStress(p);
    // the long name was put in place of the typed one, and taken back off
    const named = stress.find((s) => s.condition === 'a long name')!;
    expect(named.build.items.some((i) => i.label.includes('Wolfeschlegelsteinhausenberger'))).toBe(true);
    expect(stress.find((s) => s.condition === 'a 320px screen')!.build.width).toBe(320);
    expect(await p.evaluate(() => document.documentElement.outerHTML)).toBe(before);
    expect(p.viewportSize()).toEqual({ width: 402, height: 600 });
    // the very nodes are back, not copies of them
    expect(await p.evaluate(() => document.getElementById('b') === (window as unknown as { b: unknown }).b)).toBe(true);
    expect(await p.evaluate(() => document.getElementById('__lint-calm'))).toBeNull();
    await p.close();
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
    const stress = await liveStress(p);
    const twice = stress.find((s) => s.condition === 'text at 200%')!;
    const counted = twice.build.items.find((i) => /^"\+\d+"$/.test(i.label));
    expect(counted?.label).toMatch(/\+[1-9]/);
    await p.close();
  });

  it("keeps the conditions' scrolls from the page, and puts the page back where it was", async () => {
    const p = await open(
      `<div style="height:3000px"><p style="width:300px">${'Words that grow larger and move what is below them. '.repeat(30)}</p><p id="tip">Open</p></div><script>addEventListener('scroll', () => { document.getElementById('tip').textContent = 'Closed'; });</script>`,
    );
    // a scroll is told at the next frame: wait for it, so the page's own listener (added first) has
    // seen the test's scroll before the fresh start below
    await p.evaluate(
      () =>
        new Promise((seen) => {
          addEventListener('scroll', seen, { once: true });
          window.scrollTo(0, 400);
        }),
    );
    await p.evaluate(() => (document.getElementById('tip')!.textContent = 'Open'));
    await liveStress(p);
    expect(await p.evaluate(() => [window.scrollY, document.getElementById('tip')!.textContent])).toEqual([
      400,
      'Open',
    ]);
    await p.close();
  });

  it('measures a page that never rests after sixty frames, and a quiet one after two', async () => {
    const quiet = await open('<p>still</p>');
    expect(await quiet.evaluate(SETTLED)).toBe(2);
    await quiet.close();
    const busy = await open(
      "<p id='n'>0</p><script>const tick = () => { n.textContent = String(+n.textContent + 1); requestAnimationFrame(tick); }; tick();</script>",
    );
    expect(await busy.evaluate(SETTLED)).toBe(60);
    await busy.close();
  });
});
