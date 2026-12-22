import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { PIXELS } from '../../lib/pixels.ts';
import { model, nameOf, partsChanged } from './model.ts';
import type { Line } from '../table.ts';

const png = (changed = false) => {
  const img = new PNG({ width: 80, height: 80 });
  img.data.fill(255);
  if (changed) for (let i = 0; i < 80 * 8 * 4; i += 4) img.data.fill(0, i, i + 3);
  return PNG.sync.write(img);
};
const row = (state: string, column: string, kind: string, file: string) =>
  ({ label: `${state}, ${column}`, width: 160, state, size: column, change: { file, kind } }) as unknown as Line;

describe('nameOf', () => {
  it("takes the page from a state's first word and the name from the rest", () => {
    expect(nameOf('poll-add_game')).toEqual({ page: 'Poll', name: 'Add game' });
    expect(nameOf('snapshots/home')).toEqual({ page: 'Home', name: 'Home' });
  });

  it("names a crawled state's page by its path", () => {
    expect(nameOf('route-dialog-about', { path: '/plays/1', popups: [], parts: [] })).toEqual({
      page: 'Plays',
      name: 'Dialog about',
    });
    expect(nameOf('route-x', { path: '/', popups: [], parts: [] }).page).toBe('Home');
  });
});

describe('partsChanged', () => {
  const parts = [
    { name: 'page', x: 0, y: 0, w: 100, h: 100 },
    { name: 'toolbar', x: 0, y: 0, w: 100, h: 10 },
  ];

  it('names the smallest part holding each change, once, in CSS pixels', () => {
    const boxes = [
      { x: 2, y: 2, w: 4, h: 4 },
      { x: 20, y: 4, w: 4, h: 4 },
      { x: 2, y: 100, w: 4, h: 4 },
      { x: 500, y: 500, w: 4, h: 4 },
    ];
    expect(partsChanged(boxes, { popups: [], parts, width: 100 }, 200)).toEqual(['toolbar', 'page']);
  });

  it('names nothing without parts', () => {
    expect(partsChanged([{ x: 0, y: 0, w: 1, h: 1 }], undefined, 10)).toEqual([]);
    expect(partsChanged([{ x: 0, y: 0, w: 1, h: 1 }], { popups: [], parts }, 10)).toEqual(['toolbar']);
  });
});

describe('model', () => {
  it('groups views by page and screen, with pictures, outlines and pop-ups', async () => {
    const [before, after] = [mkdtempSync(path.join(tmpdir(), 'b-')), mkdtempSync(path.join(tmpdir(), 'a-'))];
    for (const [dir, changed] of [
      [before, false],
      [after, true],
    ] as const) {
      for (const f of ['p-dark.png', 'p-light.png', 'gone.png', 'new.png'])
        writeFileSync(path.join(dir, f), png(changed));
    }
    mkdirSync(path.join(after, 'coverage'));
    writeFileSync(
      path.join(after, 'coverage/shots-0.jsonl'),
      JSON.stringify({
        pngs: ['p-dark.png'],
        open: [{ name: 'Menu' }],
        width: 80,
        parts: [{ name: 'header', x: 0, y: 0, w: 80, h: 20 }],
      }),
    );
    const pages = await model({
      rows: [
        row('zed-new', 'phone', 'added', 'new.png'),
        row('poll-a', 'phone, dark', 'changed', 'p-dark.png'),
        row('poll-a', 'phone, light', 'changed', 'p-light.png'),
        row('poll-b', 'phone', 'removed', 'gone.png'),
      ],
      before,
      after,
      pixels: PIXELS,
      encode: async (img) => `data:${img.width}`,
    });
    expect(pages.map((p) => [p.name, p.screens.map((s) => s.name)])).toEqual([
      ['Poll', ['A', 'B']],
      ['Zed', ['New']],
    ]);
    const [a, b] = pages[0].screens;
    expect(a.popup).toBe('Menu');
    expect(a.views[0]).toMatchObject({
      before: { src: 'data:80', w: 80, h: 80 },
      after: { src: 'data:80', w: 80, h: 80 },
      changed: ['header'],
    });
    expect(a.views[0].boxes).toHaveLength(1);
    expect(b.views[0].after).toBeUndefined();
    expect(pages[1].screens[0].views[0].before).toBeUndefined();
  });
});
