import { beforeEach, describe, expect, it, vi } from 'vitest';
import { quickPng } from '../../lib/test-pixels.ts';

const app = vi.hoisted<{ mod: unknown }>(() => ({ mod: undefined }));
vi.mock('../../lib/app.ts', () => ({ importFromApp: () => Promise.resolve(app.mod) }));
// No test waits for a real thread to start.
vi.mock('node:worker_threads', async () => ({ Worker: (await import('./test-ink-thread.ts')).InkThread }));

import { capture, cropScreen, launch, runSteps, SCALE, withInk } from './capture.ts';
import type { Page } from './capture.ts';
import type { Box, Item, Screen } from './types.ts';

const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
const text = (id: string, b: Box, extra: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'text',
  box: b,
  ...extra,
});

describe('launch', () => {
  // a kind whose browser, once launched and connected to, is its name
  const kind = (name: string) => ({
    launchServer: () => Promise.resolve({ wsEndpoint: () => name, kill: async () => {} }),
    connect: (endpoint: string) => Promise.resolve({ name: endpoint, close: async () => {} }),
  });
  const launched = async () => ((await launch()) as unknown as { name: string }).name;
  beforeEach(() => {
    app.mod = undefined;
  });
  it('launches the named webkit of the module', async () => {
    app.mod = { webkit: kind('named') };
    expect(await launched()).toBe('named');
  });
  it('launches the default export’s webkit when the module has none of its own', async () => {
    app.mod = { default: { webkit: kind('default') } };
    expect(await launched()).toBe('default');
  });
  it('prefers the module’s own webkit to the default’s', async () => {
    app.mod = { webkit: kind('named'), default: { webkit: kind('default') } };
    expect(await launched()).toBe('named');
  });
  it('says so when playwright has no webkit', async () => {
    app.mod = { default: {} };
    await expect(launch()).rejects.toThrow("playwright has no webkit: install the app's");
    app.mod = {};
    await expect(launch()).rejects.toThrow('playwright has no webkit');
  });
});

describe('runSteps', () => {
  const recorder = (failOn?: string, timeout = true) => {
    const calls: string[] = [];
    const page = {
      click: (s: string) => {
        calls.push(`click ${s}`);
        if (s === failOn) return Promise.reject(new Error('missing'));

        return Promise.resolve();
      },
      fill: (s: string, v: string) => Promise.resolve(void calls.push(`fill ${s} ${v}`)),
      keyboard: { press: (k: string) => Promise.resolve(void calls.push(`press ${k}`)) },
      goto: (u: string) => Promise.resolve(void calls.push(`goto ${u}`)),
      evaluate: (s: string) => Promise.resolve(void calls.push(`eval ${s}`)),
      locator: (s: string) => ({ waitFor: () => Promise.resolve(void calls.push(`wait ${s}`)) }),
      ...(timeout ? { setDefaultTimeout: (ms: number) => void calls.push(`timeout ${ms}`) } : {}),
    } as unknown as Page;
    return { calls, page };
  };
  it('runs a script step in the page, and nothing else', async () => {
    const { calls, page } = recorder();
    await runSteps(page, [{ run: 'doIt()' }]);
    expect(calls).toEqual(['eval doIt()']);
  });
  it('does not shorten the wait of a strict run', async () => {
    const { calls, page } = recorder();
    await runSteps(page, [{ click: 'a' }]);
    expect(calls).toEqual(['click a']);
  });
  it('shortens the wait to two seconds and skips a step whose element is missing, running the rest', async () => {
    const { calls, page } = recorder('b');
    await runSteps(
      page,
      [{ click: 'a' }, { click: 'b' }, { fill: ['c', 'v'] }, { press: 'Enter' }, { wait: 'w' }],
      true,
    );
    expect(calls).toEqual(['timeout 2000', 'click a', 'click b', 'fill c v', 'press Enter', 'wait w']);
  });
  it('runs a lenient list on a page that cannot set a timeout', async () => {
    const { calls, page } = recorder(undefined, false);
    await runSteps(page, [{ click: 'a' }], true);
    expect(calls).toEqual(['click a']);
  });
  it('fails a strict run at the first missing element', async () => {
    const { calls, page } = recorder('b');
    await expect(runSteps(page, [{ click: 'b' }, { click: 'c' }])).rejects.toThrow('missing');
    expect(calls).toEqual(['click b']);
  });
});

