// live.ts on a real page with scripts: each condition is answered by the page's script, then
// undone. Skipped without WebKit (this repo's CI installs it).
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import type { Page } from 'playwright';
import { beforeAll, describe, expect, it } from 'vitest';
import { applying, calmed, CONDITIONS, liveStress, measureUnder, SETTLED, UNDO } from './live.ts';
import { stressFindings } from './rules.ts';
import { sharedPage } from '../../lib/test-page.ts';
import type { Condition } from './capture.ts';
import type { Screen } from './types.ts';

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

/** The page under one condition, as `liveStress` measures each. The page as it stands is measured apart. */
const under = (page: Page, condition: Condition) =>
  calmed(page, () => measureUnder(page, condition, page.viewportSize()!));

describe.skipIf(!hasBrowser)('liveStress, in a real browser', () => {
  const fresh = sharedPage({ width: 402, height: 600 });
  const open = async (body: string) => {
    const page = await fresh();
    await page.goto(file(body));
    return page;
  };

  // a keyword that runs past the row's right edge (20px in from the screen's) is cut off
  const WORDS = /Worker|Engine|Deck|Bluffing/;
  const clipped = (s: Screen) =>
    s.items
      .filter((i) => i.kind === 'text' && WORDS.test(i.label))
      .filter((i) => i.box.x + i.box.w > s.width - 20 + 0.5)
      .map((i) => i.label);

  it.each(CONDITIONS)("lets the page's own script answer %s", async (condition) => {
    expect(clipped(await under(await open(FITTED + FITTING), condition))).toEqual([]);
  });

  it('cuts the row off where no script runs, as in the frozen copy', async () => {
    // the row keeps its first fit at 200% text
    expect(clipped(await under(await open(FITTED), 'text at 200%'))).not.toEqual([]);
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
    const stressed = await under(p, condition);
    if (condition === 'a long name') {
      // put in place of the typed one, and taken back off
      expect(stressed.items.some((i) => i.label.includes('Wolfeschlegelsteinhausenberger'))).toBe(true);
    }
    if (condition === 'a 320px screen') expect(stressed.width).toBe(320);
    expect(await p.evaluate(() => document.documentElement.outerHTML)).toBe(before);
    expect(p.viewportSize()).toEqual({ width: 402, height: 600 });
    // the same nodes are back, not copies
    expect(await p.evaluate(() => document.getElementById('b') === (window as unknown as { b: unknown }).b)).toBe(true);
    expect(await p.evaluate(() => document.getElementById('__lint-calm'))).toBeNull();
  });

  // The default sequence on one fitted page: a test a condition, in order. The last is run as
  // production runs it.
  // Only the last undo leaves the script's row refitted, as it resizes the screen.
  describe('the default sequence on one fitted page', () => {
    let fitted: Page;
    let before = '';
    const html = () => fitted.evaluate(() => document.documentElement.outerHTML);
    beforeAll(async () => {
      fitted = await open(FITTED + FITTING);
      before = await html();
    });
    it.each(CONDITIONS.slice(0, -1))('runs %s', async (condition) => {
      expect(clipped(await under(fitted, condition))).toEqual([]);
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
  });

  // a page of its own, as an installed clock stays on it
  const clocked = sharedPage({ width: 402, height: 600 });
  it("lets the page's script answer where a test installed a clock, which takes requestAnimationFrame over", async () => {
    const p = await clocked();
    await p.clock.install();
    await p.goto(file(FITTED + FITTING));
    await p.clock.resume();
    const twice = await under(p, 'text at 200%');
    const counted = twice.items.find((i) => /^"\+\d+"$/.test(i.label));
    expect(counted?.label).toMatch(/\+[1-9]/);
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
    await under(p, 'text at 200%');
    expect(await p.evaluate(() => [window.scrollY, document.getElementById('tip')!.textContent])).toEqual([
      400,
      'Open',
    ]);
  });

  it('measures after its rendering updates, however restless the page is', async () => {
    const busy = await open(
      "<p id='n'>0</p><script>const tick = () => { n.textContent = String(+n.textContent + 1); requestAnimationFrame(tick); }; tick();</script>",
    );
    // read in one script, so no frame passes unless SETTLED waits for it
    const frames = await busy.evaluate(
      `(async () => { const before = Number(n.textContent); await ${SETTLED}; return Number(n.textContent) - before; })()`,
    );
    expect(frames).toBeGreaterThan(0);
  });

  it('measures after a page has answered a resize through a frame of its own', async () => {
    const page = await open(
      "<div id='box' style='width:50%'></div><p id='n'>before</p><script>new ResizeObserver(() => requestAnimationFrame(() => { n.textContent = box.clientWidth; })).observe(box)</script>",
    );
    await page.evaluate(SETTLED);
    await page.evaluate(() => (document.getElementById('box')!.style.width = '100px'));
    await page.evaluate(SETTLED);
    expect(await page.evaluate(() => document.getElementById('n')!.textContent)).toBe('100');
  });

  it('waits three rendering updates: the resize, the frame asked for, and what that frame rendered', async () => {
    const page = await open('<p>still</p>');
    const updates = await page.evaluate(`(async () => {
      const root = document.documentElement;
      const animate = root.animate.bind(root);
      let count = 0;
      root.animate = (...args) => { count += 1; return animate(...args); };
      await ${SETTLED};
      return count;
    })()`);
    // a busy machine may need more
    expect(updates).toBeGreaterThanOrEqual(3);
  });

  it('measures after a page has rendered that frame in a later task, as React does', async () => {
    const page = await open(
      "<div id='box' style='width:50%'></div><p id='n'>before</p><script>const later = new MessageChannel(); later.port1.onmessage = () => { n.textContent = box.clientWidth; }; new ResizeObserver(() => requestAnimationFrame(() => later.port2.postMessage(0))).observe(box)</script>",
    );
    await page.evaluate(SETTLED);
    // resized and read in one script, so no frame or task passes unless SETTLED waits for it
    const seen = await page.evaluate(
      `(async () => { box.style.width = '100px'; await ${SETTLED}; return n.textContent; })()`,
    );
    expect(seen).toBe('100');
  });

  it('measures after a page has rendered its answer in slices, as React does', async () => {
    const page = await open(
      `<div id="box" style="width:100px"></div><p id="n">before</p><script>
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = ({ data: left }) => {
          for (const start = performance.now(); performance.now() - start < 5; );
          if (left > 0) port2.postMessage(left - 1);
          else n.textContent = box.clientWidth;
        };
        new ResizeObserver(() => requestAnimationFrame(() => port2.postMessage(25))).observe(box);
      </script>`,
    );
    await page.evaluate(SETTLED);
    expect(await page.evaluate(() => document.getElementById('n')!.textContent)).toBe('100');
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
  const fresh = sharedPage({ width: 402, height: 600 });

  it.each(BROKEN)('finds that a page %s, and leaves it painted', async (_, condition, body, finding) => {
    const page = await fresh();
    await page.goto(file(body));
    const titles = stressFindings(await liveStress(page, [condition])).map((f) => f.title);
    expect(titles.join('\n')).toMatch(finding);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).opacity)).toBe('1');
  });
});
