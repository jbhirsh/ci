// Real pages for the rules that judge more than one screen or condition (ci#317,
// step 10). `rules.pages.test.ts` holds the one-screen rules; every other rule has its bad and good
// page here or in the test file named for it, and `rules.audit.test.ts` fails a rule with none.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { capture } from './capture.ts';
import { alike, mockEdits, placedAlike, stressFindings } from './rules.ts';
import type { Screen } from './types.ts';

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
const shot = async (body: string, width = 402): Promise<Screen> =>
  (await capture(page(body), [], width, 700)).screen;

describe.skipIf(!hasBrowser)('alike, on real pages', () => {
  const key = (w: number) =>
    `<button data-lint-key="go" style="display:block;margin:20px 16px;width:${w}px;height:44px">Go</button>`;
  // the usual size is the one most screens share, so there are three
  const flagged = async (a: number, b: number) =>
    [
      ...alike(
        new Map([
          ['one', await shot(key(a))],
          ['two', await shot(key(a))],
          ['three', await shot(key(b))],
        ]),
      ).values(),
    ].flat();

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
    expect(
      placedAlike(await shot(row('flex-start') + row('flex-start') + row('flex-start'))),
    ).toEqual([]);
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
    expect(found.every((f) => f.rule === 'stress' && f.title.startsWith('a 320px screen: '))).toBe(
      true,
    );
  });

  it('leaves a piece that fits the narrow screen alone', async () => {
    expect(await stressed(280)).toEqual([]);
  });
});

describe.skipIf(!hasBrowser)('mock-edit, on real pages', () => {
  const feature = (text: string) =>
    `<h1 style="font-size:20px">Games</h1><p>Welcome back</p><section data-lint-feature="new"><button style="height:44px">${text}</button></section>`;
  const edits = async (mockHeading: string) => {
    const main = await shot(feature('Add'));
    const mock = await shot(feature('Add').replace('Games', mockHeading));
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
