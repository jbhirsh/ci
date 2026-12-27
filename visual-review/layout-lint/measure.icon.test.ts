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
});
