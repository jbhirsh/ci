// Words under a tab bar at the current scroll aren't drawn over it: scrolling frees them. Words no
// scroll frees still are.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { overlapping } from './rules.ts';
import { sharedCapture } from './test-capture.ts';

const read = sharedCapture();
const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

async function screenOf(body: string, ink = false) {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'underbar-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><meta charset="utf-8"><body style="margin:0;font:16px/24px system-ui">${body}
<nav style="position:fixed;bottom:0;left:0;right:0;height:56px;background:#fff"><a href="#" style="display:block;height:56px">Places</a></nav>`,
  );
  return (await read(`file://${f}`, { height: 400, ink })).screen;
}

describe.skipIf(!hasBrowser)('words under a bar stuck to the screen, in a real browser', () => {
  it('passes words that scrolling gets out from under it', async () => {
    const screen = await screenOf(
      '<div style="height:322px"></div><p style="margin:0;font:32px/40px system-ui">Quick bite</p><div style="height:600px"></div>',
    );
    expect(screen.items.find((i) => i.label === '"Quick bite"')?.underBar).toBe(true);
    expect(overlapping(screen)).toEqual([]);
  });

  it('fails words at the foot of the page that no scroll gets out', async () => {
    const screen = await screenOf(
      '<div style="height:322px"></div><p style="margin:0;font:32px/40px system-ui">Quick bite</p>',
      true,
    );
    expect(screen.items.find((i) => i.label === '"Quick bite"')?.underBar).toBeUndefined();
    expect(overlapping(screen)).not.toEqual([]);
  });

  it('fails words held under it by a box that hides its overflow, which no reader can scroll', async () => {
    const screen = await screenOf(
      '<div style="height:400px;overflow:hidden"><div style="height:322px"></div><p style="margin:0;font:32px/40px system-ui">Quick bite</p><div style="height:600px"></div></div>',
    );
    expect(screen.items.find((i) => i.label === '"Quick bite"')?.underBar).toBeUndefined();
  });

  it('is not switched off by a fixed layer behind the page', async () => {
    const screen = await screenOf(
      '<div style="position:fixed;inset:0;z-index:-1;pointer-events:none;background:#eee"></div><div style="height:322px"></div><p style="margin:0;font:32px/40px system-ui">Quick bite</p><div style="height:600px"></div>',
    );
    expect(screen.items.find((i) => i.label === '"Quick bite"')?.underBar).toBe(true);
  });

  it('frees a field and its placeholder together, leaving the page where it was', async () => {
    const screen = await screenOf(
      '<div style="height:322px"></div><textarea aria-label="Ideas" placeholder="Anything" style="display:block;width:200px;height:40px;padding:0;border:0"></textarea><div style="height:600px"></div>',
    );
    const words = screen.items.find((i) => i.label === '"Anything"')!;
    expect(words.underBar).toBe(true);
    expect(words.box.y).toBe(322);
  });

  it('measures a long placeholder only as far as its field shows it', async () => {
    const screen = await screenOf(
      `<textarea aria-label="Ideas" placeholder="${'a long idea '.repeat(20)}" style="display:block;width:200px;height:50px;padding:0;border:0;border-bottom:4px solid;box-sizing:border-box;font:16px/24px system-ui"></textarea>
<input aria-label="Search" placeholder="${'search everywhere '.repeat(5)}" style="display:block;width:120px;padding:0;border:0">`,
    );
    expect(screen.items.find((i) => i.label.startsWith('"a long idea'))!.box.h).toBe(46);
    expect(screen.items.find((i) => i.label.startsWith('"search'))!.box.w).toBe(120);
  });
});
