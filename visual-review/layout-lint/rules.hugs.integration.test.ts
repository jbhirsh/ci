// `hugsSide` on real pages: a button with a face whose one row hugs a side.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { hugsSide } from './rules.ts';
import { sharedCapture } from './test-capture.ts';

const read = sharedCapture();
const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

const svg =
  '<svg width="18" height="18" viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="12" fill="#48f"/></svg>';
const face = 'border-radius:12px;border:1px solid #333;background:#181818';
const button = (content: string, style: string, width = 181, look = face) =>
  `<button style="display:flex;align-items:center;gap:8px;box-sizing:border-box;width:${width}px;min-height:44px;padding:8px 12px;margin:12px;color:#48f;font:600 14px system-ui;${look};${style}">${content}</button>`;

const found = async (body: string) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'hugs-')), 'index.html');
  writeFileSync(f, `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000">${body}`);
  const { screen } = await read(`file://${f}`, { width: 402, height: 300, fits: true, ink: true });
  return hugsSide(screen).map((x) => x.title);
};

describe.skipIf(!hasBrowser)('a button whose words hug one side', () => {
  it.each([
    ['an icon and words at the left of a half-row button', button(`${svg}Play stats`, '')],
    ['words alone at the left of a full-width button', button('See all', '', 378)],
    ['words in their own element at the left', button('<span>See all</span>', '', 378)],
    ['an icon and words in their own element at the left', button(`${svg}<span>Play stats</span>`, '')],
    ['words at the right', button('See all', 'justify-content:flex-end', 378)],
    [
      'words at the left of a button its wrapper centres',
      `<div style="text-align:center"><button style="display:inline-block;width:240px;min-height:44px;margin:12px;text-align:left;font:600 14px system-ui;color:#48f;${face}"><span>See all</span></button></div>`,
    ],
  ])('flags %s', async (_, body) => {
    expect(await found(body)).toHaveLength(1);
  });

  it.each([
    ['a centred icon and words', button(`${svg}Play stats`, 'justify-content:center')],
    [
      'words and a chevron at the two ends',
      button(`<span style="flex:1;text-align:left">See the shelf</span>${svg}`, '', 378),
    ],
    ['a button that hugs its words', button('Log a play', '', 0, `${face};width:auto`)],
    ['a row with no face of its own', button('Azul', '', 378, 'border:0;background:transparent')],
    [
      'a line of a list, divided but not rounded',
      button('Azul', '', 378, 'border:0;border-top:1px solid #333;background:transparent'),
    ],
    [
      'a switch that is off, its knob at the left',
      '<button role="switch" aria-checked="false" style="position:relative;display:block;width:40px;height:24px;margin:12px;padding:0;border:0;border-radius:12px;background:#555"><span style="position:absolute;top:2px;left:2px;width:20px;height:20px;border-radius:10px;background:#fff"></span></button>',
    ],
    [
      'a count the button draws itself beside its icon',
      `<style>.n::before{content:attr(data-count);order:1}</style>${button(svg, 'justify-content:center', 60).replace('<button ', '<button class="n" data-count="3" ')}`,
    ],
    [
      'a chip half out of a list that scrolls sideways',
      `<div style="width:120px;overflow-x:auto;white-space:nowrap">${button('Wingspan Europe', '', 0, `${face};width:auto;display:inline-flex`)}</div>`,
    ],
    [
      'a chip its parent cuts off',
      `<div style="width:120px;overflow:hidden;white-space:nowrap">${button('Wingspan Europe', '', 0, `${face};width:auto;display:inline-flex`)}</div>`,
    ],
    ['a title over a subtitle', button('<span>Azul<br>Dec 15</span>', 'text-align:left', 378)],
  ])('leaves %s', async (_, body) => {
    expect(await found(body)).toEqual([]);
  });
});
