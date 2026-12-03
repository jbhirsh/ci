import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PIXELS } from '../../lib/pixels.ts';
import { capture, SCALE, stepsOf, withInk } from './capture.ts';
import type { Browser, Page } from './capture.ts';
import type { Item, Screen } from './types.ts';

/** A white PNG with one black block, the size a 4x capture of `w` by `h` CSS pixels would be. */
function png(w: number, h: number, block: [number, number, number, number]): Buffer {
  const W = w * SCALE;
  const H = h * SCALE;
  const data = new Uint8Array(W * H * 4).fill(255);
  const [bx, by, bw, bh] = block.map((n) => n * SCALE);
  for (let y = by; y < by + bh; y++)
    for (let x = bx; x < bx + bw; x++) data.set([0, 0, 0, 255], (y * W + x) * 4);
  return PIXELS.write({ width: W, height: H, data });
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
  const fake = (screen: Screen): (() => Promise<Browser>) => {
    const page: Page = {
      goto: async (u) => void calls.push(`goto ${u}`),
      click: async (s) => void calls.push(`click ${s}`),
      fill: async (s, v) => void calls.push(`fill ${s} ${v}`),
      keyboard: { press: async (k) => void calls.push(`press ${k}`) },
      locator: (s) => ({ waitFor: async () => void calls.push(`wait ${s}`) }),
      addStyleTag: async () => void calls.push('calm'),
      mouse: { move: async () => void calls.push('park') },
      evaluate: async <T>(f: unknown) => {
        measured.push(String(f));
        return screen as T;
      },
      screenshot: async (o) => {
        calls.push(`shot ${o.clip.width}x${o.clip.height}`);
        return png(40, 40, [5, 6, 8, 4]);
      },
    };
    return async () => ({ newPage: async () => page, close: async () => void calls.push('close') });
  };

  it('measures only the dialog it is scoped to, or the whole page', async () => {
    measured.length = 0;
    const screen: Screen = { width: 40, height: 40, items: [icon()] };
    await capture('http://x/', [], 40, 874, fake(screen), '[role=dialog]');
    await capture('http://x/', [], 40, 874, fake(screen));
    expect(measured[0]).toMatch(/^\(window\.__lintScope = "\[role=dialog\]", /);
    expect(measured[1]).toMatch(/^\(window\.__lintScope = "", /);
  });

  it('opens the page, runs the steps, calms it, measures and clips to one screen', async () => {
    calls.length = 0;
    const screen: Screen = { width: 40, height: 40, items: [icon()] };
    const out = await capture(
      'http://x/',
      [
        { click: '#a' },
        { fill: ['#b', 'v'] },
        { press: 'Enter' },
        { wait: '#c' },
        { goto: 'http://y/' },
      ],
      40,
      874,
      fake(screen),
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

  it('closes the browser even when a step fails', async () => {
    calls.length = 0;
    const open = fake({ width: 1, height: 1, items: [] });
    const browser = await open();
    const failing = async () => ({
      ...browser,
      newPage: async () => ({
        ...(await browser.newPage({
          viewport: { width: 1, height: 1 },
          deviceScaleFactor: 1,
          colorScheme: 'dark',
        })),
        click: async () => {
          throw new Error('no such button');
        },
      }),
    });
    await expect(capture('u', [{ click: '#nope' }], 40, 40, failing)).rejects.toThrow(
      'no such button',
    );
    expect(calls).toContain('close');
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
