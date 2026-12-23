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
    const at = (path: string, opened: string[] = []) => ({ path, popups: [], opened, parts: [] });
    // what was opened names the screen: the route's other page and a step, then a dialog
    expect(
      nameOf(
        'route-score-param-param-page-card-deck-golf-step-start',
        at('/score/card-deck/golf', ['card-deck/golf', 'start']),
      ),
    ).toEqual({ page: 'Score', name: 'Card deck golf, Start' });
    expect(nameOf('route-plays-id-dialog-about', at('/plays/1', ['About']))).toEqual({
      page: 'Plays',
      name: 'About',
    });
    // nothing opened: the route's own words past its page, never a parameter
    expect(nameOf('route-poll-new', at('/poll/new'))).toEqual({ page: 'Poll', name: 'New' });
    expect(nameOf('route-plays-id', at('/plays/1'))).toEqual({ page: 'Plays', name: 'Plays' });
    expect(nameOf('route-coming_soon', at('/coming-soon'))).toEqual({ page: 'Coming soon', name: 'Coming soon' });
    expect(nameOf('route-score-param-param', at('/score/card-deck/euchre'))).toEqual({ page: 'Score', name: 'Score' });
    expect(nameOf('route', at('/'))).toEqual({ page: 'Home', name: 'Home' });
    expect(nameOf('route-x', { path: '/', popups: [], opened: [], parts: [] }).page).toBe('Home');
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
    expect(partsChanged(boxes, { popups: [], opened: [], parts, width: 100 }, 200)).toEqual(['toolbar', 'page']);
  });

  it('names nothing without parts', () => {
    expect(partsChanged([{ x: 0, y: 0, w: 1, h: 1 }], undefined, 10)).toEqual([]);
    expect(partsChanged([{ x: 0, y: 0, w: 1, h: 1 }], { popups: [], opened: [], parts }, 10)).toEqual(['toolbar']);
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

describe('nameOf, the edges', () => {
  it('reads runs of separators as one, and drops those at an end', () => {
    expect(nameOf('poll--add__a--game_')).toEqual({ page: 'Poll', name: 'Add a game' });
    expect(nameOf('a__b', { path: '/x', popups: [], opened: [], parts: [] })).toEqual({ page: 'A', name: 'B' });
    expect(nameOf('-poll')).toEqual({ page: 'Poll', name: 'Poll' });
    expect(nameOf('route-x', { path: '/coming_soon', popups: [], opened: [], parts: [] }).page).toBe('Coming soon');
  });

  it('names a crawled state like any other when its path is unknown', () => {
    expect(nameOf('route-dialog')).toEqual({ page: 'Route', name: 'Dialog' });
    expect(nameOf('route-dialog', { popups: [], opened: [], parts: [] })).toEqual({ page: 'Route', name: 'Dialog' });
  });
});

describe('model, a crawled screen', () => {
  const built = async (state: string, line: object) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'c-'));
    writeFileSync(path.join(dir, 'new.png'), png(true));
    mkdirSync(path.join(dir, 'coverage'));
    writeFileSync(path.join(dir, 'coverage/shots-0.jsonl'), JSON.stringify({ pngs: ['new.png'], ...line }));
    const [page] = await model({
      rows: [row(state, 'phone', 'added', 'new.png')],
      before: dir,
      after: dir,
      pixels: PIXELS,
      encode: async () => 'data:',
    });
    return page.screens[0];
  };

  it('says what was opened once, in its name, and never calls a step a pop-up', async () => {
    const open = [{ role: 'dialog', name: 'About' }];
    expect(await built('route-plays-dialog-about', { path: '/plays', open })).toMatchObject({ name: 'About' });
    expect((await built('route-plays-dialog-about', { path: '/plays', open })).popup).toBeUndefined();
    expect((await built('plays-about', { path: '/plays', open })).popup).toBe('About');
    expect((await built('plays-start', { open: [{ role: 'step', name: 'Start' }] })).popup).toBeUndefined();
    // with no path the name comes from the file, so the pop-up is still said
    expect((await built('route-plays', { open })).popup).toBe('About');
    expect((await built('en-route-plays', { path: '/en', open })).popup).toBe('About');
  });
});

