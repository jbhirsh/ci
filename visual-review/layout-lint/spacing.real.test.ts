// The two phone spacing rules on real pages (ci#399): what each flags, and what it leaves alone.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { Step } from './capture.ts';
import { lint } from './rules.ts';
import { sharedCapture } from './test-capture.ts';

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

async function found(body: string, rule: 'dead-band' | 'thumb-zone', width = 402, steps: Step[] = []) {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'spacing-')), 'index.html');
  writeFileSync(f, `<!doctype html><meta charset="utf-8"><style>${CSS}</style><body>${body}`);
  const { screen } = await read(`file://${f}`, { steps, width, height: 681 });
  return lint(screen)
    .filter((x) => x.rule === rule)
    .map((x) => x.severity);
}

const gap = (px: number) => `<div style="height:${px}px"></div>`;

describe.skipIf(!hasBrowser)('a big empty gap on a phone', () => {
  const rule = 'dead-band';
  it('is flagged between two things, and inside a box', async () => {
    expect(await found(`<p>Top</p>${gap(60)}<p>Bottom</p>`, rule)).toEqual(['fix']);
    expect(await found(`<div class="card"><p>Top</p>${gap(60)}<p>Bottom</p></div>`, rule)).toEqual(['fix']);
  });

  it.each([
    ['a small gap', `<p>Top</p>${gap(30)}<p>Bottom</p>`, 402],
    ['room under the last thing', '<p>Only</p>', 402],
    ['a box’s own padding', '<p>Top</p><div class="card" style="padding:80px 16px"><p>Middle</p></div>', 402],
    ['a wide screen', `<p>Top</p>${gap(60)}<p>Bottom</p>`, 1200],
  ])('is not %s', async (_, body, width) => {
    expect(await found(body, rule, width)).toEqual([]);
  });

  it.each([
    ['a drawing', '<div style="height:120px;border-radius:50%;background:conic-gradient(red,blue)"></div>'],
    ['a tinted block', '<div style="height:120px;background:#333"></div>'],
    ['a picture', '<svg width="120" height="120"><circle cx="60" cy="60" r="50" fill="red"/></svg>'],
    ['a canvas', '<canvas width="120" height="120"></canvas>'],
  ])('is filled by %s', async (_, thing) => {
    expect(await found(`<p>Top</p>${thing}<p>Bottom</p>`, rule)).toEqual([]);
  });

  it('is not judged inside a picture: a page of a PDF, or a photo under its crop buttons', async () => {
    const over =
      '<span style="position:absolute;left:8px;top:8px">One</span><span style="position:absolute;left:8px;bottom:8px">Two</span>';
    const page = `<div style="position:relative;background:#fff;height:200px"><canvas style="display:block;width:100%;height:200px"></canvas>${over}</div>`;
    const crop = `<div style="position:relative;overflow:hidden;width:144px;height:144px;background:#333"><img alt="" style="position:absolute;left:-20px;top:-20px;width:200px;height:200px">${over}</div>`;
    expect(await found(page, rule)).toEqual([]);
    expect(await found(crop, rule)).toEqual([]);
  });

  it('names the item under the gap on a scrolled page', async () => {
    const marked = `${gap(200)}<p>Top</p>${gap(60)}<p data-lint-ok="dead-band: approved">Under</p>`;
    const far = `${gap(100)}<p>Far below</p>`.repeat(1) + gap(900);
    expect(await found(marked + far, rule, 402, [{ slice: 200 }])).toEqual(['deliberate', 'fix']);
  });

  it('is judged only where a marked feature is', async () => {
    const outside = `<p>Top</p>${gap(60)}<p>Bottom</p>`;
    const feature = '<div data-lint-feature="new" style="margin-top:8px"><p>Feature</p></div>';
    expect(await found(outside + feature, rule)).toEqual([]);
    const inside = `<div data-lint-feature="new"><p>Top</p>${gap(60)}<p>Bottom</p></div>`;
    expect(await found(inside, rule)).toEqual(['fix']);
  });

  it('is only listed when marked as approved', async () => {
    const marked = `<p>Top</p>${gap(60)}<p data-lint-ok="dead-band: approved">Bottom</p>`;
    expect(await found(marked, rule)).toEqual(['deliberate']);
  });
});

describe.skipIf(!hasBrowser)('a floating main button on a phone', () => {
  const rule = 'thumb-zone';
  it('is flagged when the screen fits and nothing follows it', async () => {
    expect(await found('<p>Pick a game</p><button>Start</button>', rule)).toEqual(['fix']);
  });

  it('is not flagged in reach, followed by something, or on a page that scrolls', async () => {
    expect(await found(`<p>Pick</p>${gap(560)}<button>Start</button>`, rule)).toEqual([]);
    expect(await found('<button>Start</button><p>Or choose below</p>', rule)).toEqual([]);
    expect(await found(`<button>Start</button>${gap(900)}`, rule)).toEqual([]);
  });

  it('skips pop-ups, loading screens and buttons with no strong fill', async () => {
    expect(await found('<div role="dialog" aria-label="Pick"><button>Start</button></div>', rule)).toEqual([]);
    expect(await found('<div aria-busy="true"><p>Loading</p></div><button>Start</button>', rule)).toEqual([]);
    expect(await found('<button style="background:#333">Start</button>', rule)).toEqual([]);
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
