// The two phone spacing rules on real pages (ci#399): what each flags, and what it leaves alone.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { Step } from './types.ts';
import { oneRule, sharedCapture } from './test-capture.ts';

const read = sharedCapture();
const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

const CSS =
  'body{margin:0;padding:16px;font:14px system-ui;background:#000;color:#fff}p,h1{margin:0 0 8px}' +
  'button{display:block;width:100%;height:44px;border:0;border-radius:8px;background:#0a7aff;color:#fff}' +
  '.card{background:#222;border-radius:12px;padding:16px}';

async function found(body: string, rule: 'dead-band' | 'thumb-zone', width = 402, steps: Step[] = [], height = 681) {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'spacing-')), 'index.html');
  writeFileSync(f, `<!doctype html><meta charset="utf-8"><style>${CSS}</style><body>${body}`);
  const { screen } = await read(`file://${f}`, { steps, width, height });
  return oneRule(screen, rule).map((x) => x.severity);
}

const gap = (px: number) => `<div style="height:${px}px"></div>`;

describe.skipIf(!hasBrowser)('a big empty gap on a phone', () => {
  const rule = 'dead-band';
  /** The rule on a screen just tall enough for these pages. */
  const gaps = (body: string, width = 402) => found(body, rule, width, [], 300);
  it.each([
    ['between two things', `<p>Top</p>${gap(60)}<p>Bottom</p>`],
    ['inside a box', `<div class="card"><p>Top</p>${gap(60)}<p>Bottom</p></div>`],
  ])('is flagged %s', async (_, body) => {
    expect(await gaps(body)).toEqual(['fix']);
  });

  it.each([
    ['a small gap', `<p>Top</p>${gap(30)}<p>Bottom</p>`, 402],
    ['room under the last thing', '<p>Only</p>', 402],
    ['a box’s own padding', '<p>Top</p><div class="card" style="padding:80px 16px"><p>Middle</p></div>', 402],
    ['a wide screen', `<p>Top</p>${gap(60)}<p>Bottom</p>`, 521],
  ])('is not %s', async (_, body, width) => {
    expect(await gaps(body, width)).toEqual([]);
  });

  it.each([
    ['a drawing', '<div style="height:120px;border-radius:50%;background:conic-gradient(red,blue)"></div>'],
    ['a tinted block', '<div style="height:120px;background:#333"></div>'],
    ['a picture', '<svg width="120" height="120"><circle cx="60" cy="60" r="50" fill="red"/></svg>'],
    ['a canvas', '<canvas width="120" height="120"></canvas>'],
  ])('is filled by %s', async (_, thing) => {
    expect(await gaps(`<p>Top</p>${thing}<p>Bottom</p>`)).toEqual([]);
  });

  const over =
    '<span style="position:absolute;left:8px;top:8px">One</span><span style="position:absolute;left:8px;bottom:8px">Two</span>';
  it.each([
    [
      'a page of a PDF',
      `<div style="position:relative;background:#fff;height:200px"><canvas style="display:block;width:100%;height:200px"></canvas>${over}</div>`,
    ],
    [
      'a photo under its crop buttons',
      `<div style="position:relative;overflow:hidden;width:144px;height:144px;background:#333"><img alt="" style="position:absolute;left:-20px;top:-20px;width:200px;height:200px">${over}</div>`,
    ],
  ])('is not judged inside a picture: %s', async (_, body) => {
    expect(await gaps(body)).toEqual([]);
  });

  it('is filled by a picture that runs on past the box', async () => {
    const card =
      '<div style="position:relative;height:200px;background:#222"><p>Top</p><canvas style="position:absolute;left:0;top:30px;width:200px;height:400px"></canvas><p style="position:absolute;left:0;top:170px">Low</p></div>';
    expect(await gaps(card)).toEqual([]);
  });

  /** A card 300px tall, 100px down the page, holding `inside`. */
  const card = (inside: string) =>
    `${gap(84)}<div style="position:relative;height:300px;background:#222">${inside}</div>`;
  const at = (top: number, words: string) => `<p style="position:absolute;left:0;top:${top}px">${words}</p>`;
  const canvas = (top: number, height: number) =>
    `<canvas style="position:absolute;left:0;top:${top}px;width:200px;height:${height}px"></canvas>`;

  it.each([
    ['above a picture that starts inside the box and runs past it', at(0, 'Top') + canvas(150, 300)],
    ['under a picture that starts above the box and ends inside it', canvas(-50, 100) + at(200, 'Low')],
    [
      'though a tinted block runs on past the box',
      `${at(0, 'Top')}<div style="position:absolute;left:0;top:30px;width:200px;height:400px;background:#333"></div>${at(170, 'Low')}`,
    ],
  ])('is still flagged %s', async (_, inside) => {
    expect(await found(card(inside), rule)).toEqual(['fix']);
  });

  it('takes nothing from a picture that only touches the box', async () => {
    expect(await found(card(canvas(-60, 60) + at(80, 'Low')), rule)).toEqual([]);
  });

  it('is not made by what a panel pinned over the page hides', async () => {
    // As a PDF's text layer is: words with no ink of their own, far apart, under the panel.
    const unseen = (words: string) => `<p style="color:transparent">${words}</p>`;
    const page = `${gap(480)}${unseen('Under one')}${gap(80)}${unseen('Under two')}`;
    const panel = '<div style="position:fixed;left:0;right:0;bottom:0;height:200px;background:#222"><p>Panel</p></div>';
    expect(await found(page + panel, rule)).toEqual([]);
  });

  it('is not made by a list’s row scrolled out of view, over whatever is drawn below the list', async () => {
    const list = (overflow: string) =>
      `<div style="height:100px;overflow:${overflow}"><p>First</p>${gap(85)}<p>Row</p></div><div class="card" style="padding:80px 16px"><p>Middle</p></div>`;
    const inCard = async (overflow: string) => (await found(list(overflow), rule)).length;
    // shown over the card, the row is in it, with a gap under it
    expect(await inCard('visible')).toBe((await inCard('auto')) + 1);
  });

  it.each([
    ['fixed', 'position:fixed;left:16px;top:56px'],
    ['placed on the page', 'position:absolute;left:16px;top:56px'],
  ])('is filled by words %s, though the list they are in clips the rest', async (_, words) => {
    const page = (inside: string) =>
      `<div style="height:20px;overflow:hidden"><p>Top</p>${inside}</div>${gap(60)}<p>Bottom</p>`;
    expect(await gaps(page(''))).toEqual(['fix']);
    expect(await gaps(page(`<p style="${words}">Between</p>`))).toEqual([]);
  });

  it('names the item under the gap on a scrolled page', async () => {
    const marked = `${gap(200)}<p>Top</p>${gap(60)}<p data-lint-ok="dead-band: approved">Under</p>`;
    const far = `${gap(100)}<p>Far below</p>`.repeat(1) + gap(900);
    expect(await found(marked + far, rule, 402, [{ slice: 200 }])).toEqual(['deliberate', 'fix']);
  });

  it('is not judged outside a marked feature', async () => {
    const outside = `<p>Top</p>${gap(60)}<p>Bottom</p>`;
    const feature = '<div data-lint-feature="new" style="margin-top:8px"><p>Feature</p></div>';
    expect(await gaps(outside + feature)).toEqual([]);
  });

  it('is judged inside a marked feature', async () => {
    const inside = `<div data-lint-feature="new"><p>Top</p>${gap(60)}<p>Bottom</p></div>`;
    expect(await gaps(inside)).toEqual(['fix']);
  });

  it('is only listed when marked as approved', async () => {
    const marked = `<p>Top</p>${gap(60)}<p data-lint-ok="dead-band: approved">Bottom</p>`;
    expect(await gaps(marked)).toEqual(['deliberate']);
  });
});