describe('capture of a scrolled and scoped page', () => {
  beforeEach(() => {
    app.mod = { default: { source: '/* axe */' } };
  });
  type Shot = { fullPage: boolean; omitBackground?: boolean; clip: Box & { width?: number } };
  const png = (w: number, h: number) =>
    quickPng({
      width: w * SCALE,
      height: h * SCALE,
      data: new Uint8Array(w * SCALE * h * SCALE * 4).fill(255),
    });
  const run = async (
    screen: Screen,
    opts: { scrollY?: number; crop?: unknown; scope?: string; shotHeight?: number } = {},
  ) => {
    const shots: Shot[] = [];
    const styles: string[] = [];
    const page = {
      goto: () => Promise.resolve(undefined),
      addStyleTag: (o: { content: string }) => Promise.resolve(void styles.push(o.content)),
      mouse: { move: () => Promise.resolve(undefined) },
      evaluate: (f: string) =>
        Promise.resolve(
          f.includes('lint-axe')
            ? []
            : f === 'document.documentElement.scrollHeight'
              ? 900
              : f === 'window.scrollY'
                ? (opts.scrollY ?? 0)
                : f.includes('lint-crop')
                  ? (opts.crop ?? null)
                  : screen,
        ),
      screenshot: (o: Shot & { clip: { width: number; height: number } }) => {
        shots.push(o);
        return Promise.resolve(png(o.clip.width, opts.shotHeight ?? o.clip.height));
      },
    } as unknown as Page;
    const open = () =>
      Promise.resolve({ newPage: () => Promise.resolve(page), close: () => Promise.resolve(undefined) });
    const out = await capture('u', [], { width: screen.width, height: 874, open, scope: opts.scope });
    return { out, shots, styles };
  };

  it('starts every row of a scrolled page at the viewport top', async () => {
    const s: Screen = {
      width: 40,
      height: 40,
      items: [
        text('a', box(1, 350, 10, 10), {
          tap: box(1, 340, 44, 44),
          caps: { top: 352, base: 358 },
        }),
      ],
      features: [{ name: 'f', box: box(0, 330, 30, 20) }],
    };
    const { out } = await run(s, { scrollY: 300 });
    expect(out.screen.items[0].box).toEqual(box(1, 50, 10, 10));
    expect(out.screen.items[0].tap).toEqual(box(1, 40, 44, 44));
    expect(out.screen.items[0].caps).toEqual({ top: 52, base: 58 });
    expect(out.screen.features).toEqual([{ name: 'f', box: box(0, 30, 30, 20) }]);
    expect(out.scrollY).toBe(300);
  });

  it('names how much shorter a picture is than the screen it was measured on', async () => {
    const s: Screen = { width: 40, height: 40, items: [] };
    await expect(run(s, { shotHeight: 30 })).rejects.toThrow(
      'the picture is 10px shorter than the screen it was measured on (page)',
    );
    await expect(
      run(s, { scope: '#p', crop: { x: 0, y: 0, w: 40, h: 40, sx: 0, sy: 0 }, shotHeight: 38 }),
    ).rejects.toThrow('the picture is 2px shorter than the screen it was measured on (#p)');
  });

  it('takes a second, clear picture of the scoped component at its corner', async () => {
    const s: Screen = { width: 402, height: 300, items: [] };
    const { shots, styles } = await run(s, {
      scope: '#panel',
      crop: { x: 20, y: 100, w: 60, h: 40, sx: 0, sy: 0 },
    });
    expect(shots).toHaveLength(2);
    expect(shots[0]).toMatchObject({ fullPage: false, clip: { x: 20, y: 100 } });
    expect(shots[0].omitBackground).toBeUndefined();
    expect(shots[1]).toEqual({
      fullPage: false,
      omitBackground: true,
      clip: { x: 20, y: 100, width: 60, height: 40 },
    });
    expect(styles.at(-1)).toContain('#panel,#panel *{visibility:visible!important}');
  });

  it('takes one picture of a page with no scope', async () => {
    const { shots } = await run({ width: 40, height: 40, items: [] });
    expect(shots).toHaveLength(1);
    expect(shots[0].fullPage).toBe(false);
  });
});

