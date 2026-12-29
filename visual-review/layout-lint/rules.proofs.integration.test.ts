// Real pages for multi-screen or multi-condition rules (ci#317, step 10). rules.pages.integration.test.ts holds
// one-screen rules. rules.audit.test.ts fails rules without pages. The last block builds its screen
// by hand. It sits here so mutation does not run every part of rules.ts, past its time.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { beforeAll, describe, expect, it } from 'vitest';
import { alike, mockEdits, padded, placedAlike, stressFindings } from './rules.ts';
import type { Item, Screen } from './types.ts';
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
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'proof-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px system-ui;background:#000;color:#fff">${body}`,
  );
  return `file://${f}`;
};
const shot = async (body: string, width = 402, fits = true, ink = false): Promise<Screen> =>
  (await read(page(body), { width, height: 300, fits, ink })).screen;

describe.skipIf(!hasBrowser)('alike, on real pages', () => {
  const key = (w: number) =>
    `<button data-lint-key="go" style="display:block;margin:20px 16px;width:${w}px;height:44px">Go</button>`;
  // the usual size is the one most screens share, so there are three
  const flagged = async (a: number, b: number) => {
    const usual = await shot(key(a));
    return [
      ...alike(
        new Map([
          ['one', usual],
          ['two', usual],
          ['three', await shot(key(b))],
        ]),
      ).values(),
    ].flat();
  };

  it('flags the same named button drawn at another size on another screen', async () => {
    expect((await flagged(120, 160)).length).toBeGreaterThan(0);
  });

  it('leaves the same button alone when it is drawn the same', async () => {
    expect(await flagged(120, 120)).toEqual([]);
  });
});

describe.skipIf(!hasBrowser)('placed-alike, on a real page', () => {
  const row = (justify: string) =>
    `<section style="margin:12px 0;padding:0 16px;background:#222"><p style="margin:0;padding:8px 0">Keep this game?</p><div style="display:flex;justify-content:${justify}"><button data-lint-key="no" style="width:90px;height:44px">No</button><button data-lint-key="yes" style="width:90px;height:44px">Yes</button></div></section>`;

  it('flags a pair of named buttons that sits centred in one box and at the left in the others', async () => {
    const found = placedAlike(await shot(row('flex-start') + row('flex-start') + row('center')));
    expect(found.length).toBeGreaterThan(0);
  });

  it('leaves the pair alone when every box places it the same way', async () => {
    expect(placedAlike(await shot(row('flex-start') + row('flex-start') + row('flex-start')))).toEqual([]);
  });
});

describe.skipIf(!hasBrowser)('stress, on real pages', () => {
  const wide = (w: number) =>
    `<div style="width:${w}px;height:44px;background:#333"><button style="margin:0;height:44px;width:${w}px">Save</button></div>`;
  const stressed = async (w: number) =>
    stressFindings([{ condition: 'a 320px screen', build: await shot(wide(w), 320) }]);

  it('flags a piece that runs off a narrow screen, naming the condition', async () => {
    const found = await stressed(600);
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((f) => f.rule === 'stress' && f.title.startsWith('a 320px screen: '))).toBe(true);
  });

  it('leaves a piece that fits the narrow screen alone', async () => {
    expect(await stressed(280)).toEqual([]);
  });
});

describe.skipIf(!hasBrowser)('mock-edit, on real pages', () => {
  const feature = (text: string) =>
    `<h1 style="font-size:20px">Games</h1><p>Welcome back</p><section data-lint-feature="new"><button style="height:44px">${text}</button></section>`;
  let main: Screen;
  beforeAll(async () => {
    main = await shot(feature('Add'), 402, true, true);
  });
  const edits = async (mockHeading: string) => {
    const mock = await shot(feature('Add').replace('Games', mockHeading), 402, true, true);
    return mockEdits(mock, main);
  };

  it('flags words changed outside the feature in the mock', async () => {
    const found = await edits('Titles');
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((f) => f.rule === 'mock-edit' && f.side === 'mock')).toBe(true);
  });

  it('leaves a mock alone that is main outside its feature', async () => {
    expect(await edits('Games')).toEqual([]);
  });
});

describe('padded, and what an unpainted row holds', () => {
  const at = (id: string, kind: Item['kind'], y: number, h: number, more: Partial<Item> = {}): Item => ({
    id,
    label: id,
    kind,
    box: { x: 20, y, w: 200, h },
    ok: [],
    ...more,
  });
  const card = at('card', 'box', 100, 100, { paint: { bg: 'rgb(34, 34, 34)', border: '', radius: 10 } });
  const top = at('top', 'text', 110, 20, { container: 'card' });
  const low = (holder: Item) => [holder, at('low', 'text', holder.box.y + 5, 10, { container: holder.id })];
  const flagged = (...rest: Item[]) =>
    padded({ width: 402, height: 700, items: [card, top, ...rest] } as unknown as Screen).length > 0;

  it('counts the words of an unpainted box inside the card', () => {
    expect(flagged()).toBe(true);
    expect(flagged(...low(at('row', 'box', 175, 25)))).toBe(false);
  });

  it('leaves out the words of a box outside the card, and of what is no box', () => {
    const even = at('end', 'text', 170, 20, { container: 'card' });
    expect(flagged(even)).toBe(false);
    expect(flagged(even, ...low(at('far', 'box', 400, 25)))).toBe(false);
    expect(flagged(...low(at('other', 'text', 175, 25, { container: 'else' })))).toBe(true);
  });
});

describe.skipIf(!hasBrowser)('padded, on a card longer than the screen', () => {
  const list = (rows: number) =>
    `<div style="margin:40px;border-radius:12px;background:#222;overflow:hidden">${Array.from(
      { length: rows },
      (_, i) =>
        `<button style="display:block;width:100%;border:0;border-bottom:1px solid #333;background:none;color:#fff;padding:0;text-align:left"><div style="padding:20px">Row ${i}</div></button>`,
    ).join('')}</div>`;

  it('leaves alone a list whose last rows are below the first screen', async () => {
    expect(padded(await shot(list(20), 402, false))).toEqual([]);
  });

  it('still judges a card that ends on the screen', async () => {
    const lopsided = `<div style="margin:40px;border-radius:12px;background:#222;padding:30px 20px 8px"><p style="margin:0">Words</p></div>`;
    expect(padded(await shot(lopsided, 402, true, true)).map((f) => f.rule)).toContain('padded');
  });
});
