// The axe scan inside the lint's capture (ci#317), in a real WebKit page: a page with a broken
// control is found, the same page mended is clean, and each finding's box sits on its element.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { capture, cropScreen } from './capture.ts';
import type { Screen } from './types.ts';

const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

const page = (body: string, head = '<title>t</title>') => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'ax-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><html lang="en"><meta charset="utf-8">${head}<body style="margin:0;font:16px system-ui;background:#fff;color:#000"><main>${body}</main>`,
  );
  return `file://${f}`;
};

describe.skipIf(!hasBrowser)('the scan in the capture, in a real browser', () => {
  it('finds a button with no name, where it sits', async () => {
    const { screen } = await capture(
      page('<h1>Hi</h1><button id="b" style="margin:30px 20px;width:60px;height:44px"></button>'),
      [],
      402,
      700,
    );
    const hit = screen.axe?.find((a) => a.rule === 'button-name');
    expect(hit).toMatchObject({ target: '#b', wcag: expect.arrayContaining(['4.1.2']) });
    expect(hit?.box).toEqual({ x: 20, y: expect.any(Number), w: 60, h: 44 });
  });

  it('is clean on a page that follows the rules', async () => {
    const { screen } = await capture(
      page('<h1>Hi</h1><button style="margin:30px 20px;width:60px;height:44px">Save</button>'),
      [],
      402,
      700,
    );
    expect(screen.axe).toEqual([]);
  });

  it("puts a scrolled page's findings at the viewport top, as it does the items", async () => {
    const { screen } = await capture(
      page(
        '<h1>Hi</h1><div style="height:900px"></div><button id="b" style="width:60px;height:44px"></button>',
      ),
      [{ scroll: 800 }],
      402,
      700,
    );
    const hit = screen.axe?.find((a) => a.rule === 'button-name');
    expect(hit?.box.y).toBeGreaterThan(0);
    expect(hit?.box.y).toBeLessThan(700);
  });

  it("cuts a component's findings to the component, with its corner as 0,0", async () => {
    const { screen } = await capture(
      page(
        '<h1>Hi</h1><div id="c" style="margin:100px 30px;width:200px;height:80px"><button id="b" style="margin:10px;width:60px;height:44px"></button></div><button id="out" style="width:60px;height:44px"></button>',
      ),
      [],
      402,
      700,
      undefined,
      '#c',
    );
    expect(screen.axe?.map((a) => a.target)).toEqual(['#b']);
    const box = screen.axe?.[0].box;
    expect(box).toMatchObject({ x: 10, w: 60, h: 44 });
    expect(box?.y).toBeCloseTo(10, 0);
  });
});

describe('cropScreen with a scan', () => {
  const base: Screen = { width: 402, height: 800, items: [], axe: [] };
  const h = (x: number, y: number) => ({
    rule: 'r',
    wcag: [],
    help: 'h',
    target: 't',
    box: { x, y, w: 10, h: 10 },
  });
  it('drops what lies outside the component and leaves none out when the page was not scanned', () => {
    const crop = { x: 100, y: 100, w: 50, h: 50, sx: 0, sy: 0 };
    const out = cropScreen({ ...base, axe: [h(110, 110), h(300, 300)] }, crop, 800);
    expect(out.axe).toEqual([h(10, 10)]);
    expect(cropScreen({ ...base, axe: undefined }, crop, 800)).not.toHaveProperty('axe');
  });
});