describe('cropScreen in detail', () => {
  const C = { x: 0, y: 0, w: 100, h: 100, sx: 0, sy: 0 };
  const keep = (b: Box, kind: Item['kind'] = 'text', c = C) =>
    cropScreen({ width: 400, height: 900, items: [text('a', b, { kind })] }, c, c.h + c.y).items.length === 1;

  it('moves every position by the corner and the page scroll', () => {
    const c = { x: 20, y: 100, w: 300, h: 200, sx: 5, sy: 1000 };
    const it = text('a', box(55, 1120, 10, 10), {
      textBox: box(56, 1121, 5, 5),
      caps: { top: 1122, base: 1128 },
      tap: box(50, 1110, 44, 44),
      beside: box(60, 1125, 5, 5),
    });
    const [o] = cropScreen({ width: 402, height: 2000, items: [it] }, c, 874).items;
    expect(o.box).toEqual(box(30, 20, 10, 10));
    expect(o.textBox).toEqual(box(31, 21, 5, 5));
    expect(o.caps).toEqual({ top: 22, base: 28 });
    expect(o.tap).toEqual(box(25, 10, 44, 44));
    expect(o.beside).toEqual(box(35, 25, 5, 5));
  });

  it('moves what axe and the motion check found by the corner and the page scroll', () => {
    const hit = { rule: 'r', box: box(55, 1120, 10, 10) } as never;
    const c = { x: 20, y: 100, w: 300, h: 200, sx: 5, sy: 1000 };
    const out = cropScreen({ width: 402, height: 2000, items: [], axe: [hit], motion: [hit] }, c, 874);
    expect(out.axe).toEqual([{ rule: 'r', box: box(30, 20, 10, 10) }]);
    expect(out.motion).toEqual([{ rule: 'r', box: box(30, 20, 10, 10) }]);
  });

  it('keeps an item that starts a pixel outside the left or top edge, and drops one further out', () => {
    expect(keep(box(-1, 10, 10, 10))).toBe(true);
    expect(keep(box(-1.1, 10, 10, 10))).toBe(false);
    expect(keep(box(10, -1, 10, 10))).toBe(true);
    expect(keep(box(10, -1.1, 10, 10))).toBe(false);
    expect(keep(box(10, -1, 10, 10), 'box')).toBe(true);
    expect(keep(box(10, -1.1, 10, 10), 'box')).toBe(false);
  });
  it('keeps an item that ends a pixel past the right edge, a box up to a width more', () => {
    expect(keep(box(91, 10, 10, 10))).toBe(true);
    expect(keep(box(91.1, 10, 10, 10))).toBe(false);
    expect(keep(box(10, 10, 191, 10), 'box')).toBe(true);
    expect(keep(box(10, 10, 191.1, 10), 'box')).toBe(false);
    expect(keep(box(10, 10, 150, 10))).toBe(false);
    expect(keep(box(10, 10, 150, 10), 'box')).toBe(true);
    expect(keep(box(500, 10, 10, 10))).toBe(false);
  });
  it('keeps an item that starts above the bottom, and one that ends on it', () => {
    expect(keep(box(10, 99.9, 10, 0))).toBe(true);
    expect(keep(box(10, 90, 10, 10))).toBe(true);
    expect(keep(box(10, 90, 10, 10.1))).toBe(false);
    expect(keep(box(10, 90, 10, 50), 'box')).toBe(true);
    expect(keep(box(10, 100, 10, 0), 'box')).toBe(false);
    expect(keep(box(10, 100, 10, 0))).toBe(false);
  });
  it('draws a feature region only where the picture is, a third of it at least', () => {
    const f = (b: Box) => ({ name: 'f', box: b });
    const cut = (...fs: Box[]) =>
      cropScreen(
        { width: 400, height: 900, items: [], features: fs.map(f) },
        { x: 20, y: 100, w: 100, h: 100, sx: 4, sy: 1000 },
        874,
      ).features;
    // page position (20+4+x, 100+1000+y): a region at page (34,1130) is (10,30) in the picture
    expect(cut(box(34, 1130, 30, 20))).toEqual([f(box(10, 30, 30, 20))]);
    // runs past the right and bottom edges: cut to the picture
    expect(cut(box(34, 1130, 100, 100))?.[0].box).toEqual(box(10, 30, 90, 70));
    // starts left of and above the picture: cut at its corner
    expect(cut(box(4, 1100, 50, 50))?.[0].box).toEqual(box(0, 0, 30, 50));
    // 30 of 100 rows show: exactly the share that is kept, and a row less is not
    expect(cut(box(24, 1170, 100, 100))?.[0].box).toEqual(box(0, 70, 100, 30));
    expect(cut(box(24, 1171, 100, 100))).toEqual([]);
    // wholly outside on both axes: nothing, whatever its share
    expect(cut(box(-400, 500, 50, 50))).toEqual([]);
    expect(cut(box(24, 1000, 10, 10))).toEqual([]);
    // touching the picture's edge only
    expect(cut(box(124, 1100, 50, 50))).toEqual([]);
  });
  it('carries what the page marks, and measures the pointer against the page’s own width', () => {
    const marked = cropScreen({ width: 402, height: 900, items: [], marked: true, tops: 1, viewport: 800 }, C, 874);
    expect(marked).toMatchObject({ marked: true, tops: 1, viewport: 800 });
    const plain = cropScreen({ width: 402, height: 900, items: [] }, C, 874);
    expect(plain.viewport).toBe(402);
    expect('marked' in plain).toBe(false);
    expect('tops' in plain).toBe(false);
    expect('names' in plain).toBe(false);
    expect('features' in plain).toBe(false);
    expect(cropScreen({ width: 402, height: 900, items: [], marked: false }, C, 874)).not.toHaveProperty('marked');
  });
});

