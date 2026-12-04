import { describe, expect, it } from 'vitest';
import {
  aligned,
  checkCount,
  findingsOf,
  centred,
  lint,
  matchesMock,
  onScreen,
  ratio,
  sameEdges,
  sameSize,
  tapArea,
  textSizes,
} from './rules.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'box',
  box: { x: 0, y: 0, w: 100, h: 40 },
  ...over,
});
const screen = (items: Item[], width = 402): Screen => ({ width, height: 800, items });

describe('centred', () => {
  const row = item('row', { box: { x: 0, y: 0, w: 300, h: 80 } });
  const icon = (dy: number, over: Partial<Item> = {}) =>
    item('icon', {
      kind: 'icon',
      container: 'row',
      centres: { x: false, y: true },
      box: { x: 10, y: 30, w: 20, h: 20 },
      ink: { x: 12, y: 30 + dy, w: 16, h: 20 },
      ...over,
    });

  it("takes the mark on the box an icon is centred in as the icon's", () => {
    const marked = { ...row, ok: [{ rule: 'centred' as const, reason: 'optical' }] };
    const [f] = centred(screen([marked, icon(6)]));
    expect(f.severity).toBe('deliberate');
    expect(f.reason).toBe('optical');
    expect(f.item).toBe('icon');
  });

  it('passes ink within half a pixel of the middle of the whole row', () => {
    expect(centred(screen([row, icon(0.5)]))).toEqual([]);
  });

  it('fails past half a pixel, saying how far in words', () => {
    const [f] = centred(screen([row, icon(-1)]));
    expect(f.title).toBe('icon sits a little too high in row');
    expect(f.severity).toBe('fix');
    expect(f.measured).toContain('-1px down');
  });

  it('judges the whole row, not a sibling line: a tall row centres on all of it', () => {
    const tall = item('row', { box: { x: 0, y: 0, w: 300, h: 160 } });
    expect(centred(screen([tall, icon(0)]))).toHaveLength(1);
    expect(centred(screen([tall, icon(40)]))).toEqual([]);
  });

  it("skips an axis the page doesn't centre", () => {
    const off = icon(0, { centres: { x: false, y: false }, ink: { x: 200, y: 90, w: 16, h: 20 } });
    expect(centred(screen([row, off]))).toEqual([]);
  });

  it('turns a marked exception into a deliberate finding with its reason', () => {
    const [f] = centred(screen([row, icon(3, { ok: [{ rule: 'centred', reason: 'optical' }] })]));
    expect(f).toMatchObject({ severity: 'deliberate', reason: 'optical' });
  });
});

describe('aligned', () => {
  it('flags the one item whose ink sits off the row', () => {
    const mk = (id: string, y: number) =>
      item(id, {
        container: 'row',
        centres: { x: false, y: true },
        ink: { x: 0, y, w: 10, h: 10 },
      });
    const f = aligned(screen([mk('a', 20), mk('b', 20), mk('c', 22)]));
    expect(f.map((x) => x.item)).toEqual(['c']);
  });
});

describe('sameSize', () => {
  const chip = (id: string, w: number) =>
    item(id, { kind: 'control', group: 'g', box: { x: 0, y: 0, w, h: 30 } });
  it('passes widths within a pixel', () => {
    expect(sameSize(screen([chip('a', 80), chip('b', 80.5), chip('c', 79.6)]))).toEqual([]);
  });
  it('names the odd one in ratios, not pixels', () => {
    const [f] = sameSize(screen([chip('a', 80), chip('b', 80), chip('c', 40)]));
    expect(f.title).toBe('c is about 2 times narrower than the others like it');
    expect(f.measured).toContain('40px');
  });
  it('says how a pair differs when there are only two, as no one is the odd one', () => {
    const [f] = sameSize(screen([chip('a', 80), chip('b', 40)]));
    expect(f.title).toBe('b is about 2 times narrower than a beside it');
    expect(sameSize(screen([chip('a', 80), chip('b', 80)]))).toEqual([]);
  });
});

