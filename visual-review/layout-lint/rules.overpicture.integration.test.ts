// The timer's pill over its dial's edge, in real WebKit. The clickless dial layer meant hit testing never saw it
// covered. Skipped without WebKit.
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

const found = async (dialTop: number) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'op-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>t</title><body style="margin:0;background:#000;color:#fff;font:14px system-ui"><main><h1>Timer</h1><div style="position:relative;margin:16px;width:170px;height:210px"><button style="position:absolute;right:0;top:0;z-index:2;height:32px;border-radius:16px;padding:0 12px">1:30</button><svg viewBox="0 0 340 340" width="168" height="168" aria-hidden="true" style="position:absolute;left:0;top:${dialTop}px;pointer-events:none"><circle cx="170" cy="170" r="150" fill="none" stroke="#39f" stroke-width="12"/></svg></div></main>`,
  );
  const { screen } = await read(`file://${f}`, { height: 320, fits: true, ink: true });
  return overlapping(screen).map((x) => x.title);
};

describe.skipIf(!hasBrowser)('a pill over a dial on a real page', () => {
  it.each([
    ['flags the pill when the dial starts above its bottom edge', 16, ['"1:30" overlaps an icon']],
    ['passes it clear of the dial', 40, []],
  ])('%s', async (_, top, titles) => {
    expect(await found(top)).toEqual(titles);
  });
});
