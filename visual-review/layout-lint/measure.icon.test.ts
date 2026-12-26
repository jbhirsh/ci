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
  return (await read(`file://${f}`, { height: 400 })).screen;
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

  it('passes a light icon on the same circle, and an icon at exactly 3 to 1 is enough', async () => {
    const light = await measure(circle('#2a2a2e', pencil('#f2f2f5')));
    expect(icon(light)?.contrast).toBeGreaterThan(10);
    expect(contrast(light)).toEqual([]);
    // #767676 on white is 4.54 to 1; a mid grey around 3 to 1 passes as icon, not text
    const mid = await measure(circle('#fff', pencil('#949494')));
    expect(icon(mid)?.contrast).toBeGreaterThan(3);
    expect(contrast(mid)).toEqual([]);
    const weak = await measure(circle('#fff', pencil('#b5b5b5')));
    expect(icon(weak)?.contrast).toBeLessThan(3);
    expect(contrast(weak).length).toBe(1);
  });

  it('judges the colour with the opacity of the icon and its parents', async () => {
    const s = await measure(`<div style="opacity:0.2">${circle('#2a2a2e', pencil('#f2f2f5'))}</div>`);
    expect(icon(s)?.contrast).toBeLessThan(3);
  });

  it('says nothing of a disabled icon, an icon beside its own label, or one over a gradient', async () => {
    const off = await measure(circle('#2a2a2e', pencil('#33333a'), 'disabled'));
    expect(icon(off)?.contrast).toBeUndefined();
    const labelled = await measure(
      `<button style="margin:20px;background:#2a2a2e;color:#fff;border:0;padding:8px">${pencil('#33333a')} Edit</button>`,
    );
    expect(icon(labelled)?.contrast).toBeUndefined();
    const grad = await measure(
      `<div style="background:linear-gradient(#000,#fff)">${circle('transparent', pencil('#888'))}</div>`,
    );
    expect(icon(grad)?.contrast).toBeUndefined();
  });

  it('says nothing of a decorative icon outside any control (a faint stand-in for a missing picture)', async () => {
    const stand = `<div style="margin:20px;width:56px;height:56px;background:#2a2a2e;display:flex;align-items:center;justify-content:center">${pencil('#33333a')}</div>`;
    const s = await measure(stand);
    expect(icon(s)?.contrast).toBeUndefined();
    // the same icon alone in a control still has to be read: nothing else names what the control does
    const control = await measure(circle('#2a2a2e', pencil('#33333a')));
    expect(icon(control)?.contrast).toBeLessThan(1.5);
    // an icon with no aria-hidden is meant to be seen, so it is judged
    const shown = await measure(stand.replace(' aria-hidden="true"', ''));
    expect(icon(shown)?.contrast).toBeLessThan(1.5);
  });
});
