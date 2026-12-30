// The axe scan inside the lint's capture (ci#317), in real WebKit. Broken is found, mended is
// clean, and boxes sit on elements.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { cropScreen } from './capture.ts';
import { checkCount } from './rules.ts';
import { lintState } from './state.ts';
import type { Screen } from './types.ts';
import { sharedCapture } from './test-capture.ts';

const read = sharedCapture({ axeInWindow: true });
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

// lintState over the shared page, with what lintState asks of a capture (a scan, unless told not to).
const lintShared = (input: Parameters<typeof lintState>[0]) =>
  lintState({ ...input, height: 300 }, (...[url, steps, width, height, , scope, , , , condition, , axe = true]) =>
    read(url, { steps, width, height, scope, condition, axe, ink: true }),
  );

const out = () => mkdtempSync(path.join(tmpdir(), 'ax-out-'));

describe.skipIf(!hasBrowser)('the scan in the capture, in a real browser', () => {
  it('finds a button with no name, where it sits', async () => {
    const { screen } = await read(
      page('<h1>Hi</h1><button id="b" style="margin:30px 20px;width:60px;height:44px"></button>'),
      { axe: true, height: 300 },
    );
    const hit = screen.axe?.find((a) => a.rule === 'button-name');
    expect(hit).toMatchObject({ target: '#b', wcag: expect.arrayContaining(['4.1.2']) as unknown });
    expect(hit?.box).toEqual({ x: 20, y: expect.any(Number) as unknown, w: 60, h: 44 });
  });

  const bare = () => page('<h1>Hi</h1><button style="margin:30px 20px;width:60px;height:44px"></button>');

  it('counts the scan as a check', async () => {
    const scanned = await lintShared({ name: 'scanned', out: out(), url: bare(), stress: [] });
    expect(scanned.findings.map((f) => f.rule)).toContain('axe');
    expect(scanned.checked - checkCount({ ...scanned.build, axe: undefined })).toBe(1);
  });

  it('scans nothing when told not to, and counts no scan', async () => {
    const skipped = await lintShared({ name: 'skipped', out: out(), url: bare(), stress: [], axe: false });
    expect(skipped.findings.map((f) => f.rule)).not.toContain('axe');
    expect(skipped.build).not.toHaveProperty('axe');
    expect(skipped.checked).toBe(checkCount(skipped.build));
  });

  it('is clean on a page that follows the rules', async () => {
    const { screen } = await read(
      page('<h1>Hi</h1><button style="margin:30px 20px;width:60px;height:44px">Save</button>'),
      { axe: true, height: 300 },
    );
    expect(screen.axe).toEqual([]);
  });

  it("puts a scrolled page's findings at the viewport top, as it does the items", async () => {
    const { screen } = await read(
      page('<h1>Hi</h1><div style="height:900px"></div><button id="b" style="width:60px;height:44px"></button>'),
      { axe: true, steps: [{ scroll: 800 }], height: 300 },
    );
    const hit = screen.axe?.find((a) => a.rule === 'button-name');
    expect(hit?.box.y).toBeGreaterThan(0);
    expect(hit?.box.y).toBeLessThan(300);
  });

  it("cuts a component's findings to the component, with its corner as 0,0", async () => {
    const { screen } = await read(
      page(
        '<h1>Hi</h1><div id="c" style="margin:100px 30px;width:200px;height:80px"><button id="b" style="margin:10px;width:60px;height:44px"></button></div><button id="out" style="width:60px;height:44px"></button>',
      ),
      { axe: true, scope: '#c', height: 300 },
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

describe.skipIf(!hasBrowser)('a small target that something covers, in a real browser', () => {
  // Two 12px buttons side by side break target-size. Each case puts something over them, or not.
  const small = (name: string, style = '') =>
    `<button id="${name}" aria-label="${name}" style="width:12px;height:12px;padding:0;border:0;background:#000;${style}"></button>`;
  const pair = `${small('x')}${small('y')}`;
  const cover = (style: string) => `<div style="position:fixed;left:0;right:0;background:#ddd;${style}"></div>`;
  const modal = (style: string) =>
    `<div><div role="dialog" aria-modal="true" aria-label="s" style="position:fixed;left:0;right:0;background:#fff;${style}"></div></div>`;
  const sized = async (body: string) =>
    (await read(page(`<h1>Hi</h1>${body}`), { axe: true, height: 300 })).screen.axe
      ?.filter((a) => a.rule === 'target-size')
      .map((a) => a.target);

  it.each([
    ['nothing over them', pair],
    [
      'only a bar they can be scrolled clear of',
      `<div style="height:190px"></div>${pair}<div style="height:900px"></div>${cover('bottom:0;height:100px')}`,
    ],
    [
      'only their place below a scrolled box',
      `<div style="height:100px;overflow:auto"><div style="height:400px"></div>${pair}</div>`,
    ],
    [
      'their own label over them',
      `<label>${pair.replace(/<button/g, '<span style="position:relative;display:inline-block"><button').replace(/<\/button>/g, '</button></span>')}</label>`,
    ],
  ])('reports a target under 24px with %s', async (_, body) => {
    expect(await sized(body)).toEqual(expect.arrayContaining(['#y']));
  });

  it('reports a target under 24px that a modal covers only in part', async () => {
    // the sheet starts 4px down the buttons, over their centres
    const body = `<div style="position:absolute;left:0;top:100px;display:flex">${pair}</div>${modal('top:104px;bottom:0')}`;
    expect(await sized(body)).toEqual(['#x', '#y']);
  });

  it('leaves out a target every point of which something covers, as behind a sheet', async () => {
    const sheet = `<div style="position:fixed;inset:0;background:rgba(0,0,0,.6)">
<div role="dialog" aria-modal="true" aria-label="s" style="position:absolute;left:0;right:0;bottom:0;height:200px;background:#fff"></div></div>`;
    expect(await sized(`${pair}${sheet}`)).toEqual([]);
  });

  it('reports a target wholly under something that is no modal', async () => {
    expect(await sized(`${pair}${cover('top:0;bottom:0')}`)).toEqual(['#x', '#y']);
  });

  it.each(['display:none', 'visibility:hidden'])(
    'reports a target under a bar holding a modal with %s',
    async (hidden) => {
      const bar = `<div style="position:fixed;inset:0;background:#ddd"><div role="dialog" aria-modal="true" aria-label="s" style="${hidden}"></div></div>`;
      expect(await sized(`${pair}${bar}`)).toEqual(['#x', '#y']);
    },
  );

  it('leaves out a covered target running past the bottom of the screen', async () => {
    const body = `<div style="position:fixed;left:0;top:292px">${pair}</div>${modal('bottom:0;height:100px')}`;
    expect(await sized(body)).toEqual([]);
  });

  it('puts every scroll back after looking', async () => {
    const { screen, scrollY } = await read(
      page(
        `<h1>Hi</h1><div style="height:900px"></div><div id="box" style="height:100px;overflow:auto"><div style="height:400px"></div>${pair}</div><div style="height:900px"></div>`,
      ),
      { axe: true, steps: [{ scroll: 300 }], height: 300 },
    );
    expect(scrollY).toBe(300);
    // the buttons, scrolled out of their box, are still where they were: far below the screen
    const y = screen.axe?.find((a) => a.target === '#x')?.box.y;
    expect(y).toBeGreaterThan(300);
  });
});
