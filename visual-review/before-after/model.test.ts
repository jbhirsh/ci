import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { quickPng } from '../../lib/test-pixels.ts';
import { PIXELS } from '../../lib/pixels.ts';
import { model, nameOf, partsChanged, screenTitles } from './model.ts';
import type { Line } from '../table.ts';

const png = (changed = false) => {
  const img = new PNG({ width: 80, height: 80 });
  img.data.fill(255);
  if (changed) for (let i = 0; i < 80 * 8 * 4; i += 4) img.data.fill(0, i, i + 3);
  return quickPng(img);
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
      encode: (img) => Promise.resolve(`data:${img.width}`),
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
      encode: () => Promise.resolve('data:'),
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
      encode: () => Promise.resolve('data:'),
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
    const [page] = await model({ rows, before, after, pixels: PIXELS, encode: () => Promise.resolve('x') });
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

describe('screenTitles', () => {
  const row = (file: string, state: string | undefined): Line => ({
    label: file,
    width: 300,
    state,
    change: { file, kind: 'added', after: 'x', size: { width: 2, height: 2 } },
  });
  const sidecar = (...lines: object[]) => {
    const dir = mkdtempSync(path.join(tmpdir(), 't-'));
    mkdirSync(path.join(dir, 'coverage'));
    writeFileSync(path.join(dir, 'coverage/shots-0.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n'));
    return dir;
  };
  const RULES = 'route-rules-param-page-analyze-me-region-rule-helper-tab-game-end';

  it('names a crawled screen by what was opened and any other by its words', () => {
    const dir = sidecar({
      pngs: ['r.png'],
      path: '/rules/analyze-me',
      open: [
        { name: 'analyze-me', role: 'page' },
        { name: 'Rule Helper', role: 'region' },
        { name: 'Game end', role: 'tab' },
      ],
    });
    const rows = [
      row('r.png', RULES),
      row('r-dark.png', `${RULES}-dark`),
      row('h.png', 'home-add__game-light'),
      row('p.png', 'phone/poll'),
      row('n.png', 'route-about-us'),
      row('__.png', '__'),
      row('loose/file.png', undefined),
    ];
    expect(Object.fromEntries(screenTitles(rows, [dir]))).toEqual({
      [RULES]: 'Analyze me, Rule Helper, Game end',
      'home-add__game': 'Home add game',
      'phone/poll': 'Poll',
      'route-about-us': 'Route about us',
      __: '__',
    });
  });

  it('tells apart two screens of one name, and reads facts from either tree', () => {
    const open = [{ name: 'Rules', role: 'dialog' }];
    const before = sidecar({ pngs: ['a.png'], path: '/poll', open });
    const after = sidecar({ pngs: ['b-dark.png'], path: '/games', open });
    const rows = [
      row('b.png', 'route-games-rules'),
      row('b-dark.png', 'route-games-rules-dark'),
      row('a.png', 'route-poll-rules'),
    ];
    expect([...screenTitles(rows, [before, after]).values()]).toEqual(['Games, Rules', 'Poll, Rules']);
  });
});

describe('screenTitles, numbering', () => {
  it('numbers screens of one name and path by their states, ids left out of the path', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'n-'));
    mkdirSync(path.join(dir, 'coverage'));
    const line = { pngs: ['b.png', 'a.png'], path: '/games/42', open: [{ name: 'Rules', role: 'dialog' }] };
    writeFileSync(path.join(dir, 'coverage/shots-0.jsonl'), JSON.stringify(line));
    const rows: Line[] = ['b', 'a'].map((x) => ({
      label: x,
      width: 300,
      state: `route-games-${x}`,
      change: { file: `${x}.png`, kind: 'added', after: 'x', size: { width: 2, height: 2 } },
    }));
    expect(Object.fromEntries(screenTitles(rows, [dir]))).toEqual({
      'route-games-a': 'Games, Rules (/games/id)',
      'route-games-b': 'Games, Rules (/games/id) 2',
    });
  });
});

describe("screenTitles, a name's page", () => {
  it('adds the page to a one-step name, unless it is Home or the name itself, and keeps the first view', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'p-'));
    mkdirSync(path.join(dir, 'coverage'));
    const lines = [
      { pngs: ['new.png'], path: '/poll/new' },
      { pngs: ['home.png'], path: '/', open: [{ name: 'Add game', role: 'dialog' }] },
      { pngs: ['plays.png'], path: '/plays' },
      { pngs: ['first.png'], path: '/games', open: [{ name: 'Filters', role: 'menu' }] },
      { pngs: ['second.png'], path: '/games', open: [{ name: 'Sort', role: 'menu' }] },
    ];
    writeFileSync(path.join(dir, 'coverage/shots-0.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n'));
    const rows: Line[] = [
      ['new', 'route-poll-new'],
      ['home', 'route-home-add'],
      ['plays', 'route-plays'],
      ['first', 'route-games-x'],
      ['second', 'route-games-x-dark'],
    ].map(([x, state]) => ({
      label: x,
      width: 300,
      state,
      change: { file: `${x}.png`, kind: 'added', after: 'x', size: { width: 2, height: 2 } },
    }));
    expect([...screenTitles(rows, [dir]).values()].sort()).toEqual([
      'Add game',
      'Games, Filters',
      'Plays',
      'Poll, New',
    ]);
  });
});
