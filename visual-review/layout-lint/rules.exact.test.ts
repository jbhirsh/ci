// The rules' exact words and edges: every title and measure as the owner reads it, and each limit
// on both sides (mutation testing, ci#250). The broader cases are in rules.test.ts.

import { describe, expect, it } from 'vitest';
import {
  aligned,
  centred,
  checkCount,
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
const titles = (fs: { title: string }[]) => fs.map((f) => f.title);

describe('ratio', () => {
  it('names each band at its edge', () => {
    expect(ratio(5, 5, 'more', 'less')).toBe('slightly less');
    expect(ratio(10.9, 10, 'more', 'less')).toBe('slightly more');
    expect(ratio(11, 10, 'more', 'less')).toBe('a bit more');
    expect(ratio(12, 10, 'more', 'less')).toBe('a quarter more');
    expect(ratio(14, 10, 'more', 'less')).toBe('about 1.4 times more');
    expect(ratio(10, 25, 'more', 'less')).toBe('about 2.5 times less');
  });

  it('says far when there is nothing to divide by', () => {
    expect(ratio(0.5, 2, 'more', 'less')).toBe('far less');
    expect(ratio(2, 0, 'more', 'less')).toBe('far more');
    expect(ratio(0.6, 1.2, 'more', 'less')).toBe('about 2 times less');
  });
});

describe('centred, exactly', () => {
  const row = item('row', { box: { x: 100, y: 50, w: 200, h: 100 } });
  const mark = (ink: { x: number; y: number; w: number; h: number }, over: Partial<Item> = {}) =>
    item('icon', {
      kind: 'icon',
      container: 'row',
      centres: { x: true, y: true },
      box: ink,
      ink,
      ...over,
    });

  it('words both axes and measures from the container middle', () => {
    const [f] = centred(screen([row, mark({ x: 194, y: 100, w: 10, h: 4 })]));
    expect(f.title).toBe('icon sits some way too low and a little too far left in row');
    expect(f.measured).toBe(
      'ink centre is -1px across and 2px down from the middle of row (limit 0.5px)',
    );
  });

  it('words one axis alone, with the right direction and distance', () => {
    expect(titles(centred(screen([row, mark({ x: 195.5, y: 98, w: 10, h: 4 })])))).toEqual([]);
    expect(titles(centred(screen([row, mark({ x: 194, y: 98, w: 10, h: 4 })])))).toEqual([
      'icon sits a little too far left in row',
    ]);
    expect(titles(centred(screen([row, mark({ x: 199, y: 94, w: 10, h: 4 })])))).toEqual([
      'icon sits some way too high and some way too far right in row',
    ]);
    expect(titles(centred(screen([row, mark({ x: 196.5, y: 90, w: 10, h: 4 })])))).toEqual([
      'icon sits far too high and a little too far right in row',
    ]);
  });

  it('holds an item that is its own container to its own box', () => {
    const solo = item('pill', {
      container: 'pill',
      centres: { x: true, y: true },
      box: { x: 0, y: 0, w: 100, h: 40 },
      ink: { x: 10, y: 10, w: 50, h: 20 },
    });
    expect(titles(centred(screen([solo])))).toEqual(['pill sits far too far left in its box']);
  });

  it('stops at half a pixel on each axis, and skips what it cannot place', () => {
    expect(centred(screen([row, mark({ x: 195.5, y: 97.5, w: 10, h: 4 })]))).toEqual([]);
    expect(centred(screen([row, mark({ x: 195.5, y: 97, w: 10, h: 4 })]))).toHaveLength(1);
    const noInk = item('icon', { container: 'row', centres: { x: true, y: true } });
    const noContainer = mark({ x: 0, y: 0, w: 10, h: 4 }, { container: undefined });
    const lost = mark({ x: 0, y: 0, w: 10, h: 4 }, { container: 'gone' });
    const noCentres = mark({ x: 0, y: 0, w: 10, h: 4 }, { centres: undefined });
    expect(centred(screen([row, noInk, noContainer, lost, noCentres]))).toEqual([]);
  });
});

describe('aligned, exactly', () => {
  const at = (id: string, cy: number, over: Partial<Item> = {}) =>
    item(id, {
      container: 'row',
      centres: { x: false, y: true },
      ink: { x: 0, y: cy - 10, w: 20, h: 20 },
      ...over,
    });

  it('judges two items against the later of them, and words the distance', () => {
    const fs = aligned(screen([at('a', 20), at('b', 22)]));
    expect(titles(fs)).toEqual(['a is some way higher than the others beside it']);
    expect(fs[0].measured).toBe("ink centre is -2px from the row's middle line (limit 0.5px)");
  });

  it('takes the middle one of an unsorted row as the line', () => {
    const fs = aligned(screen([at('a', 30), at('b', 10), at('c', 20)]));
    expect(fs.map((f) => f.item).sort()).toEqual(['a', 'b']);
    expect(titles(fs).sort()).toEqual([
      'a is far lower than the others beside it',
      'b is far higher than the others beside it',
    ]);
  });

  it('leaves an item out when the page does not centre it, or it lacks ink or a container', () => {
    const other = at('x', 500, { centres: { x: false, y: false } });
    const noCentres = at('y', 500, { centres: undefined });
    expect(aligned(screen([at('a', 20), at('b', 20), other, noCentres]))).toEqual([]);
  });

  it('judges each line of one container on its own, and does not hold a lone line to the others', () => {
    // a and b are a row 2px apart; c is another line, alone: it has no row to be held to
    expect(aligned(screen([at('a', 20), at('b', 22), at('c', 200)])).map((f) => f.item)).toEqual([
      'a',
    ]);
    expect(
      aligned(screen([at('a', 20), at('b', 20), at('c', 200), at('d', 203)])).map((f) => f.item),
    ).toEqual(['c']);
  });

  it('does not hold a full stop or a dash to the middle of the words it sits among', () => {
    const word = at('w', 20);
    const dot = at('dot', 28, { ink: { x: 0, y: 26, w: 2, h: 2 } });
    expect(aligned(screen([word, at('v', 20), dot]))).toEqual([]);
  });

  it('keeps an item half the height of the tallest in its row', () => {
    const half = at('half', 25, { ink: { x: 0, y: 20, w: 10, h: 10 } });
    expect(aligned(screen([at('a', 20), at('b', 20), half])).map((f) => f.item)).toEqual(['half']);
  });
});

describe('same-size, exactly', () => {
  const sized = (id: string, w: number, h: number) =>
    item(id, { group: 'btn', box: { x: 0, y: 0, w, h } });

  it('names a pair by the dimension that differs', () => {
    const [h] = sameSize(screen([sized('a', 100, 40), sized('b', 100, 80)]));
    expect(h.title).toBe('b is about 2 times taller than a beside it');
    expect(h.measured).toBe('height 80px against 40px (limit 1px)');
    const [w] = sameSize(screen([sized('a', 100, 40), sized('b', 60, 40)]));
    expect(w.title).toBe('b is about 1.7 times narrower than a beside it');
    expect(w.measured).toBe('width 60px against 100px (limit 1px)');
  });

  it('allows exactly one pixel, in a pair and in a larger group', () => {
    expect(sameSize(screen([sized('a', 100, 40), sized('b', 101, 41)]))).toEqual([]);
    const three = [sized('a', 100, 40), sized('b', 100, 40), sized('c', 101, 41)];
    expect(sameSize(screen(three))).toEqual([]);
  });

  it('names the odd one out of three by the usual size', () => {
    const fs = sameSize(
      screen([sized('a', 100, 40), sized('b', 150, 40), sized('c', 100, 80), sized('d', 100, 40)]),
    );
    expect(titles(fs)).toEqual([
      'b is about 1.5 times wider than the others like it',
      'c is about 2 times taller than the others like it',
    ]);
    expect(fs[0].measured).toBe('width 150px, the rest 100px (limit 1px)');
    expect(fs[1].measured).toBe('height 80px, the rest 40px (limit 1px)');
  });
});

describe('same-size, for items as wide as their words', () => {
  const pill = (id: string, w: number, h: number, hugs: boolean) =>
    item(id, { group: 'pill', hugs, box: { x: 0, y: 0, w, h } });

  it('leaves their widths alone and still holds their heights', () => {
    expect(sameSize(screen([pill('a', 60, 24, true), pill('b', 80, 24, true)]))).toEqual([]);
    expect(
      sameSize(screen([pill('a', 60, 24, true), pill('b', 80, 24, true), pill('c', 40, 24, true)])),
    ).toEqual([]);
    const fs = sameSize(screen([pill('a', 60, 24, true), pill('b', 80, 40, true)]));
    expect(titles(fs)).toEqual(['b is about 1.7 times taller than a beside it']);
  });

  it('still compares a hugging item with a filled one by nothing, and two filled ones by width', () => {
    expect(sameSize(screen([pill('a', 60, 24, true), pill('b', 80, 24, false)]))).toEqual([]);
    expect(
      titles(sameSize(screen([pill('a', 60, 24, false), pill('b', 80, 24, false)]))),
    ).toHaveLength(1);
  });
});

describe('same-edges and same-gaps, exactly', () => {
  const stacked = (id: string, x: number, y: number) =>
    item(id, { stack: 's', box: { x, y, w: 100, h: 40 } });

  it('takes the commonest edge, the first of a tie, and counts a pixel as the same', () => {
    const fs = sameEdges(
      screen([stacked('a', 20, 0), stacked('b', 10, 50), stacked('c', 11, 100)]),
    );
    expect(titles(fs)).toEqual(['a starts far further right than the others in its stack']);
    expect(fs[0].measured).toBe('left edge 20px, the rest 10px (limit 1px)');
    const left = sameEdges(
      screen([
        stacked('a', 10, 0),
        stacked('b', 50, 50),
        stacked('c', 50.5, 100),
        stacked('d', 90, 150),
      ]),
    );
    expect(left.map((f) => f.measured)).toEqual([
      'left edge 10px, the rest 50px (limit 1px)',
      'left edge 90px, the rest 50px (limit 1px)',
    ]);
  });

  it('needs three in a stack', () => {
    expect(sameEdges(screen([stacked('a', 0, 0), stacked('b', 50, 50)]))).toEqual([]);
  });

  it('sorts by position before it asks whether they are side by side', () => {
    const fs = sameEdges(
      screen([stacked('c', 10, 100), stacked('b', 10, 50), stacked('a', 40, 0)]),
    );
    expect(titles(fs)).toEqual(['a starts far further right than the others in its stack']);
  });

  it('skips a row of side-by-side items, and not ones that touch or overlap by a pixel', () => {
    const row = [stacked('a', 0, 0), stacked('b', 60, 0), stacked('c', 130, 0)];
    expect(sameEdges(screen(row))).toEqual([]);
    const touching = [stacked('a', 40, 0), stacked('b', 10, 40), stacked('c', 10, 80)];
    expect(titles(sameEdges(screen(touching)))).toHaveLength(1);
    const overlap = [stacked('a', 40, 0), stacked('b', 10, 39), stacked('c', 10, 78)];
    expect(titles(sameEdges(screen(overlap)))).toHaveLength(1);
  });

  it('words the odd gap and allows a pixel', () => {
    const fs = sameEdges(
      screen([stacked('a', 0, 0), stacked('b', 0, 50), stacked('c', 0, 100), stacked('d', 0, 210)]),
    );
    expect(titles(fs)).toEqual([
      'The space above d is about 7 times bigger than between the others',
    ]);
    expect(fs[0].measured).toBe('gap 70px, the rest 10px (limit 1px)');
    const close = sameEdges(
      screen([stacked('a', 0, 0), stacked('b', 0, 50), stacked('c', 0, 100), stacked('d', 0, 151)]),
    );
    expect(close).toEqual([]);
  });
});

describe('text-sizes, exactly', () => {
  const text = (id: string, size: number) => item(id, { font: { size } as Item['font'] });

  it('lists the sizes largest first and names the rarest as the odd one', () => {
    const items = [
      ...[24, 20, 16, 14, 13].flatMap((s) => [text(`t${s}a`, s), text(`t${s}b`, s)]),
      text('rare', 10),
    ];
    const [f] = textSizes(screen(items));
    expect(f.title).toBe('The screen uses 6 text sizes, and rare is the odd one out');
    expect(f.measured).toBe('sizes 24, 20, 16, 14, 13, 10px (at most 5)');
  });

  it('allows five sizes, and judges each text against a given scale', () => {
    const five = [24, 20, 16, 14, 13].map((s) => text(`t${s}`, s));
    expect(textSizes(screen(five)).every((f) => f.severity === 'warning')).toBe(true);
    const fs = textSizes(screen([text('a', 12), text('b', 13)]), [10, 13]);
    expect(titles(fs)).toEqual(["a is in a text size the scale doesn't have"]);
    expect(fs[0].measured).toBe('12px, the scale is 10, 13px');
    expect(textSizes(screen([text('c', 13.3333)]), [13.33])).toEqual([]);
  });
});

describe('tap-area, exactly', () => {
  const control = (w: number, h: number, tap?: boolean) =>
    item('btn', {
      kind: 'control',
      box: { x: 0, y: 0, w, h },
      ...(tap ? { tap: { x: 0, y: 0, w, h } } : {}),
    });

  it('wants both sides near 44, a half pixel short allowed', () => {
    expect(tapArea(screen([control(43.5, 44)]))).toEqual([]);
    expect(tapArea(screen([control(44, 43.5)]))).toEqual([]);
    expect(tapArea(screen([control(43.4, 44)]))).toHaveLength(1);
    expect(tapArea(screen([control(44, 43.4)]))).toHaveLength(1);
    const [f] = tapArea(screen([control(44, 20)]));
    expect(f.title).toBe('btn is too small to tap easily');
    expect(f.measured).toBe('tap area 44 by 20px (at least 44)');
  });

  it('uses the probed tap area over the box, and skips what is not a control', () => {
    const wide = item('btn', {
      kind: 'control',
      box: { x: 0, y: 0, w: 20, h: 20 },
      tap: { x: 0, y: 0, w: 50, h: 50 },
    });
    expect(tapArea(screen([wide]))).toEqual([]);
    expect(tapArea(screen([item('x', { box: { x: 0, y: 0, w: 5, h: 5 } })]))).toEqual([]);
  });
});

describe('on-screen, exactly', () => {
  const at = (x: number, w: number, over: Partial<Item> = {}) =>
    item('a', { box: { x, y: 0, w, h: 10 }, ...over });

  it('allows half a pixel and words what is past on either side', () => {
    expect(onScreen(screen([at(0, 402.5)]))).toEqual([]);
    expect(onScreen(screen([at(-0.5, 100)]))).toEqual([]);
    const [r] = onScreen(screen([at(0, 402.6)]));
    expect(r.title).toBe('a runs off the edge of the screen');
    expect(r.measured).toBe('0.6px past the 402px screen');
    expect(onScreen(screen([at(-5, 100)]))[0].measured).toBe('5px past the 402px screen');
  });

  it('skips what sits in a sideways scroller', () => {
    expect(onScreen(screen([at(0, 900, { scrolls: true })]))).toEqual([]);
  });
});

describe('matches-mock, exactly', () => {
  const keyed = (
    key: string,
    x: number,
    y: number,
    w: number,
    h: number,
    over: Partial<Item> = {},
  ) => item(key, { key, box: { x, y, w, h }, ...over });

  it('judges the gap below the nearest item above, and says so', () => {
    const mock = screen([keyed('a', 0, 0, 100, 40), keyed('b', 0, 50, 100, 40)]);
    const build = screen([keyed('a', 0, 0, 100, 40), keyed('b', 0, 60, 100, 40)]);
    const [f] = matchesMock(mock, build);
    expect(f.title).toBe('b sits far lower than in the mock');
    expect(f.measured).toBe("10px from the mock's place below a (limit 1px)");
  });

  it('judges an item with nothing above by its place', () => {
    const [f] = matchesMock(
      screen([keyed('a', 0, 0, 100, 40)]),
      screen([keyed('a', 0, 3, 100, 40)]),
    );
    expect(f.title).toBe('a sits some way lower than in the mock');
    expect(f.measured).toBe("3px from the mock's place (limit 1px)");
    expect(
      matchesMock(screen([keyed('a', 0, 0, 100, 40)]), screen([keyed('a', 0, -1, 100, 40)])),
    ).toEqual([]);
  });

  it('counts an item as above when it overlaps by no more than a pixel', () => {
    const mock = screen([keyed('a', 0, 0, 100, 51), keyed('b', 0, 50, 100, 40)]);
    const build = screen([keyed('a', 0, 0, 100, 41), keyed('b', 0, 40, 100, 40)]);
    expect(matchesMock(mock, build).filter((f) => f.item === 'b')).toEqual([]);
  });

  it('takes the nearest of several above', () => {
    const mock = screen([
      keyed('a', 0, 0, 100, 40),
      keyed('b', 0, 50, 100, 40),
      keyed('c', 0, 110, 100, 40),
    ]);
    const build = screen([
      keyed('a', 0, 0, 100, 40),
      keyed('b', 0, 50, 100, 40),
      keyed('c', 0, 100, 100, 40),
    ]);
    const mockB = screen([
      keyed('a', 0, 0, 100, 40),
      keyed('b', 0, 60, 100, 40),
      keyed('c', 0, 110, 100, 40),
    ]);
    expect(matchesMock(mockB, build).filter((f) => f.item === 'c')).toEqual([]);
    expect(matchesMock(mock, build).filter((f) => f.item === 'c')).toHaveLength(1);
  });

  it('words across, width, height and text size, each with a pixel allowed', () => {
    const mock = screen([keyed('a', 0, 0, 100, 40, { font: { size: 12 } as Item['font'] })]);
    const same = screen([keyed('a', 1, 0, 101, 41, { font: { size: 12 } as Item['font'] })]);
    expect(matchesMock(mock, same)).toEqual([]);
    const build = screen([keyed('a', 1.5, 0, 150, 80, { font: { size: 18 } as Item['font'] })]);
    const fs = matchesMock(mock, build);
    expect(titles(fs)).toEqual([
      'a differs from the mock: sits a little further right, is about 1.5 times wider, is about 2 times taller, its text is about 1.5 times bigger',
    ]);
    expect(fs.map((f) => f.measured)).toEqual([
      "1.5px across from the mock's place; width 150px, mock 100px; height 80px, mock 40px; 18px, mock 12px",
    ]);
    expect(fs.every((f) => f.other === 'a')).toBe(true);
    // the same finding, as one entry for each way it differs, with its amount for a hover
    expect(fs[0].drift).toBe('differs');
    expect(fs[0].name).toBe('a');
    expect(fs[0].parts).toEqual([
      { dir: 'right', label: 'Right', amount: '1.5px' },
      { dir: 'wider', label: 'Wider', amount: '100 → 150px' },
      { dir: 'taller', label: 'Taller', amount: '40 → 80px' },
      { dir: 'bigger', label: 'Bigger', amount: '12 → 18px' },
    ]);
  });

  it('words an item to the left, narrower, shorter or smaller', () => {
    const mock = screen([keyed('a', 10, 0, 100, 40, { font: { size: 12 } as Item['font'] })]);
    const build = screen([keyed('a', 0, 0, 50, 20, { font: { size: 6 } as Item['font'] })]);
    expect(titles(matchesMock(mock, build))).toEqual([
      'a differs from the mock: sits far further left, is about 2 times narrower, is about 2 times shorter, its text is about 2 times smaller',
    ]);
  });

  it('lists findings from the top down, and ignores items the other side lacks', () => {
    const mock = screen([keyed('a', 0, 0, 100, 40), keyed('b', 0, 100, 100, 40)]);
    const build = screen([
      keyed('b', 0, 110, 100, 40),
      keyed('a', 0, 5, 100, 40),
      keyed('extra', 0, 0, 1, 1),
      item('nokey'),
    ]);
    expect(matchesMock(mock, build).map((f) => f.item)).toEqual(['a', 'b']);
    const bare = screen([keyed('a', 0, 0, 100, 40, { font: { size: 12 } as Item['font'] })]);
    expect(matchesMock(bare, screen([keyed('a', 0, 0, 100, 40)]))).toEqual([]);
    expect(matchesMock(screen([keyed('a', 0, 0, 100, 40)]), bare)).toEqual([]);
  });
});

describe('checkCount, exactly', () => {
  it('adds the checks each rule ran', () => {
    const ink = { x: 0, y: 0, w: 1, h: 1 };
    const centres = { x: true, y: true };
    const items = [
      item('i1', { ink, centres, container: 'c', group: 'g' }),
      item('i2', { group: 'g', font: { size: 12 } as Item['font'] }),
      item('i3', { group: 'g', kind: 'control', stack: 's' }),
      item('i4', { stack: 's' }),
      item('i5', { stack: 's' }),
      item('i6', { ink }),
      item('i7', { container: 'c' }),
      item('i8', { group: 'h' }),
      item('i9', { group: 'h' }),
    ];
    // 1 centred + 3x2 grouped + 3x2 stacked + 1 text + 1 control + 9 items on screen + 1 control read for its words
    expect(checkCount(screen(items))).toBe(1 + 6 + 6 + 1 + 1 + 9 + 1);
  });
});
