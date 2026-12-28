// tapArea's exception on a real page (rules in tap.inline.test.ts). An in-sentence link passes as
// inline; set apart as a block, it fails. Skipped without WebKit.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { tapArea } from './rules.ts';
import { sharedCapture } from './test-capture.ts';

const read = sharedCapture();
const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();
const page = (body: string) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'tap-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><meta charset="utf-8"><body style="margin:0;font:12px system-ui;background:#000;color:#fff">${body}`,
  );
  return f;
};
const tapped = async (body: string) =>
  tapArea((await read(`file://${page(body)}`, { height: 200 })).screen).map((f) => f.item);

describe.skipIf(!hasBrowser)('tapArea, in a real browser', () => {
  it('passes a link in a sentence', async () => {
    expect(
      await tapped(
        '<p style="margin:20px">Definitions from <a href="#w" style="color:#9cf">Wiktionary</a>, under a free licence.</p>',
      ),
    ).toEqual([]);
  });

  it('holds the same link set apart', async () => {
    expect(
      await tapped(
        '<p style="margin:20px">Definitions</p><a href="#w" style="display:block;width:max-content;margin:20px;color:#9cf">Wiktionary</a>',
      ),
    ).toHaveLength(1);
  });
});
