import { describe, expect, it } from 'vitest';
import { centred, padded, ratio, roomShort, roomText } from './rules.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'box',
  box: { x: 0, y: 0, w: 100, h: 40 },
  ...over,
});
const screen = (items: Item[], width = 402, height = 800): Screen => ({ width, height, items });

describe('ratio, in words', () => {
  it('says far for a measure of half a pixel or less, by direction', () => {
    expect(ratio(10, 0.5, 'wider', 'narrower')).toBe('far wider');
    expect(ratio(0.5, 10, 'wider', 'narrower')).toBe('far narrower');
    expect(ratio(0, 0, 'wider', 'narrower')).toBe('far narrower');
    expect(ratio(10, 0.51, 'wider', 'narrower')).toBe('about 19.6 times wider');
  });
  it('steps from slightly to a bit to a quarter to a number of times', () => {
    expect(ratio(10.9, 10, 'more', 'less')).toBe('slightly more');
    expect(ratio(10, 10, 'more', 'less')).toBe('slightly less');
    expect(ratio(11, 10, 'more', 'less')).toBe('a bit more');
    expect(ratio(11.9, 10, 'more', 'less')).toBe('a bit more');
    expect(ratio(10, 12, 'more', 'less')).toBe('a quarter less');
    expect(ratio(13.9, 10, 'more', 'less')).toBe('a quarter more');
    expect(ratio(14, 10, 'more', 'less')).toBe('about 1.4 times more');
    expect(ratio(10, 25, 'more', 'less')).toBe('about 2.5 times less');
  });
});

describe('roomText and roomShort', () => {
  it('say the room on each side, and content that sticks out', () => {
    expect(roomText(3.456, 'top', 9, 'a rule')).toBe(
      '3.46px on the top side against 9px on the other (a rule)',
    );
    expect(roomText(0, 'left', 2, 'r')).toBe('0px on the left side against 2px on the other (r)');
    expect(roomText(-9, 'top', 29, 'r')).toBe(
      'the content sticks out 9px above the box (the other side has 29px of room; r)',
    );
    expect(roomText(-1, 'bottom', 5, 'r')).toContain('1px below the box');
    expect(roomText(-1, 'left', 5, 'r')).toContain('1px past the box on the left');
    expect(roomText(-1, 'right', 5, 'r')).toContain('1px past the box on the right');
    expect(roomText(-1, 'middle', 5, 'r')).toContain('1px past the middle of the box');
    expect(roomShort(3.456, 'top', 9)).toBe('3.46px of room on the top, 9px on the bottom');
    expect(roomShort(0, 'right', 2)).toBe('0px of room on the right, 2px on the left');
    expect(roomShort(0, 'bottom', 2)).toBe('0px of room on the bottom, 2px on the top');
    expect(roomShort(0, 'left', 2)).toBe('0px of room on the left, 2px on the right');
    expect(roomShort(0, 'middle', 2)).toBe('0px of room on the middle, 2px on the other');
    expect(roomShort(-9, 'top', 29)).toBe(
      'sticks out 9px above the box (29px of room on the bottom)',
    );
    expect(roomShort(-2, 'bottom', 29)).toBe(
      'sticks out 2px below the box (29px of room on the top)',
    );
    expect(roomShort(-2, 'left', 29)).toBe(
      'sticks out 2px past the box on the left (29px of room on the right)',
    );
    expect(roomShort(-2, 'right', 29)).toBe(
      'sticks out 2px past the box on the right (29px of room on the left)',
    );
    expect(roomShort(-2, 'middle', 29)).toBe(
      'sticks out 2px past the middle of the box (29px of room on the other)',
    );
  });
});

