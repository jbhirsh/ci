// Speed, in a real browser: a piece that starts below the first screen is left out of the answer, so the page is not
// scrolled to it and probed (the largest cost of a long page). One on the screen is still measured, tap area and all.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { capture } from './capture.ts';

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
    const { screen } = await capture(`file://${f}`, [watch], 402, 300);
    const labels = screen.items.map((i) => i.label);
    expect(labels).toContain('"On screen"');
    expect(labels).not.toContain('"Far below"');
    expect(screen.items.find((i) => i.label === '"On screen"')?.tap).toBeDefined();
  });
});
