// A piece of text that wraps onto two lines has one box that spans both, with room in it that belongs to the words
// beside it. What is drawn at a point in that room is not drawn over the piece, so it is judged line by line.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { capture } from './capture.ts';

const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();
const measure = async (body: string) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'wrap-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px/18px system-ui;background:#000;color:#fff">${body}`,
  );
  return (await capture(`file://${f}`, [], 402, 300)).screen;
};

describe.skipIf(!hasBrowser)('wrapped inline text, in a real browser', () => {
  it('is not called covered by the words beside its own lines', async () => {
    // the code wraps at its hyphen, and the next code sits where the second line ends: the first's one box
    // reaches over the corner where the second is
    const screen = await measure(
      '<p style="width:140px;margin:20px">Listed here: <code style="font:inherit">same-size</code>, <code style="font:inherit">components</code></p>',
    );
    const code = screen.items.find((i) => i.label === '"same-size"');
    expect(code?.box.h).toBeGreaterThan(30);
    expect(code?.buried ?? 0).toBe(0);
  });

  it('still finds a control drawn over one of its lines', async () => {
    const screen = await measure(
      '<p style="width:130px;margin:20px;position:relative">Words then <code style="font:inherit">same-size-thing-here</code> and more words after it<button style="position:absolute;left:0;top:0;width:130px;height:40px;background:#00f"></button></p>',
    );
    const code = screen.items.find((i) => i.label === '"same-size-thing-here"');
    expect(code?.buried ?? 0).toBeGreaterThan(0);
  });
});