describe('centred: how far, in words', () => {
  const row = item('row', { box: { x: 0, y: 0, w: 300, h: 80 } });
  const icon = (dx: number, dy: number) =>
    item('icon', {
      kind: 'icon',
      container: 'row',
      centres: { x: true, y: true },
      box: { x: 100, y: 30, w: 20, h: 20 },
      ink: { x: 100 + dx + 2, y: 30 + dy, w: 16, h: 20 },
    });
  const say = (dx: number, dy: number) => centred(screen([row, icon(dx, dy)]))[0]?.title;
  it('says a little, some way or far, and which way', () => {
    // the ink's middle is 150 across and 40 down when dx and dy are 0 (x: 100 + 2 + 8 = 110 against 150)
    const at = (x: number, y: number) =>
      centred(
        screen([
          row,
          item('icon', {
            kind: 'icon',
            container: 'row',
            centres: { x: true, y: true },
            box: { x: 100, y: 30, w: 20, h: 20 },
            ink: { x: 142 + x, y: 30 + y, w: 16, h: 20 },
          }),
        ]),
      )[0]?.title;
    expect(at(0, 1)).toBe('icon sits a little too low in row');
    expect(at(0, -1)).toBe('icon sits a little too high in row');
    expect(at(0, 1.99)).toBe('icon sits a little too low in row');
    expect(at(0, 2)).toBe('icon sits some way too low in row');
    expect(at(0, -2)).toBe('icon sits some way too high in row');
    expect(at(0, 5.9)).toBe('icon sits some way too low in row');
    expect(at(0, 6)).toBe('icon sits far too low in row');
    expect(at(0, -6)).toBe('icon sits far too high in row');
    expect(at(1, 0)).toBe('icon sits a little too far right in row');
    expect(at(-1, 0)).toBe('icon sits a little too far left in row');
    expect(at(-3, 0)).toBe('icon sits some way too far left in row');
    expect(at(7, 0)).toBe('icon sits far too far right in row');
    expect(at(-3, 7)).toBe('icon sits far too low and some way too far left in row');
    expect(say).toBeTypeOf('function');
  });
});

