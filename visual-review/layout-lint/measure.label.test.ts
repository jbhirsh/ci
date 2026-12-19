// R2 in a real browser: a painted button's fill hides its label's ink, so the room round the label is read
// from the box its words take. A 'Show 30 games' style button with room passes, one hard against its edge fails.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { capture } from './capture.ts';
import { labelRoom } from './rules.ts';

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
  return (await capture(`file://${f}`, [], 402, 300)).screen;
};
const btn = (pad: string, text = 'Approve', extra = '') =>
  `<button style="margin:20px;height:32px;padding:${pad};border:0;border-radius:10px;background:#0071e3;color:#fff;font:600 14px system-ui;${extra}">${text}</button>`;

describe.skipIf(!hasBrowser)('label room, in a real browser', () => {
  it('passes a button with room round its words, and measures a full-width one by its words', async () => {
    expect(labelRoom(await measure(btn('0 14px')))).toEqual([]);
    expect(labelRoom(await measure(btn('0 14px', 'Show 30 games', 'width:360px')))).toEqual([]);
  });

  it('flags a button whose words sit against its edge, and one squeezed narrower than its words', async () => {
    const [tight] = labelRoom(await measure(btn('0 2px')));
    expect(tight.title).toMatch(/no room/);
    const squeezed = labelRoom(
      await measure(btn('0', 'A long label here', 'width:60px;white-space:nowrap')),
    );
    expect(squeezed.length).toBe(1);
  });
});