describe('sameSize of words that wrap', () => {
  const chip = (id: string, h: number, lines?: number) =>
    item(id, { kind: 'control', group: 'g', box: { x: 0, y: 0, w: 80, h }, lines });
  it('holds controls with as many lines as each other to one height, and lets a wrapped one be taller', () => {
    expect(sameSize(screen([chip('a', 36), chip('b', 36), chip('c', 41.45, 2)]))).toEqual([]);
    expect(
      sameSize(screen([chip('a', 36), chip('b', 36), chip('c', 41.45, 2), chip('d', 41.45, 2)])),
    ).toEqual([]);
  });
  it('still names a control that is taller than the others with its own number of lines', () => {
    const found = sameSize(screen([chip('a', 36), chip('b', 36), chip('c', 48)]));
    expect(found.map((f) => f.title)).toEqual(['c is a quarter taller than the others like it']);
    const two = sameSize(screen([chip('a', 41.45, 2), chip('b', 41.45, 2), chip('c', 52, 2)]));
    expect(two.map((f) => f.item)).toEqual(['c']);
  });
});

describe('sameEdges and gaps', () => {
  const stack = (xs: number[], gaps: number[]) => {
    let y = 0;
    return xs.map((x, i) => {
      const it = item(`s${i}`, { kind: 'control', stack: 'st', box: { x, y, w: 100, h: 20 } });
      y += 20 + (gaps[i] ?? 8);
      return it;
    });
  };
  it('passes aligned edges and even gaps', () => {
    expect(sameEdges(screen(stack([10, 10, 10], [8, 8])))).toEqual([]);
  });
  it('flags a left edge and a gap that differ', () => {
    const f = sameEdges(screen(stack([10, 10, 14], [8, 20])));
    expect(f.map((x) => x.rule).sort()).toEqual(['same-edges', 'same-gaps']);
  });
  it('ignores items side by side', () => {
    const row = [0, 120, 250].map((x, i) =>
      item(`r${i}`, { kind: 'control', stack: 'st', box: { x, y: 0, w: 100, h: 20 } }),
    );
    expect(sameEdges(screen(row))).toEqual([]);
  });
});

describe('textSizes', () => {
  const text = (id: string, size: number) =>
    item(id, { kind: 'text', font: { size, weight: 400, family: 'x' } });
  it('allows five sizes and fails six', () => {
    const five = [28, 20, 16, 14, 12].map((s) => text(`t${s}`, s));
    // exactly five is a warning only: it never fails
    expect(textSizes(screen(five)).map((f) => f.severity)).toEqual(['warning']);
    expect(textSizes(screen(five))[0].measured).toContain('4 reads more cleanly');
    expect(textSizes(screen([...five, text('odd', 13)]))[0].severity).toBe('fix');
    expect(textSizes(screen([...five, text('odd', 13)]))[0].title).toContain('6 text sizes');
  });
  it("fails a size the scale doesn't have", () => {
    const f = textSizes(screen([text('a', 13)]), [12, 14]);
    expect(f[0].title).toContain("doesn't have");
  });
});

describe('tapArea and onScreen', () => {
  it('uses the tap area, not the visible box', () => {
    const small = item('btn', { kind: 'control', box: { x: 0, y: 0, w: 28, h: 28 } });
    expect(tapArea(screen([small]))).toHaveLength(1);
    const padded = { ...small, tap: { x: -8, y: -8, w: 44, h: 44 } };
    expect(tapArea(screen([padded]))).toEqual([]);
  });
  it('leaves the thumb limit to the phone: a desktop screen is used with a pointer', () => {
    const small = item('btn', { kind: 'control', box: { x: 0, y: 0, w: 28, h: 28 } });
    expect(tapArea(screen([small], 1470))).toEqual([]);
    expect(tapArea(screen([small], 520))).toHaveLength(1);
    expect(tapArea(screen([small], 521))).toEqual([]);
  });
  it('fails an item past the screen edge', () => {
    const wide = item('big', { box: { x: 350, y: 0, w: 100, h: 20 } });
    expect(onScreen(screen([wide]))[0].measured).toBe('48px past the 402px screen');
  });
});