describe('padded', () => {
  const paint = { bg: 'rgb(10, 10, 10)', border: '', radius: 8 };
  const card = (over: Partial<Item> = {}) =>
    item('card', { box: { x: 0, y: 0, w: 200, h: 100 }, paint, fits: true, ...over });
  const text = (box: Item['box'], over: Partial<Item> = {}) =>
    item('t', { kind: 'text', container: 'card', box, ink: box, ...over });

  it('passes contents evenly placed and says nothing for a box with no paint, or a transparent one', () => {
    expect(padded(screen([card(), text({ x: 20, y: 30, w: 100, h: 40 })]))).toEqual([]);
    expect(
      padded(screen([card({ paint: undefined }), text({ x: 0, y: 0, w: 100, h: 10 })])),
    ).toEqual([]);
    expect(
      padded(
        screen([
          card({ paint: { bg: 'rgba(0, 0, 0, 0)', border: '', radius: 8 } }),
          text({ x: 0, y: 0, w: 100, h: 10 }),
        ]),
      ),
    ).toEqual([]);
    expect(
      padded(
        screen([
          card({ paint: { bg: '', border: '', radius: 8 } }),
          text({ x: 0, y: 0, w: 100, h: 10 }),
        ]),
      ),
    ).toEqual([]);
  });
  it('takes a border or a fill as paint, and needs rounded corners', () => {
    const tight = text({ x: 0, y: 30, w: 100, h: 40 });
    expect(
      padded(screen([card({ paint: { bg: '', border: 'rgb(1,1,1)', radius: 8 } }), tight])),
    ).toHaveLength(1);
    expect(
      padded(screen([card({ paint: { bg: 'rgb(1,1,1)', border: '', radius: 0 } }), tight])),
    ).toEqual([]);
  });
  it('skips a card nearly the whole width of the screen, and a switch track', () => {
    const tight = text({ x: 0, y: 30, w: 100, h: 40 });
    expect(padded(screen([card({ box: { x: 0, y: 0, w: 362, h: 100 } }), tight]))).toEqual([]);
    expect(padded(screen([card({ box: { x: 0, y: 0, w: 361, h: 100 } }), tight]))).toHaveLength(1);
    expect(padded(screen([card({ travel: true }), tight]))).toEqual([]);
  });
  it('names the tight side when the contents sit hard against an edge', () => {
    const [f] = padded(screen([card(), text({ x: 0, y: 30, w: 100, h: 40 })]));
    expect(f.title).toBe('card has no room on its left side');
    expect(f.measured).toBe(
      '0px on the left side against 100px on the other (the contents should sit at least 6px from each edge, or evenly)',
    );
    const [g] = padded(screen([card(), text({ x: 20, y: 30, w: 180, h: 40 })]));
    expect(g.title).toBe('card has no room on its right side');
  });
  it('judges top and bottom evenly to half a pixel, and says which side has more', () => {
    // 10px above, 30px below
    const [g] = padded(screen([card(), text({ x: 20, y: 10, w: 100, h: 50 })]));
    expect(g.title).toBe('card has more room on its bottom side than on its top');
    expect(g.measured).toContain('evenly to 0.5px');
    const [h] = padded(screen([card(), text({ x: 20, y: 40, w: 100, h: 50 })]));
    expect(h.title).toBe('card has more room on its top side than on its bottom');
    // 0.5px apart is even
    expect(padded(screen([card(), text({ x: 20, y: 24.75, w: 100, h: 50 })]))).toEqual([]);
    expect(padded(screen([card(), text({ x: 20, y: 24.7, w: 100, h: 50 })]))).toHaveLength(1);
  });
  it('gives a card the layout made taller than its words room below, by the slack', () => {
    const tall = card({ fits: false });
    expect(padded(screen([tall, text({ x: 20, y: 10, w: 100, h: 50 })]))).toEqual([]);
    const [f] = padded(screen([tall, text({ x: 20, y: 2, w: 100, h: 50 })]));
    expect(f.title).toBe('card has no room on its top side');
    expect(f.measured).toBe(
      '2px on the top side against 48px on the other (the contents should sit at least 6px from each edge, or evenly)',
    );
    // 4px apart is within the slack, 4.5 is not unless 6px from the edge
    expect(padded(screen([tall, text({ x: 20, y: 2, w: 100, h: 94 })]))).toEqual([]);
    expect(padded(screen([tall, text({ x: 20, y: 1, w: 100, h: 94 })]))).toEqual([]);
    expect(padded(screen([tall, text({ x: 20, y: 1, w: 100, h: 93 })]))).toHaveLength(1);
  });
  it('lets a side with 6px or more through, however lopsided', () => {
    expect(padded(screen([card({ fits: false }), text({ x: 6, y: 30, w: 100, h: 40 })]))).toEqual(
      [],
    );
    expect(
      padded(screen([card({ fits: false }), text({ x: 5.9, y: 30, w: 100, h: 40 })])),
    ).toHaveLength(1);
  });
  it('uses the capitals and the baseline for the top and bottom, not the box', () => {
    const t = text({ x: 20, y: 0, w: 100, h: 100 }, { caps: { top: 30, base: 70 } });
    expect(padded(screen([card(), t]))).toEqual([]);
    const lop = text({ x: 20, y: 0, w: 100, h: 100 }, { caps: { top: 6, base: 56 } });
    expect(padded(screen([card(), lop]))).toHaveLength(1);
  });
  it('counts a nested painted box as one piece, a picture in a frame and a button as contents', () => {
    const inner = item('inner', {
      box: { x: 20, y: 20, w: 100, h: 60 },
      paint,
      fits: true,
    });
    expect(padded(screen([card(), inner]))).toEqual([]);
    // a nested box not shorter than the card is no nested box
    const same = item('same', { box: { x: 0, y: 0, w: 100, h: 100 }, paint, fits: true });
    expect(padded(screen([card(), same])).map((f) => f.item)).not.toContain('card');
    const pic = item('pic', { kind: 'image', box: { x: 0, y: 30, w: 50, h: 40 } });
    expect(padded(screen([card(), pic]))[0].title).toBe('card has no room on its left side');
    const kid = text({ x: 40, y: 30, w: 100, h: 40 });
    const btn = item('btn', {
      kind: 'control',
      container: 'btn',
      box: { x: 0, y: 30, w: 30, h: 40 },
      ink: { x: 0, y: 30, w: 30, h: 40 },
    });
    expect(padded(screen([card(), kid, btn]))[0].title).toBe('card has no room on its left side');
    // a painted button counts by its whole shape
    const painted = {
      ...btn,
      ink: { x: 8, y: 33, w: 10, h: 10 },
      style: { color: '', bg: 'rgb(1,2,3)', border: '', radius: 4 },
    };
    expect(padded(screen([card(), kid, painted]))[0].title).toBe(
      'card has no room on its left side',
    );
    // buttons alone are not contents
    expect(padded(screen([card(), btn]))).toEqual([]);
  });
  it('marks a deliberate finding with its reason', () => {
    const [f] = padded(
      screen([
        card({ ok: [{ rule: 'padded', reason: 'by design' }] }),
        text({ x: 0, y: 30, w: 100, h: 40 }),
      ]),
    );
    expect(f.severity).toBe('deliberate');
    expect(f.reason).toBe('by design');
    expect(f.other).toBeUndefined();
  });
});
