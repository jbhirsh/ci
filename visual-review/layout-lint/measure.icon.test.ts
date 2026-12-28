// R1: an icon is judged like text for how well it reads, at 3 to 1 (WCAG 1.4.11). A dark pencil on a dark
// circle passed the lint, because only words had a contrast. These open small pages in WebKit.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { contrast } from './rules.ts';
import { sharedCapture } from './test-capture.ts';

const read = sharedCapture();
const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();
const measure = async (body: string) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'ic-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px system-ui;background:#000;color:#fff">${body}`,
  );
  return (await read(`file://${f}`, { height: 160, fits: true })).screen;
};
const pencil = (stroke: string) =>
  `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 13l1-4 7-7 3 3-7 7z" stroke="${stroke}" stroke-width="1.5"/></svg>`;
const circle = (bg: string, inner: string, attrs = '') =>
  `<button aria-label="Edit" ${attrs} style="margin:20px;width:32px;height:32px;border:0;border-radius:50%;background:${bg};display:flex;align-items:center;justify-content:center;color:inherit">${inner}</button>`;
const icon = (s: Awaited<ReturnType<typeof measure>>) => s.items.find((i) => i.kind === 'icon');

describe.skipIf(!hasBrowser)('icon contrast', () => {
  it('measures a dark icon on a dark circle as unreadable', async () => {
    const s = await measure(circle('#2a2a2e', pencil('#33333a')));
    expect(icon(s)?.contrast).toBeLessThan(1.5);
    expect(contrast(s).map((f) => f.item)).toContain(icon(s)?.id);
  });

  it('passes a light icon on the same circle', async () => {
    const light = await measure(circle('#2a2a2e', pencil('#f2f2f5')));
    expect(icon(light)?.contrast).toBeGreaterThan(10);
    expect(contrast(light)).toEqual([]);
  });

  it('passes an icon a little over 3 to 1', async () => {
    // #767676 on white is 4.54 to 1; a mid grey around 3 to 1 passes as icon, not text
    const mid = await measure(circle('#fff', pencil('#949494')));
    expect(icon(mid)?.contrast).toBeGreaterThan(3);
    expect(contrast(mid)).toEqual([]);
  });

  it('fails an icon a little under 3 to 1', async () => {
    const weak = await measure(circle('#fff', pencil('#b5b5b5')));
    expect(icon(weak)?.contrast).toBeLessThan(3);
    expect(contrast(weak).length).toBe(1);
  });

  it('judges the colour with the opacity of the icon and its parents', async () => {
    const s = await measure(`<div style="opacity:0.2">${circle('#2a2a2e', pencil('#f2f2f5'))}</div>`);
    expect(icon(s)?.contrast).toBeLessThan(3);
  });

  it.each([
    ['a disabled icon', circle('#2a2a2e', pencil('#33333a'), 'disabled')],
    [
      'an icon beside its own label',
      `<button style="margin:20px;background:#2a2a2e;color:#fff;border:0;padding:8px">${pencil('#33333a')} Edit</button>`,
    ],
    [
      'an icon over a gradient',
      `<div style="background:linear-gradient(#000,#fff)">${circle('transparent', pencil('#888'))}</div>`,
    ],
  ])('says nothing of %s', async (_, html) => {
    expect(icon(await measure(html))?.contrast).toBeUndefined();
  });

  describe('a faint icon that is not a control', () => {
    const stand = `<div style="margin:20px;width:56px;height:56px;background:#2a2a2e;display:flex;align-items:center;justify-content:center">${pencil('#33333a')}</div>`;
    it('is not judged when decorative (a stand-in for a missing picture)', async () => {
      expect(icon(await measure(stand))?.contrast).toBeUndefined();
    });
    it.each([
      // nothing else names what the control does
      ['the same icon alone in a control', circle('#2a2a2e', pencil('#33333a'))],
      ['one with no aria-hidden, meant to be seen', stand.replace(' aria-hidden="true"', '')],
    ])('is judged: %s', async (_, html) => {
      expect(icon(await measure(html))?.contrast).toBeLessThan(1.5);
    });
  });

  it.each([
    ['a cross', 'M3 3l10 10M13 3l-10 10'],
    ['a plus', 'M3 8h10M8 3v10'],
    ['one line', 'M3 8h10'],
  ])('does not count the fill of %s, which draws nothing', async (_, d) => {
    // the path's fill is black by default, which on a white circle would read as 21 to 1
    const lines = `<svg width="16" height="16" viewBox="0 0 16 16"><path d="${d}" stroke="#c4c4c4"/></svg>`;
    const s = await measure(circle('#fff', lines));
    expect(icon(s)?.contrast).toBeLessThan(3);
    expect(contrast(s)).toHaveLength(1);
  });

  describe('a gradient, whose color cannot be read', () => {
    const pale = '<path d="M2 2h12v5h-12z" fill="#ddd"/><path d="M2 9h12v5h-12z" fill="#ddd"/>';
    const gradient =
      '<defs><linearGradient id="g"><stop stop-color="#eee"/><stop offset="1" stop-color="#ddd"/></linearGradient></defs><path d="M1 1h14v14h-14z" fill="url(#g)"/>';
    const drawing = (marks: string) => circle('#fff', `<svg width="16" height="16" viewBox="0 0 16 16">${marks}</svg>`);

    it('does not save a faint drawing it is part of', async () => {
      const s = await measure(drawing(pale + gradient));
      expect(icon(s)?.contrast).toBeLessThan(2);
      expect(contrast(s)).toHaveLength(1);
    });

    it('is not judged when it comes first, as what it looks like is unknown', async () => {
      const s = await measure(drawing(gradient + pale));
      expect(icon(s)?.contrast).toBeUndefined();
      expect(contrast(s)).toEqual([]);
    });
  });

  describe('a drawing of several colours', () => {
    const tile = (marks: string) =>
      circle(
        '#1c1c1e',
        `<svg width="32" height="32" viewBox="0 0 32 32" style="flex:none"><rect width="32" height="32" rx="6" fill="#3d4551"/>${marks}</svg>`,
      );
    const ring = (colour: string, r = 9, more = '') =>
      `<circle cx="16" cy="16" r="${r}" fill="none" stroke="${colour}" stroke-width="4" ${more}/>`;

    it('is judged by its light ring, not only the dark tile under it', async () => {
      const s = await measure(tile(ring('#8fd0d6')));
      expect(icon(s)?.contrast).toBeGreaterThan(9);
      expect(icon(s)?.contrastData?.fg).toBe('#8fd0d6');
      expect(contrast(s)).toEqual([]);
    });

    it.each([
      ['a dark tile with no ring', ''],
      ['one whose ring is nearly as dark', ring('#4a5361')],
      ['one with only a bright speck', '<circle cx="16" cy="16" r="2" fill="#fff"/>'],
      ['one whose ring is almost see-through', ring('#8fd0d6', 9, 'opacity="0.1"')],
      ['one whose ring has no width', ring('#8fd0d6', 9, 'style="stroke-width:0"')],
      ['one whose ring is hidden', ring('#8fd0d6', 9, 'visibility="hidden"')],
      [
        'one with a bright speck and a ring in the same color that is not displayed',
        `<circle cx="16" cy="16" r="2" fill="#fff"/>${ring('#fff', 9, 'style="display:none"')}`,
      ],
      [
        'one with a bright speck and a ring in a group that is not displayed',
        `<circle cx="16" cy="16" r="2" fill="#fff"/><g style="display:none">${ring('#fff')}</g>`,
      ],
      ['one whose ring is only a mask', `<defs><mask id="m">${ring('#fff')}</mask></defs>`],
      ['one whose ring is under another tile', `${ring('#8fd0d6')}<rect width="32" height="32" fill="#3d4551"/>`],
    ])('is still found too faint: %s', async (_, marks) => {
      const s = await measure(tile(marks));
      expect(icon(s)?.contrast).toBeLessThan(3);
      expect(contrast(s)).toHaveLength(1);
    });
  });
});
