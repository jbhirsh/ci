import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { quickPng } from '../../lib/test-pixels.ts';
import { capture, cropScreen, inkRows, pngHeight, SCALE, seenPart, stepsOf, withInk } from './capture.ts';
import type { Browser, Page } from './capture.ts';
import { INVENTORY, inventoryKey, taken } from './inventory.ts';
import type { Item, Screen } from './types.ts';

// Only the page runs axe-core, and these tests' page is a stand-in: its text stands in too.
vi.mock('../../lib/app.ts', () => ({ importFromApp: () => Promise.resolve({ default: { source: '/* axe */' } }) }));
// No test waits for a real thread to start.
vi.mock('node:worker_threads', async () => ({ Worker: (await import('./test-ink-thread.ts')).InkThread }));

/** A white PNG with one black block, the size a 4x capture of `w` by `h` CSS pixels would be. */
function png(w: number, h: number, block: [number, number, number, number]): Buffer {
  const W = w * SCALE;
  const H = h * SCALE;
  const data = new Uint8Array(W * H * 4).fill(255);
  const [bx, by, bw, bh] = block.map((n) => n * SCALE);
  for (let y = by; y < by + bh; y++) for (let x = bx; x < bx + bw; x++) data.set([0, 0, 0, 255], (y * W + x) * 4);
  return quickPng({ width: W, height: H, data });
}

const icon = (over: Partial<Item> = {}): Item & { drawsInk: boolean } => ({
  id: 'i',
  label: 'icon',
  kind: 'icon',
  box: { x: 0, y: 0, w: 20, h: 20 },
  drawsInk: true,
  ...over,
});

describe('withInk', () => {
  it("reads an item's ink from the picture, back in CSS pixels", () => {
    const screen: Screen = { width: 40, height: 40, items: [icon()] };
    const [it] = withInk(screen, png(40, 40, [5, 6, 8, 4])).items;
    expect(it.ink).toEqual({ x: 5, y: 6, w: 8, h: 4 });
    expect('drawsInk' in it).toBe(false);
  });

  it('gives null ink to something that drew nothing, and leaves other items alone', () => {
    const plain: Item = { id: 'p', label: 'p', kind: 'box', box: { x: 0, y: 0, w: 5, h: 5 } };
    const screen: Screen = { width: 40, height: 40, items: [icon(), plain] };
    const out = withInk(screen, png(40, 40, [30, 30, 2, 2]));
    expect(out.items[0].ink).toBeNull();
    expect(out.items[1]).toBe(plain);
  });

  it("keeps a control's border out of its label's ink with the item's inset", () => {
    const btn = icon({ kind: 'control', box: { x: 0, y: 0, w: 40, h: 40 } }) as Item & {
      inkInset?: number;
    };
    btn.inkInset = 3;
    const out = withInk({ width: 40, height: 40, items: [btn] }, png(40, 40, [15, 15, 10, 10]));
    expect(out.items[0].ink).toEqual({ x: 15, y: 15, w: 10, h: 10 });
  });
});

