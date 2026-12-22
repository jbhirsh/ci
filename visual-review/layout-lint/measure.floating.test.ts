// A placeholder in an open menu is part of the menu, laid over the page, in a real WebKit page.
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

describe.skipIf(!hasBrowser)('the placeholder of a field in an open menu, in a real browser', () => {
  it('floats with its field, so the words under the menu are not overlapped', async () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'menu-')), 'index.html');
    writeFileSync(
      f,
      '<!doctype html><html lang="en"><meta charset="utf-8"><title>t</title><body style="margin:0;font:16px system-ui"><main><p style="margin:0;padding:20px">Team one goes first and picks a player.</p><div role="menu" aria-label="Players" style="position:absolute;top:10px;left:100px;z-index:1;width:200px;background:#fff;box-shadow:0 2px 8px #000"><input aria-label="Name" placeholder="Player two" style="display:block;width:100%;padding:12px;border:0;font:16px system-ui"></div></main>',
    );
    const { screen } = await capture(`file://${f}`, [], 402, 700);
    expect(screen.items.find((i) => i.label === '"Player two"')!.floating).toBe(true);
    expect(overlapping(screen)).toEqual([]);
  });
});
