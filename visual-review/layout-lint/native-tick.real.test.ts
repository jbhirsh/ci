// The native-tick rule in WebKit. A native tick sits off centre; a radio's dot and a dash don't.
// Then what the rule flags and what it leaves alone.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import type { Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launch } from './capture.ts';
import { readPng } from './png.ts';
import { nativeTick } from './rules-paint.ts';
import { sharedCapture } from './test-capture.ts';
import type { Finding, Item, Screen } from './types.ts';

const read = sharedCapture();
const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

const CSS =
  'body{margin:0;padding:16px;font:14px system-ui}label{display:flex;gap:12px;align-items:center;min-height:44px}' +
  'input{width:22px;height:22px;margin:0;accent-color:#0a7aff}' +
  '.own{appearance:none;border:2px solid #555;border-radius:6px}.own:checked{background:#0a7aff}' +
  '.sr{position:absolute;width:1px;height:1px;overflow:hidden}.clear{opacity:0}';

const row = (name: string, input: string) => `<label><input aria-label="${name}" ${input}>${name}</label>`;

const BODY = [
  row('ticked box', 'type="checkbox" checked'),
  row('locked box', 'type="checkbox" checked disabled'),
  row('empty box', 'type="checkbox"'),
  row('part ticked box', 'type="checkbox" checked id="some"'),
  row('chosen radio', 'type="radio" checked'),
  row('a switch', 'type="checkbox" switch checked'),
  row('drawn box', 'type="checkbox" class="own" checked'),
  row('spoken only', 'type="checkbox" class="sr" checked'),
  row('see-through', 'type="checkbox" class="clear" checked'),
  row('allowed box', 'type="checkbox" checked data-lint-ok="native-tick: the system control is the point"'),
].join('');

/** The room left and right of the white mark inside a 22px control, in CSS px, read at 4x. */
async function room(page: Page, id: string): Promise<{ left: number; right: number }> {
  const { width, height, data } = readPng(await page.locator(id).screenshot());
  const step = data.length / (width * height);
  const white = (x: number, y: number) => [0, 1, 2].every((i) => data[(y * width + x) * step + i] > 235);
  // the page is black, so the mark is the only white
  const columns: number[] = [];
  for (let x = 0; x < width; x++) for (let y = 0; y < height; y++) if (white(x, y)) columns.push(x);
  return { left: Math.min(...columns) / 4, right: (width - 1 - Math.max(...columns)) / 4 };
}

describe.skipIf(!hasBrowser)('the marks WebKit draws', () => {
  let browser: Awaited<ReturnType<typeof launch>>;
  let page: Page;
  beforeAll(async () => {
    browser = await launch();
    page = (await browser.newPage({
      viewport: { width: 200, height: 200 },
      deviceScaleFactor: 4,
      colorScheme: 'light',
    })) as unknown as Page;
    await page.setContent(
      `<style>${CSS}body{background:#000}</style><input id="tick" type="checkbox" checked>` +
        '<input id="dot" type="radio" checked><input id="dash" type="checkbox">',
    );
    await page.locator('#dash').evaluate((e: HTMLInputElement) => (e.indeterminate = true));
  });
  afterAll(() => browser?.close());

  it('puts a tick off centre', async () => {
    const { left, right } = await room(page, '#tick');
    expect(left - right).toBeGreaterThan(2);
  });

  it.each(['#dot', '#dash'])('centres %s', async (id) => {
    const { left, right } = await room(page, id);
    expect(Math.abs(left - right)).toBeLessThanOrEqual(0.5);
  });
});

describe.skipIf(!hasBrowser)('a tick the browser draws', () => {
  let found: Finding[];
  // one page holds every case, so WebKit is read once for the file
  beforeAll(async () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'native-tick-')), 'index.html');
    const part = `onload='document.getElementById("some").indeterminate = true'`;
    writeFileSync(f, `<!doctype html><meta charset="utf-8"><style>${CSS}</style><body ${part}>${BODY}`);
    const { screen } = await read(`file://${f}`);
    found = nativeTick(screen);
  });

  const titles = (severity: Finding['severity']) => found.filter((x) => x.severity === severity).map((x) => x.title);

  it('is flagged on a ticked box, locked or not', () => {
    expect(titles('fix')).toEqual([
      '"ticked box" shows the browser\'s own tick, which sits off centre',
      '"locked box" shows the browser\'s own tick, which sits off centre',
    ]);
  });

  it('is left alone otherwise, and can be marked deliberate', () => {
    expect(found).toHaveLength(3);
    expect(titles('deliberate')).toEqual(['"allowed box" shows the browser\'s own tick, which sits off centre']);
  });
});

describe('the native tick rule', () => {
  const item: Item = { id: 'a', label: '"Won"', kind: 'control', box: { x: 0, y: 0, w: 22, h: 22 } };
  const of = (extra: Partial<Item>) =>
    nativeTick({ width: 402, height: 874, items: [{ ...item, ...extra }] } as Screen);

  it('says what is wrong and how to fix it', () => {
    expect(of({ nativeTick: true })).toMatchObject([
      {
        rule: 'native-tick',
        severity: 'fix',
        item: 'a',
        title: '"Won" shows the browser\'s own tick, which sits off centre',
        measured: 'WebKit draws a native tick against the right edge of its box: set appearance: none and draw it',
      },
    ]);
  });

  it('passes a control without one', () => {
    expect(of({})).toEqual([]);
  });
});
