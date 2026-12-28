// R2 in a real browser: a button's fill hides label ink, so label room comes from its words' box. A roomy 'Show
// 30 games' button passes; one against its edge fails.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { labelRoom } from './rules.ts';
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
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'lr-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px system-ui;background:#000;color:#fff">${body}`,
  );
  return (await read(`file://${f}`, { height: 300 })).screen;
};
const btn = (pad: string, text = 'Approve', extra = '') =>
  `<button style="margin:20px;height:32px;padding:${pad};border:0;border-radius:10px;background:#0071e3;color:#fff;font:600 14px system-ui;${extra}">${text}</button>`;

describe.skipIf(!hasBrowser)('label room, in a real browser', () => {
  it.each([
    ['passes a button with room round its words', btn('0 14px')],
    ['measures a full-width one by its words', btn('0 14px', 'Show 30 games', 'width:360px')],
  ])('%s', async (_, html) => {
    expect(labelRoom(await measure(html))).toEqual([]);
  });

  it('flags a button whose words sit against its edge', async () => {
    const [tight] = labelRoom(await measure(btn('0 2px')));
    expect(tight.title).toMatch(/no room/);
  });

  it('flags a button squeezed narrower than its words', async () => {
    const squeezed = labelRoom(await measure(btn('0', 'A long label here', 'width:60px;white-space:nowrap')));
    expect(squeezed.length).toBe(1);
  });
});