describe('capture', () => {
  const calls: string[] = [];
  const measured: string[] = [];
  let scrollY = 0;
  const fake = (screen: Screen, crop: unknown = null): (() => Promise<Browser>) => {
    const page: Page = {
      goto: (u) => Promise.resolve(void calls.push(`goto ${u}`)),
      click: (s) => Promise.resolve(void calls.push(`click ${s}`)),
      fill: (s, v) => Promise.resolve(void calls.push(`fill ${s} ${v}`)),
      keyboard: { press: (k) => Promise.resolve(void calls.push(`press ${k}`)) },
      locator: (s) => ({ waitFor: () => Promise.resolve(void calls.push(`wait ${s}`)) }),
      addStyleTag: () => Promise.resolve(void calls.push('calm')),
      mouse: { move: () => Promise.resolve(void calls.push('park')) },
      evaluate: <T>(f: unknown) => {
        measured.push(String(f));
        if (String(f).includes('lint-axe')) return Promise.resolve([] as T);
        if (f === 'document.documentElement.scrollHeight') return Promise.resolve(900 as T);
        if (f === 'window.scrollY') return Promise.resolve(scrollY as T);
        if (String(f).includes('window.scrollTo(')) calls.push(String(f).replace(/^.*; /, ''));
        return Promise.resolve((String(f).includes('lint-crop') ? crop : screen) as T);
      },
      screenshot: (o) => {
        calls.push(`shot ${o.clip.width}x${o.clip.height}`);
        return Promise.resolve(png(o.clip.width, o.clip.height, [5, 6, 8, 4]));
      },
    };
    return () =>
      Promise.resolve({ newPage: () => Promise.resolve(page), close: () => Promise.resolve(void calls.push('close')) });
  };

  it.each([
    ['only the dialog it is scoped to', '[role=dialog]'],
    ['the whole page with no scope', ''],
  ])('measures %s', async (_, scope) => {
    measured.length = 0;
    const screen: Screen = { width: 40, height: 40, items: [icon()] };
    const crop = scope ? { x: 0, y: 0, w: 40, h: 40, sx: 0, sy: 0 } : undefined;
    await capture('http://x/', [], { width: 40, height: 874, open: fake(screen, crop), scope: scope || undefined });
    const [m] = measured.filter((x) => x.startsWith('(window'));
    expect(m.startsWith(`(window.__lintScope = "${scope}", `)).toBe(true);
  });

  it("keeps the coverage gate's reading of the state, right after its steps, when asked", async () => {
    measured.length = 0;
    taken.clear();
    const screen: Screen = { width: 40, height: 40, items: [icon()] };
    await capture('http://x/', [{ click: 'b' }], { width: 40, height: 874, open: fake(screen) });
    expect(taken.size).toBe(0);
    measured.length = 0;
    await capture('http://x/', [{ click: 'b' }], {
      width: 40,
      height: 874,
      open: fake(screen),
      band: false,
      feature: [],
      keep: true,
    });
    expect([...taken.keys()]).toEqual([inventoryKey('http://x/', [{ click: 'b' }], 40, 874)]);
    // taken before anything is marked or calmed, as the gate's own visit reads it
    expect(measured.findIndex((m) => m === INVENTORY)).toBeLessThan(
      measured.findIndex((m) => m.includes('getAnimations')),
    );
    taken.clear();
  });

  it('cuts a slice of a tall page, takes the sticky bars off it, and starts its items at the viewport top', async () => {
    calls.length = 0;
    measured.length = 0;
    scrollY = 300;
    const it = {
      ...icon(),
      box: { x: 1, y: 350, w: 10, h: 10 },
      textBox: { x: 1, y: 352, w: 10, h: 6 },
    };
    const out = await capture('http://x/', [{ slice: 300 }], {
      width: 40,
      height: 874,
      open: fake({ width: 40, height: 40, items: [it] }),
    });
    scrollY = 0;
    expect(
      measured.some(
        (m) => m.includes("window.scrollTo({ top: 300, left: 0, behavior: 'instant' })") && m.includes("'sticky'"),
      ),
    ).toBe(true);
    expect(out.pageHeight).toBe(900);
    expect(out.screen.items[0].box.y).toBe(50);
    expect(out.screen.items[0].textBox?.y).toBe(52);
  });

  it('scrolls a state to a place without taking its sticky bars off', async () => {
    measured.length = 0;
    await capture('http://x/', [{ scroll: 120 }], {
      width: 40,
      height: 874,
      open: fake({ width: 40, height: 40, items: [icon()] }),
    });
    const c = measured.find((x) => x.includes("window.scrollTo({ top: 120, left: 0, behavior: 'instant' })"));
    expect(c).toBeDefined();
    expect(c).not.toContain("'sticky'");
  });

  it("waits for the page's fonts before it measures", async () => {
    measured.length = 0;
    await capture('http://x/', [], { width: 40, height: 874, open: fake({ width: 40, height: 40, items: [icon()] }) });
    expect(measured.some((c) => c.includes('document.fonts.ready'))).toBe(true);
  });

  it('opens the page, runs the steps, calms it, measures and clips to one screen', async () => {
    calls.length = 0;
    const screen: Screen = { width: 40, height: 40, items: [icon()] };
    const out = await capture(
      'http://x/',
      [{ click: '#a' }, { fill: ['#b', 'v'] }, { press: 'Enter' }, { wait: '#c' }, { goto: 'http://y/' }],
      { width: 40, height: 874, open: fake(screen) },
    );
    expect(calls).toEqual([
      'goto http://x/',
      'click #a',
      'fill #b v',
      'press Enter',
      'wait #c',
      'goto http://y/',
      'calm',
      'park',
      'shot 40x40',
      'close',
    ]);
    expect(out.screen.items[0].ink).toEqual({ x: 5, y: 6, w: 8, h: 4 });
  });

  it('cuts the picture and the items to the scoped component', async () => {
    calls.length = 0;
    const screen: Screen = {
      width: 402,
      height: 300,
      items: [icon({ box: { x: 30, y: 120, w: 20, h: 20 } })],
    };
    const out = await capture('http://x/', [], {
      width: 402,
      height: 874,
      open: fake(screen, { x: 20, y: 100, w: 60, h: 50, sx: 0, sy: 0 }),
      scope: '#panel',
    });
    expect(calls).toContain('shot 60x50');
    expect(out.screen).toMatchObject({ width: 60, height: 50 });
    expect(out.screen.items[0].box).toMatchObject({ x: 10, y: 20 });
  });

  it('says so when the scope matches nothing', async () => {
    const screen: Screen = { width: 40, height: 40, items: [icon()] };
    await expect(
      capture('http://x/', [], { width: 40, height: 874, open: fake(screen, null), scope: '#gone' }),
    ).rejects.toThrow('nothing matches --scope #gone');
  });

  it('closes the browser even when a step fails', async () => {
    calls.length = 0;
    const open = fake({ width: 1, height: 1, items: [] });
    const browser = await open();
    const failing = () =>
      Promise.resolve({
        ...browser,
        newPage: async () => ({
          ...(await browser.newPage({
            viewport: { width: 1, height: 1 },
            deviceScaleFactor: 1,
            colorScheme: 'dark',
          })),
          click: () => {
            return Promise.reject(new Error('no such button'));
          },
        }),
      });
    await expect(capture('u', [{ click: '#nope' }], { width: 40, height: 40, open: failing })).rejects.toThrow(
      'no such button',
    );
    expect(calls).toContain('close');
  });
});