describe('matchesMock: what moved because of what', () => {
  const at = (key: string, x: number, y: number, w: number, h: number): Item =>
    item(key, { key, label: key, box: { x, y, w, h } });
  const mock = screen([at('a', 0, 0, 80, 30), at('b', 90, 0, 80, 30), at('c', 0, 40, 100, 30)]);

  it('blames the item that grew, not its neighbour in the row, and not what moved below it', () => {
    const build = screen([at('a', 0, 0, 80, 38), at('b', 90, 0, 80, 30), at('c', 0, 48, 100, 30)]);
    expect(matchesMock(mock, build).map((f) => f.item)).toEqual(['a']);
  });

  it('blames an item whose own gap to the one above changed', () => {
    const build = screen([at('a', 0, 0, 80, 30), at('b', 90, 0, 80, 30), at('c', 0, 52, 100, 30)]);
    const [f] = matchesMock(mock, build);
    expect(f).toMatchObject({ item: 'c', rule: 'matches-mock' });
    expect(f.measured).toContain('12px');
  });

  it('judges the first item by its own place', () => {
    const build = screen([at('a', 0, 5, 80, 30), at('b', 90, 5, 80, 30), at('c', 0, 45, 100, 30)]);
    expect(matchesMock(mock, build).map((f) => f.item)).toEqual(['a', 'b']);
  });
});

describe('matchesMock', () => {
  const at = (key: string, y: number, over: Partial<Item> = {}) =>
    item(key, { key, label: key, box: { x: 10, y, w: 100, h: 30 }, ...over });
  it('passes when everything is where the mock has it', () => {
    expect(
      matchesMock(screen([at('a', 0), at('b', 50)]), screen([at('a', 0), at('b', 50)])),
    ).toEqual([]);
  });
  it('blames only the first thing that moved, not everything below it', () => {
    const mock = screen([at('a', 0), at('b', 50), at('c', 100)]);
    const build = screen([at('a', 0), at('b', 60), at('c', 110)]);
    expect(matchesMock(mock, build).map((f) => f.item)).toEqual(['b']);
  });
  it('flags a different size and text size in ratios', () => {
    const mock = screen([at('a', 0, { font: { size: 16, weight: 400, family: 'x' } })]);
    const build = screen([
      at('a', 0, {
        box: { x: 10, y: 0, w: 200, h: 30 },
        font: { size: 12, weight: 400, family: 'x' },
      }),
    ]);
    const titles = matchesMock(mock, build).map((f) => f.title);
    expect(titles).toEqual([
      'a differs from the mock: is about 2 times wider, its text is a quarter smaller',
    ]);
  });
});

describe('ratio and lint', () => {
  it('has no number for a zero or tiny measure', () => {
    expect(ratio(0, 8, 'bigger', 'smaller')).toBe('far smaller');
    expect(ratio(8, 0, 'bigger', 'smaller')).toBe('far bigger');
  });
  it('separates a bit from a quarter', () => {
    expect(ratio(115, 100, 'taller', 'shorter')).toBe('a bit taller');
  });
  it('says slightly, a quarter, or about N times', () => {
    expect(ratio(105, 100, 'taller', 'shorter')).toBe('slightly taller');
    expect(ratio(125, 100, 'taller', 'shorter')).toBe('a quarter taller');
    expect(ratio(30, 100, 'taller', 'shorter')).toBe('about 3.3 times shorter');
  });
  it('derives every finding from the screens, so a mark in the code is the only exception', () => {
    const row = item('row', { box: { x: 0, y: 0, w: 100, h: 80 } });
    const off = item('icon', {
      kind: 'icon',
      container: 'row',
      centres: { x: false, y: true },
      ink: { x: 0, y: 10, w: 10, h: 10 },
    });
    expect(findingsOf(screen([row, off]))[0].severity).toBe('fix');
    const marked = { ...off, ok: [{ rule: 'centred' as const, reason: 'optical' }] };
    expect(findingsOf(screen([row, marked]))[0].severity).toBe('deliberate');
    expect(findingsOf(screen([row]), screen([row])).length).toBe(0);
  });

  it('runs every build rule', () => {
    expect(lint(screen([]))).toEqual([]);
  });
  it("runs the same rules on a mock and says the finding is the mock's", () => {
    const wide = item('big', { box: { x: 350, y: 0, w: 100, h: 20 } });
    expect(lint(screen([wide]))[0].side).toBeUndefined();
    expect(lint(screen([wide]), undefined, 'mock')[0]).toMatchObject({
      rule: 'on-screen',
      side: 'mock',
    });
  });
});

describe('checkCount', () => {
  it('counts each item once for the screen edge, and the rest by rule', () => {
    expect(checkCount(screen([]))).toBe(0);
    const btn = item('b', { kind: 'control', font: { size: 14, weight: 400, family: 'x' } });
    expect(checkCount(screen([btn]))).toBe(3);
  });
});
