// Wrapped text has one box over two lines, with room belonging to neighboring words. Drawing there isn't over the
// piece, so judge line by line.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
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
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'wrap-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px/18px system-ui;background:#000;color:#fff">${body}`,
  );
  return (await read(`file://${f}`, { height: 300 })).screen;
};

describe.skipIf(!hasBrowser)('wrapped inline text, in a real browser', () => {
  it('is not called covered by the words beside its own lines', async () => {
    // the code wraps at its hyphen, the next code sits after its second line: the first's box covers that
    // corner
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