describe('cropScreen', () => {
  const at = (y: number, h = 10): Item => ({
    id: String(y),
    label: 'x',
    kind: 'text',
    box: { x: 50, y, w: 20, h },
  });
  it('moves items to the component corner, and drops what is outside it', () => {
    const s: Screen = { width: 402, height: 900, items: [at(10), at(120), at(190, 30)] };
    const out = cropScreen(s, { x: 20, y: 100, w: 300, h: 100, sx: 0, sy: 0 }, 874);
    expect(out.width).toBe(300);
    expect(out.height).toBe(100);
    expect(out.items.map((i) => i.box.y)).toEqual([20]);
    expect(out.items[0].box.x).toBe(30);
  });
  it('cuts a feature region to the picture and drops one outside it', () => {
    const f = (y: number, h: number) => ({ name: 'Tags', box: { x: 40, y, w: 100, h } });
    const s: Screen = {
      width: 402,
      height: 900,
      items: [at(120)],
      features: [f(150, 30), f(160, 100), f(180, 400), f(50, 40), f(500, 40)],
    };
    const out = cropScreen(s, { x: 20, y: 100, w: 300, h: 100, sx: 0, sy: 0 }, 874);
    // inside: 50..80. 60..160 is cut at 100 and kept (40% shows). 80..480 would show 5%, a sliver of another part, so
    // dropped. Above and below the picture are dropped.
    expect(out.features?.map((x) => [x.box.y, x.box.h])).toEqual([
      [50, 30],
      [60, 40],
    ]);
    expect(out.features?.[0].box.x).toBe(20);
  });
  it('moves the rows of its words and its tap area with the box', () => {
    const w: Item = {
      ...at(1120, 20),
      caps: { top: 1124, base: 1134 },
      tap: { x: 40, y: 1110, w: 44, h: 44 },
    };
    const out = cropScreen(
      { width: 402, height: 900, items: [w] },
      { x: 20, y: 100, w: 300, h: 100, sx: 0, sy: 1000 },
      874,
    );
    expect(out.items[0].caps).toEqual({ top: 24, base: 34 });
    expect(out.items[0].tap).toEqual({ x: 20, y: 10, w: 44, h: 44 });
  });
  it('is only as tall as the viewport shows of the component', () => {
    const out = cropScreen({ width: 402, height: 900, items: [] }, { x: 0, y: 800, w: 100, h: 500, sx: 0, sy: 0 }, 874);
    expect(out.height).toBe(74);
  });
});

