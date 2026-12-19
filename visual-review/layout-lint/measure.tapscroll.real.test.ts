// A control inside a sideways scroller is probed after the scroller moves it into view, but its tap
// area is reported around the place it was measured: the box it has in the answer. (Before, the
// reach was added to the moved box, so two buttons in a scroller got one shared, shifted tap area.)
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

describe.skipIf(!hasBrowser)('a control in a sideways scroller, in a real browser', () => {
  it('has a tap area around its own box, not around where it was scrolled to', async () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'tapscroll-')), 'index.html');
    writeFileSync(
      f,
      `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px system-ui;background:#000;color:#fff">
<div style="display:flex;gap:8px;width:300px;overflow-x:auto;padding:10px 0">
<button style="flex:none;width:200px;height:44px">First</button>
<button style="flex:none;width:200px;height:44px">Second</button>
<button style="flex:none;width:200px;height:44px">Third</button></div>`,
    );
    const { screen } = await capture(`file://${f}`, [], 402, 300);
    for (const label of ['"First"', '"Second"', '"Third"']) {
      const it = screen.items.find((i) => i.label === label)!;
      if (!it.tap) continue;
      expect(it.tap.x).toBeLessThanOrEqual(it.box.x + 0.5);
      expect(it.tap.x + it.tap.w).toBeGreaterThanOrEqual(it.box.x + it.box.w - 0.5);
      expect(it.tap.y).toBeLessThanOrEqual(it.box.y + 0.5);
    }
    const tapXs = screen.items.filter((i) => i.tap).map((i) => Math.round(i.tap!.x));
    expect(new Set(tapXs).size).toBe(tapXs.length);
  });
});
