// A piece the screenshot holds only in part (scrolled out of its list, or across the top of the screen)
// is marked cutByScroll, in a real WebKit page; one wholly in view is not.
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

const page = (body: string) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'cut-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>t</title><body style="margin:0;font:14px/1.2 system-ui;background:#fff;color:#000"><main><h1 style="font-size:20px;margin:8px">Hi</h1>${body}</main>`,
  );
  return `file://${f}`;
};

describe.skipIf(!hasBrowser)('pieces cut off, in a real browser', () => {
  it('marks a piece scrolled partly out of its list, and not one wholly in view', async () => {
    const body =
      '<div style="margin:8px;height:250px;overflow-y:auto" id="list"><p style="margin:0;height:100px">one</p><p style="margin:0;height:100px" id="two">Second line</p><p style="margin:0;height:100px">three</p></div>' +
      '<script>document.getElementById("list").scrollTop = 30</script>';
    const { screen } = await capture(page(body), [], 402, 700);
    const word = (t: string) => screen.items.find((i) => i.label.includes(t));
    expect(word('one')?.cutByScroll).toBe(true);
    expect(word('Second')?.cutByScroll).toBeUndefined();
  });

  it('marks a piece that crosses the top of the screen, and not one wholly in view', async () => {
    const body =
      '<p style="margin:0;height:300px" id="a">First</p><p style="margin:0;height:300px">Second line</p><p style="margin:0;height:1000px">Third</p>' +
      '<script>window.scrollTo(0, 150)</script>';
    const { screen } = await capture(page(body), [], 402, 700);
    const word = (t: string) => screen.items.find((i) => i.label.includes(t));
    expect(word('First')?.cutByScroll).toBe(true);
    expect(word('Second')?.cutByScroll).toBeUndefined();
  });
});
