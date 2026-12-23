// A page's words under a tab bar where it happens to be scrolled are not words drawn over the bar:
// scrolling gets them out. Words no scroll gets out still are.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { capture } from './capture.ts';
import { overlapping } from './rules.ts';

const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

async function screenOf(body: string) {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'underbar-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><meta charset="utf-8"><body style="margin:0;font:16px/24px system-ui">${body}
<nav style="position:fixed;bottom:0;left:0;right:0;height:56px;background:#fff"><a href="#" style="display:block;height:56px">Places</a></nav>`,
  );
  return (await capture(`file://${f}`, [], 402, 400)).screen;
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
    );
    expect(screen.items.find((i) => i.label === '"Quick bite"')?.underBar).toBeUndefined();
    expect(overlapping(screen)).not.toEqual([]);
  });

  it('measures a long placeholder only as far as its field shows it', async () => {
    const screen = await screenOf(
      `<textarea aria-label="Ideas" placeholder="${'a long idea '.repeat(20)}" style="display:block;width:200px;height:50px;padding:0;border:0;font:16px/24px system-ui"></textarea>`,
    );
    const words = screen.items.find((i) => i.label.startsWith('"a long idea'))!;
    expect(words.box.h).toBeLessThanOrEqual(50);
  });
});
