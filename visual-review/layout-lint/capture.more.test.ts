import { describe, expect, it, vi } from 'vitest';
import { quickPng } from '../../lib/test-pixels.ts';
import { PIXELS } from '../../lib/pixels.ts';
import { capture, cropScreen, SCALE } from './capture.ts';
import type { Browser, Page } from './capture.ts';
import type { Box, Item, Screen } from './types.ts';

// Only the page runs axe-core, and these tests' page is a stand-in: its text stands in too.
vi.mock('../../lib/app.ts', () => ({ importFromApp: () => Promise.resolve({ default: { source: '/* axe */' } }) }));
// No test waits for a real thread to start.
vi.mock('node:worker_threads', async () => ({ Worker: (await import('./test-ink-thread.ts')).InkThread }));

const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });

/** a page that answers each evaluate by name, and takes pictures from `shot` */
function pageOf(
  screen: Screen,
  shot: (clip: { x: number; y: number; width: number; height: number }) => Buffer,
  seen: string[] = [],
) {
  const page = {
    goto: () => Promise.resolve(undefined),
    addStyleTag: () => Promise.resolve(undefined),
    mouse: { move: () => Promise.resolve(undefined) },
    evaluate: (f: string) => {
      seen.push(f);
      if (f.includes('lint-axe')) return Promise.resolve([]);
      return Promise.resolve(f === 'document.documentElement.scrollHeight' ? 900 : f === 'window.scrollY' ? 0 : screen);
    },
    screenshot: (o: { clip: { x: number; y: number; width: number; height: number } }) => Promise.resolve(shot(o.clip)),
  } as unknown as Page;
  return () =>
    Promise.resolve({
      newPage: () => Promise.resolve(page),
      close: () => Promise.resolve(undefined),
    } as unknown as Browser);
}
const white = (w: number, h: number) => quickPng({ width: w, height: h, data: new Uint8Array(w * h * 4).fill(255) });

describe('capture: the feature selectors it hands the page', () => {
  it('says none as an empty list, and a list as it is', async () => {
    const screen: Screen = { width: 40, height: 40, items: [] };
    const run = async (feature?: string[]) => {
      const seen: string[] = [];
      await capture(
        'u',
        [],
        {
          width: 40,
          height: 874,
          open: pageOf(screen, (c) => white(c.width * SCALE, c.height * SCALE), seen),
          band: false,
          feature,
          keep: false,
          scheme: 'dark',
          axe: false,
          picture: false,
        }, // no picture, as only the scripts are read
      );
      return seen.find((f) => f.includes('__lintFeature')) ?? '';
    };
    expect(await run()).toContain('window.__lintFeature = [],');
    expect(await run(['.menu', '#a'])).toContain('window.__lintFeature = [".menu","#a"],');
  });
});

describe('capture: how far a picture may be from its screen', () => {
  const screen: Screen = { width: 40, height: 40, items: [] };
  const run = (devicePixelsShort: number) =>
    capture('u', [], {
      width: 874,
      height: 874,
      open: pageOf(screen, (c) => white(c.width * SCALE, c.height * SCALE - devicePixelsShort)),
    });
  it.each([0, 1])('takes a picture %i device pixels short', async (short) => {
    await expect(run(short)).resolves.toBeDefined();
  });
  it('refuses a picture two device pixels short', async () => {
    await expect(run(2)).rejects.toThrow('shorter than the screen');
  });
});

describe('capture: a picture the ink cannot be read from', () => {
  it('fails, rather than waiting for the reader that died', async () => {
    const screen: Screen = {
      width: 40,
      height: 40,
      items: [{ id: 'a', label: 'a', kind: 'icon', box: box(4, 4, 10, 10), drawsInk: true } as Item],
    };
    // a real header (so its height reads) and no pixels behind it
    const head = white(40 * SCALE, 40 * SCALE).subarray(0, 40);
    await expect(capture('u', [], { width: 40, height: 874, open: pageOf(screen, () => head) })).rejects.toThrow();
  });
});

describe('capture: ink read from a band away from the left edge', () => {
  it('finds the same ink as the whole picture, however far in the band starts', async () => {
    const W = 80;
    const H = 60;
    const whole = (() => {
      const data = new Uint8Array(W * SCALE * H * SCALE * 4).fill(255);
      for (let y = 22; y < 26; y++)
        for (let x = 41; x < 45; x++)
          for (let r = y * SCALE; r < (y + 1) * SCALE; r++)
            for (let c = x * SCALE; c < (x + 1) * SCALE; c++) data.set([0, 0, 0, 255], (r * W * SCALE + c) * 4);
      return PIXELS.read(quickPng({ width: W * SCALE, height: H * SCALE, data }));
    })();
    const screen: Screen = {
      width: W,
      height: H,
      items: [{ id: 'a', label: 'a', kind: 'icon', box: box(40, 20, 6, 6), drawsInk: true } as Item],
    };
    const shot = (c: { x: number; y: number; width: number; height: number }) => {
      const w = c.width * SCALE;
      const rows = new Uint8Array(w * c.height * SCALE * 4);
      for (let r = 0; r < c.height * SCALE; r++)
        rows.set(
          whole.data.subarray(
            ((c.y * SCALE + r) * W * SCALE + c.x * SCALE) * 4,
            ((c.y * SCALE + r) * W * SCALE + (c.x + c.width) * SCALE) * 4,
          ),
          r * w * 4,
        );
      return quickPng({ width: w, height: c.height * SCALE, data: rows });
    };
    const full = await capture('u', [], { width: W, height: H, open: pageOf(screen, shot) });
    const band = await capture('u', [], { width: W, height: H, open: pageOf(screen, shot), band: true });
    expect(full.screen.items[0].ink).toEqual({ x: 41, y: 22, w: 4, h: 4 });
    expect(band.screen.items[0].ink).toEqual(full.screen.items[0].ink);
  });
});

describe('cropScreen: a region that is mostly outside the picture', () => {
  const crop = { x: 0, y: 0, w: 400, h: 400, sx: 0, sy: 0 };
  const items: Item[] = [];
  const featuresOf = (region: Box) =>
    cropScreen({ width: 400, height: 400, items, features: [{ name: 'f', box: region }] }, crop, 400).features;

  it('keeps it from a third of it, and drops it under a third', () => {
    // 100 of 500 rows are inside: a fifth
    expect(featuresOf(box(100, 300, 200, 500))).toEqual([]);
    // 150 of 500 rows: three tenths exactly
    expect(featuresOf(box(100, 250, 200, 500))).toEqual([{ name: 'f', box: box(100, 250, 200, 150) }]);
  });

  it('drops one that is beside or below the picture, though it shares its other side', () => {
    expect(featuresOf(box(100, 500, 200, 100))).toEqual([]);
    expect(featuresOf(box(500, 100, 100, 100))).toEqual([]);
    expect(featuresOf(box(-300, 100, 100, 100))).toEqual([]);
    expect(featuresOf(box(100, -300, 100, 100))).toEqual([]);
    expect(featuresOf(box(500, 500, 100, 100))).toEqual([]);
  });
});
