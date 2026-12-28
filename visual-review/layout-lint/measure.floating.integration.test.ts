// A placeholder in an open menu is part of the menu, laid over the page, in a real WebKit page.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { overlapping } from './rules.ts';
import type { Item } from './types.ts';
import { sharedCapture } from './test-capture.ts';

const read = sharedCapture();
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
    const { screen } = await read(`file://${f}`, { height: 320, fits: true });
    expect(screen.items.find((i) => i.label === '"Player two"')!.floating).toBe(true);
    expect(overlapping(screen)).toEqual([]);
  });
});

describe.skipIf(!hasBrowser)('a list opened inside an open menu, in a real browser', () => {
  it('lies over the menu by design, and hides what it covers there', async () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'layers-')), 'index.html');
    const row = 'display:block;width:100%;height:44px;font:16px system-ui';
    writeFileSync(
      f,
      `<!doctype html><html lang="en"><meta charset="utf-8"><title>t</title><body style="margin:0;font:16px system-ui"><main><div role="group" aria-label="Players" style="position:absolute;top:10px;left:20px;z-index:1;width:300px;height:220px;background:#fff;box-shadow:0 2px 8px #000"><input aria-label="Name one" style="${row}"><input aria-label="Name two" style="${row}"><div role="group" aria-label="Recent" style="position:absolute;top:44px;left:0;z-index:2;width:200px;background:#fff;box-shadow:0 2px 8px #000"><button style="${row}">Priya</button></div></div></main>`,
    );
    const { screen } = await read(`file://${f}`, { height: 320, fits: true });
    const layers = (label: string) => screen.items.find((i) => i.label === label)?.layers;
    expect(layers('"Priya"')).toHaveLength(2);
    expect(layers('"Name one"')).toEqual(layers('"Priya"')!.slice(1));
    expect(overlapping(screen)).toEqual([]);
  });
});

describe.skipIf(!hasBrowser)('two floating layers that did not open from each other, in a real browser', () => {
  it('are still held to not overlapping', async () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'apart-')), 'index.html');
    const layer = 'position:fixed;left:20px;width:200px;z-index:1;background:#fff;box-shadow:0 2px 8px #000';
    const row = 'display:block;width:100%;height:44px;font:16px system-ui';
    writeFileSync(
      f,
      `<!doctype html><html lang="en"><meta charset="utf-8"><title>t</title><body style="margin:0;font:16px system-ui"><main><div style="${layer};top:100px"><button style="${row}">Library</button></div><div style="${layer};top:120px"><button style="${row}">Add</button></div></main>`,
    );
    const { screen } = await read(`file://${f}`, { height: 320, fits: true });
    expect(overlapping(screen).map((x) => x.title)).toContain('"Add" overlaps "Library"');
  });
});

// kept here, not beside rules.ts's own tests: a changed rules*.test.ts has Stryker mutate rules.ts and its rules-*.ts parts whole
describe('which floating pieces are compared', () => {
  const on = (id: string, x: number, ...layers: string[]): Item => ({
    id,
    kind: 'control',
    label: id,
    box: { x, y: 0, w: 50, h: 20 },
    floating: true,
    layers,
  });
  const found = (...items: Item[]) => overlapping({ width: 402, height: 800, items });

  it('compares pieces of one floating layer, and of a menu and the list opened over it only among themselves', () => {
    expect(found(on('a', 0, 'menu'), on('b', 30, 'menu'))).toHaveLength(1);
    expect(found(on('a', 0, 'menu'), on('b', 30, 'list', 'menu'))).toEqual([]);
    expect(found(on('a', 0, 'list', 'menu'), on('b', 30, 'menu'))).toEqual([]);
  });
});
