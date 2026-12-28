// An icon beside words in a centered row, on real pages: a winner's crown after a name
// (BoardGames#684). No rule compared it.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { besideWords } from './rules.ts';
import { sharedCapture } from './test-capture.ts';

const read = sharedCapture();
const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

const crown = '<svg viewBox="0 0 10 10" width="16" height="16" fill="#fc0"><path d="M0 0h10v10H0z"/></svg>';
const found = async (body: string) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'beside-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><body style="margin:20px;font:16px/20px system-ui;background:#000;color:#fff">${body}`,
  );
  return besideWords((await read(`file://${f}`, { height: 200, fits: true, ink: true })).screen);
};
const row = (nudge: number, name = 'Ana') =>
  `<ul style="margin:0;padding:0"><li style="display:flex;align-items:center;gap:8px;height:44px"><span style="flex:1;position:relative;top:${nudge}px">${name}</span><span style="display:inline-flex;align-items:center">${crown}</span></li></ul>`;

describe.skipIf(!hasBrowser)('aligned, an icon beside words in a row, on real pages', () => {
  it('flags a crown that sits off the name beside it', async () => {
    expect((await found(row(4))).map((f) => f.rule)).toEqual(['aligned']);
  });

  it('judges it by the words seen, not a screen reader’s label beside it', async () => {
    const hidden = '<span style="position:absolute;width:1px;height:1px;overflow:hidden">Winner</span>';
    const body = row(4).replace(crown, `${crown}${hidden}`);
    expect((await found(body)).map((f) => f.rule)).toEqual(['aligned']);
  });

  it('passes one on the capitals’ middle', async () => {
    expect(await found(row(0))).toEqual([]);
  });

  it('passes a spinner whose arc sits off its middle over a faint track', async () => {
    const spinner =
      '<svg viewBox="0 0 16 16" width="24" height="24" fill="none" stroke="#39f" stroke-width="2"><circle cx="8" cy="8" r="6" opacity=".25"/><path d="M8 2a6 6 0 0 1 6 6"/></svg>';
    expect(await found(row(0).replace(crown, spinner))).toEqual([]);
  });

  it('leaves an icon beside a block of two lines to be centred on the block', async () => {
    expect(
      await found(row(4, '<span style="display:block">Ana</span><span style="display:block">4 wins</span>')),
    ).toEqual([]);
  });
});