describe.skipIf(!hasBrowser)('a floating main button on a phone', () => {
  const rule = 'thumb-zone';
  it('is flagged when the screen fits and nothing follows it', async () => {
    expect(await found('<p>Pick a game</p><button>Start</button>', rule)).toEqual(['fix']);
  });

  it.each([
    ['in reach', `<p>Pick</p>${gap(560)}<button>Start</button>`],
    ['followed by something', '<button>Start</button><p>Or choose below</p>'],
    ['on a page that scrolls', `<button>Start</button>${gap(900)}`],
  ])('is not flagged %s', async (_, body) => {
    expect(await found(body, rule)).toEqual([]);
  });

  it.each([
    ['pop-ups', '<div role="dialog" aria-label="Pick"><button>Start</button></div>'],
    ['loading screens', '<div aria-busy="true"><p>Loading</p></div><button>Start</button>'],
    ['buttons with no strong fill', '<button style="background:#333">Start</button>'],
  ])('skips %s', async (_, body) => {
    expect(await found(body, rule)).toEqual([]);
  });

  const bar = '<nav style="position:fixed;left:0;right:0;bottom:0;height:56px;background:#222">Home</nav>';
  it.each([
    ['a button that sits down by it', `<p>Pick</p>${gap(520)}<button>Start</button>${bar}`, []],
    ['a button left up the screen', `<button>Start</button>${bar}`, ['fix']],
  ])('measures to a tab bar where there is one: %s', async (_, body, severities) => {
    expect(await found(body, rule)).toEqual(severities);
  });

  it('takes a sticky bar the axe scan unstuck to be the bar still', async () => {
    const unstuck = '<nav data-lint-unstuck style="position:static;height:56px;background:#222">Home</nav>';
    const column = `<div style="display:flex;flex-direction:column;justify-content:space-between;height:681px;margin:-8px"><p>Top</p>${unstuck}</div>`;
    expect(await found(column, 'dead-band')).toEqual([]);
  });
});