describe('stepsOf', () => {
  it('reads a list and refuses anything else', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'steps-'));
    writeFileSync(path.join(dir, 'ok.json'), '[{"click":"#a"}]');
    writeFileSync(path.join(dir, 'bad.json'), '{"click":"#a"}');
    expect(stepsOf(path.join(dir, 'ok.json'))).toEqual([{ click: '#a' }]);
    expect(() => stepsOf(path.join(dir, 'bad.json'))).toThrow('expected a list of steps');
  });
});

describe('band', () => {
  const items = [
    { ...icon({ id: 'a' }), box: { x: 4, y: 100, w: 20, h: 20 } },
    { ...icon({ id: 'b' }), box: { x: 4, y: 140, w: 20, h: 10 } },
    { id: 'p', label: 'p', kind: 'box', box: { x: 0, y: 0, w: 40, h: 300 } } as Item,
  ];
  const screen: Screen = { width: 40, height: 300, items };

  it('is the part the ink is read in, a margin and a pixel round the items that draw ink', () => {
    expect(inkRows(screen)).toEqual({ x: 1, y: 97, w: 26, h: 56 });
    expect(inkRows({ ...screen, items: [{ ...items[0], box: { ...items[0].box, y: 0 } }] }).y).toBe(0);
    expect(inkRows({ width: 40, height: 300, items: [items[2]] })).toEqual({
      x: 0,
      y: 0,
      w: 1,
      h: 1,
    });
    // and never past the screen's own side
    expect(inkRows({ ...screen, items: [{ ...items[0], box: { ...items[0].box, x: 30 } }] })).toEqual({
      x: 27,
      y: 97,
      w: 13,
      h: 26,
    });
  });

  it('stays inside the picture when every item that draws ink is off it', () => {
    const off = (box: Item['box']) => inkRows({ ...screen, items: [{ ...items[0], box }] });
    expect(off({ x: 500, y: 100, w: 20, h: 20 })).toMatchObject({ x: 39, w: 1 });
    expect(off({ x: 4, y: 900, w: 20, h: 20 })).toMatchObject({ y: 299, h: 1 });
  });

  it('takes only that part and reads the same ink as the whole picture', async () => {
    // the black blocks sit 3px in and 5px down in each icon
    const whole = (() => {
      const W = 40 * SCALE;
      const H = 300 * SCALE;
      const data = new Uint8Array(W * H * 4).fill(255);
      for (const y of [105, 145])
        for (let r = y * SCALE; r < (y + 4) * SCALE; r++)
          for (let c = 7 * SCALE; c < 11 * SCALE; c++) data.set([0, 0, 0, 255], (r * W + c) * 4);
      return { data };
    })();
    const clips: { x: number; y: number; width: number; height: number }[] = [];
    const browser = (page: Partial<Page>) => () =>
      Promise.resolve({
        newPage: () => Promise.resolve(page),
        close: () => Promise.resolve(undefined),
      } as unknown as Browser);
    const make = (): Partial<Page> => ({
      goto: () => Promise.resolve(undefined),
      addStyleTag: () => Promise.resolve(undefined),
      mouse: { move: () => Promise.resolve(undefined) },
      evaluate: ((f: string) =>
        Promise.resolve(
          f.includes('lint-axe')
            ? []
            : f === 'document.documentElement.scrollHeight'
              ? 300
              : f === 'window.scrollY'
                ? 0
                : screen,
        )) as Page['evaluate'],
      screenshot: (o) => {
        clips.push({ x: o.clip.x, y: o.clip.y, width: o.clip.width, height: o.clip.height });
        const W = o.clip.width * SCALE;
        const rows = new Uint8Array(W * o.clip.height * SCALE * 4);
        for (let r = 0; r < o.clip.height * SCALE; r++)
          rows.set(
            whole.data.subarray(
              ((o.clip.y * SCALE + r) * 40 * SCALE + o.clip.x * SCALE) * 4,
              ((o.clip.y * SCALE + r) * 40 * SCALE + (o.clip.x + o.clip.width) * SCALE) * 4,
            ),
            r * W * 4,
          );
        return Promise.resolve(quickPng({ width: W, height: o.clip.height * SCALE, data: rows }));
      },
    });
    const full = await capture('http://x/', [], { width: 40, height: 300, open: browser(make()) });
    const band = await capture('http://x/', [], { width: 40, height: 300, open: browser(make()), band: true });
    expect(clips).toEqual([
      { x: 0, y: 0, width: 40, height: 300 },
      { x: 1, y: 97, width: 26, height: 56 },
    ]);
    expect(band.screen).toEqual(full.screen);
    expect(band.screen.items[0].ink).toEqual({ x: 7, y: 105, w: 4, h: 4 });
  });
});