describe('model, two screens of one name', () => {
  it('tells them apart by path, ids left out, then by number', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'd-'));
    const shots = [
      ['route-plays', '/plays'],
      ['route-plays-id', '/plays/12'],
      ['route-plays-id-b', '/plays/0f0f0f0f'],
      ['route-plays-param', '/plays/catan'],
      ['plays', undefined],
    ] as const;
    mkdirSync(path.join(dir, 'coverage'));
    for (const [state] of shots) writeFileSync(path.join(dir, `${state}.png`), png(true));
    writeFileSync(
      path.join(dir, 'coverage/shots-0.jsonl'),
      shots.map(([state, at]) => JSON.stringify({ pngs: [`${state}.png`], path: at })).join('\n'),
    );
    const [page] = await model({
      rows: shots.map(([state]) => row(state.replace('-b', '-id'), 'phone', 'added', `${state}.png`)),
      before: dir,
      after: dir,
      pixels: PIXELS,
      encode: async () => 'data:',
    });
    const names = page.screens.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain('Plays (/plays/id)');
    expect(page.screens.every((s) => !('path' in s))).toBe(true);
  });
});

describe('partsChanged, the edges', () => {
  const at = (x: number, y: number) => ({ x: x - 1, y: y - 1, w: 2, h: 2 });
  const facts = { popups: [], opened: [], parts: [{ name: 'p', x: 10, y: 20, w: 30, h: 40 }] };

  it('holds a change on its border and not one past it', () => {
    for (const [x, y] of [
      [10, 20],
      [40, 60],
    ]) {
      expect(partsChanged([at(x, y)], facts, 0)).toEqual(['p']);
    }
    for (const [x, y] of [
      [9, 30],
      [41, 30],
      [20, 19],
      [20, 61],
    ]) {
      expect(partsChanged([at(x, y)], facts, 0)).toEqual([]);
    }
  });

  it('scales both ways from the picture to the page', () => {
    expect(partsChanged([at(60, 100)], { ...facts, width: 100 }, 200)).toEqual(['p']);
  });

  it('takes the part with the smaller area, however long it is', () => {
    const parts = [
      { name: 'square', x: 0, y: 0, w: 5, h: 5 },
      { name: 'strip', x: 0, y: 0, w: 20, h: 1 },
    ];
    for (const list of [parts, [...parts].reverse()]) {
      expect(partsChanged([{ x: 0, y: 0, w: 1, h: 1 }], { popups: [], opened: [], parts: list }, 0)).toEqual(['strip']);
    }
  });
});

describe('model, the edges', () => {
  const rows = [
    row('s-z', 'phone, dark', 'changed', 'one/a.png'),
    row('s-z', 'desktop', 'changed', 'one/b.png'),
    row('s-z', 'phone, light', 'changed', 'one/c.png'),
    row('s-z', 'phone, dark', 'changed', 'two/a.png'),
    row('s-a', 'phone', 'added', 'one/d.png'),
    row('s-r', 'phone', 'removed', 'one/e.png'),
  ];

  it('splits only views that would hide one another, names them by folder, and sorts screens', async () => {
    const [before, after] = [mkdtempSync(path.join(tmpdir(), 'b-')), mkdtempSync(path.join(tmpdir(), 'a-'))];
    for (const [dir, changed] of [
      [before, false],
      [after, true],
    ] as const) {
      for (const f of ['one/a.png', 'one/b.png', 'one/c.png', 'one/d.png', 'one/e.png', 'two/a.png']) {
        mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
        writeFileSync(path.join(dir, f), png(changed));
      }
    }
    const [page] = await model({ rows, before, after, pixels: PIXELS, encode: async () => 'x' });
    expect(page.screens.map((s) => [s.name, s.views.length])).toEqual([
      ['A', 1],
      ['R', 1],
      ['Z', 3],
      ['Z (two)', 1],
    ]);
    expect(page.screens[0].views[0].boxes).toEqual([]);
    expect(page.screens[1].views[0].boxes).toEqual([]);
  });
});