describe('withInk in detail', () => {
  const drawn = (b: Box, extra: Record<string, unknown> = {}) =>
    ({ id: 'i', label: 'i', kind: 'icon', box: b, drawsInk: true, ...extra }) as Item;
  const picture = (w: number, h: number, paint: [number, number, number, number, number][]) => {
    const W = w * SCALE;
    const data = new Uint8Array(W * h * SCALE * 4).fill(255);
    for (const [x, y, bw, bh, v] of paint)
      for (let r = y * SCALE; r < (y + bh) * SCALE; r++)
        for (let c = x * SCALE; c < (x + bw) * SCALE; c++) data.set([v, v, v, 255], (r * W + c) * 4);
    return quickPng({ width: W, height: h * SCALE, data });
  };
  it('reads ink that fills the whole box, with its background taken outside it', () => {
    const screen: Screen = { width: 60, height: 60, items: [drawn(box(10, 10, 20, 20))] };
    const out = withInk(screen, picture(60, 60, [[10, 10, 20, 20, 0]]));
    expect(out.items[0]).toEqual({
      id: 'i',
      label: 'i',
      kind: 'icon',
      box: box(10, 10, 20, 20),
      ink: box(10, 10, 20, 20),
    });
  });
  it('gives faint words their own box as ink, without reading the picture', () => {
    const faint = drawn(box(10, 10, 20, 20), { faint: true });
    const out = withInk({ width: 60, height: 60, items: [faint] }, picture(60, 60, []));
    expect(out.items[0]).toEqual({
      id: 'i',
      label: 'i',
      kind: 'icon',
      box: box(10, 10, 20, 20),
      ink: box(10, 10, 20, 20),
    });
  });
  it('keeps a control’s border out of its ink by the inset, in CSS pixels', () => {
    const btn = drawn(box(10, 10, 40, 40), { kind: 'control', inkInset: 3 });
    const border: [number, number, number, number, number][] = [
      [10, 10, 40, 2, 0],
      [10, 48, 40, 2, 0],
      [10, 10, 2, 40, 0],
      [48, 10, 2, 40, 0],
      [25, 25, 8, 6, 0],
    ];
    const out = withInk({ width: 60, height: 60, items: [btn] }, picture(60, 60, border));
    expect(out.items[0].ink).toEqual(box(25, 25, 8, 6));
    expect('inkInset' in out.items[0]).toBe(false);
    expect('drawsInk' in out.items[0]).toBe(false);
  });
});
