// An empty field's placeholder is measured where the field draws it, in a real WebKit page.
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

describe.skipIf(!hasBrowser)('the placeholder of a field widened under its frame, in a real browser', () => {
  it('sits where the field draws it, inside the frame', async () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'framed-')), 'index.html');
    writeFileSync(
      f,
      '<!doctype html><html lang="en"><meta charset="utf-8"><title>t</title><body style="margin:0;font:14px system-ui"><main><label style="display:block;margin-left:200px;width:90px;overflow:hidden"><input aria-label="Count" placeholder="0" style="display:block;box-sizing:border-box;width:220px;margin:0 -100px;padding:0 100px;border:0;font:16px system-ui;text-align:left"></label></main>',
    );
    const { screen } = await read(`file://${f}`, { height: 700 });
    const placeholder = screen.items.find((i) => i.label === '"0"')!;
    // The frame runs from 200 to 290; the field starts 100 before it and pads 100.
    expect(placeholder.box.x).toBeCloseTo(200, 0);
  });

  it('sits in the middle of a centred field', async () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'centred-')), 'index.html');
    writeFileSync(
      f,
      '<!doctype html><html lang="en"><meta charset="utf-8"><title>t</title><body style="margin:0;font:14px system-ui"><main><input aria-label="Count" placeholder="0" style="display:block;box-sizing:border-box;width:200px;margin-left:100px;padding:0;border:0;font:16px system-ui;text-align:center"></main>',
    );
    const { screen } = await read(`file://${f}`, { height: 700 });
    const { box } = screen.items.find((i) => i.label === '"0"')!;
    expect(box.x + box.w / 2).toBeCloseTo(200, 0);
  });
});
