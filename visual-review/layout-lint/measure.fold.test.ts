// Speed, in a real browser: a piece below the first screen is left out, unscrolled and unprobed. That is the
// biggest long-page cost. On-screen ones are fully measured.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { tapArea } from './rules-align.ts';
import { sharedCapture } from './test-capture.ts';

const read = sharedCapture();
const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

describe.skipIf(!hasBrowser)('a long page, in a real browser', () => {
  it('never scrolls to a control below the first screen, and still measures one on it', async () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'fold-')), 'index.html');
    writeFileSync(
      f,
      `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px system-ui;background:#000;color:#fff">

<button id="far" style="position:absolute;top:1500px;left:20px;height:32px">Far below</button>
<button id="near" style="display:block;margin:20px;height:32px">On screen</button>`,
    );
    // the page's scrolling is watched by a step, which runs in the page before it is measured
    const watch = {
      run: "const o = Element.prototype.scrollIntoView; Element.prototype.scrollIntoView = function (...a) { if (this.id === 'far') document.getElementById('near').textContent = 'Scrolled to the far one'; return o.apply(this, a); }",
    };
    const { screen } = await read(`file://${f}`, { steps: [watch], height: 300 });
    const labels = screen.items.map((i) => i.label);
    expect(labels).toContain('"On screen"');
    expect(labels).not.toContain('"Far below"');
    expect(screen.items.find((i) => i.label === '"On screen"')?.tap).toBeDefined();
  });

  it('knows a link of a sentence the fold cuts, and still flags a small link that is in none', async () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'fold-')), 'index.html');
    writeFileSync(
      f,
      `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px/20px system-ui;background:#000;color:#fff">

<p style="position:absolute;top:270px;left:20px;margin:0;width:200px">Take a <a href="#a">road</a> and then place it on the board, beside any other piece of yours</p>
<div style="position:absolute;top:270px;left:240px;width:60px;height:60px"><a href="#b">Rules</a></div>`,
    );
    const { screen } = await read(`file://${f}`, { height: 300 });
    expect(screen.items.map((i) => i.label).filter((l) => l.includes('Take a'))).toEqual([]);
    expect(tapArea(screen).map((x) => x.title)).toEqual(['"Rules" is too small to tap easily']);
  });
});
