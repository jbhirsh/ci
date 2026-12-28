import { describe, expect, it } from 'vitest';
import { quickPng } from '../../lib/test-pixels.ts';
import { PIXELS } from '../../lib/pixels.ts';
import { lint } from './rules.ts';
import type { Item } from './types.ts';
import { fitPng, fitTo } from './state.ts';

describe('fitTo and fitPng', () => {
  it('cuts a screen and its items to the shared top-left area (good: inside stays, bad: outside goes)', () => {
    const it = (id: string, y: number) => ({
      id,
      label: id,
      kind: 'text' as const,
      box: { x: 0, y, w: 10, h: 10 },
    });
    const out = fitTo({ width: 100, height: 300, items: [it('a', 10), it('b', 250)] }, 90, 200);
    expect([out.width, out.height, out.items.map((i) => i.id)]).toEqual([90, 200, ['a']]);
  });
  it('keeps the phone view, so a build cut to its mock is still judged for gaps', () => {
    const view = { top: 0, height: 681, scrolls: false, popup: false, loading: false, content: [] };
    const screen = { width: 402, height: 300, items: [], view };
    expect(fitTo(screen, 402, 200).view).toMatchObject(view);
  });
  it('names a gap by the item under it, and honours its mark, when the cut drops that item', () => {
    const it = (id: string, y: number, reason?: string): Item => ({
      id,
      label: id,
      kind: 'text' as const,
      box: { x: 16, y, w: 100, h: 20 },
      ...(reason ? { ok: [{ rule: 'dead-band', reason }] } : {}),
    });
    const items = [it('top', 16), it('under', 116, 'approved')];
    const content = items.map((i) => i.box);
    const view = { top: 0, height: 681, scrolls: false, popup: false, loading: false, content };
    const cut = fitTo({ width: 402, height: 152, items, view }, 402, 100);
    const gaps = lint(cut).filter((f) => f.rule === 'dead-band');
    expect(gaps.map((f) => [f.item, f.severity])).toEqual([['under', 'deliberate']]);
  });
  it('cuts a picture to the same area', () => {
    const W = 25 * 4;
    const png = quickPng({
      width: W,
      height: 60 * 4,
      data: new Uint8Array(W * 60 * 4 * 4).fill(255),
    });
    const img = PIXELS.read(fitPng(png, 20, 40));
    expect([img.width, img.height]).toEqual([80, 160]);
  });
});