describe('a component that starts above the viewport', () => {
  it('is cropped to the part the browser can draw (good: inside the viewport is unchanged)', () => {
    expect(seenPart({ x: 5, y: 10, w: 100, h: 200, sx: 0, sy: 0 })).toEqual({
      x: 5,
      y: 10,
      w: 100,
      h: 200,
      sx: 0,
      sy: 0,
    });
  });
  it('loses the rows above the top and the columns left of the edge (bad: a phone frame cut by the top)', () => {
    expect(seenPart({ x: -3, y: -44, w: 402, h: 1040, sx: 0, sy: 0 })).toEqual({
      x: 0,
      y: 0,
      w: 399,
      h: 996,
      sx: 0,
      sy: 0,
    });
  });
  it('measures a screen as tall as the picture that can be taken of it', () => {
    const it: Item = { id: 'a', label: 'a', kind: 'text', box: { x: 0, y: -40, w: 20, h: 10 } };
    const s: Screen = {
      width: 402,
      height: 1400,
      items: [it, { ...it, id: 'b', box: { x: 0, y: 20, w: 20, h: 10 } }],
    };
    const out = cropScreen(s, { x: 0, y: -44, w: 402, h: 1040, sx: 0, sy: 0 }, 1400);
    expect(out.height).toBe(996);
    expect(out.items.map((i) => i.id)).toEqual(['b']);
  });
  it('reads a PNG height from its header', () => {
    const b = Buffer.alloc(33);
    b.writeUInt32BE(3984, 20);
    expect(pngHeight(b)).toBe(3984);
  });
});

describe('cropScreen keeps what the page marks', () => {
  it('carries the count of marked components, so what is outside them can be left out', () => {
    const s: Screen = { width: 402, height: 900, items: [], tops: 2, names: ['a'] };
    const out = cropScreen(s, { x: 0, y: 0, w: 300, h: 100, sx: 0, sy: 0 }, 874);
    expect([out.tops, out.names]).toEqual([2, ['a']]);
  });
});
