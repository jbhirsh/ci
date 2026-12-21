// @vitest-environment node
// The capitals of a control's own words (measure.ts's `words`) move with the rest of the item: up
// by the page's scroll, and to a component's corner when the screen is cut to it.
import { describe, expect, it } from 'vitest';
import { cropScreen, fromViewportTop } from './capture.ts';
import type { Item, Screen } from './types.ts';

const item = (over: Partial<Item> = {}): Item => ({
  id: 'b',
  label: '"Save"',
  kind: 'control',
  box: { x: 20, y: 300, w: 80, h: 40 },
  ...over,
});
const screen = (items: Item[]): Screen => ({ width: 402, height: 800, items });

describe('fromViewportTop', () => {
  it("moves each item's boxes, words' capitals and tap area up by the scroll, and each feature's", () => {
    const s: Screen = {
      ...screen([
        item({
          textBox: { x: 30, y: 310, w: 40, h: 20 },
          words: { x: 30, y: 314, w: 40, h: 10 },
          caps: { top: 312, base: 326 },
          tap: { x: 20, y: 298, w: 80, h: 44 },
        }),
        item({ id: 'plain' }),
      ]),
      features: [{ name: 'f', box: { x: 0, y: 250, w: 100, h: 100 } }],
    };
    fromViewportTop(s, 200);
    expect(s.items[0]).toMatchObject({
      box: { x: 20, y: 100, w: 80, h: 40 },
      textBox: { x: 30, y: 110, w: 40, h: 20 },
      words: { x: 30, y: 114, w: 40, h: 10 },
      caps: { top: 112, base: 126 },
      tap: { x: 20, y: 98, w: 80, h: 44 },
    });
    expect(s.items[1]).toEqual(item({ id: 'plain', box: { x: 20, y: 100, w: 80, h: 40 } }));
    expect(s.features?.[0].box).toEqual({ x: 0, y: 50, w: 100, h: 100 });
  });

  it('leaves a screen with no features without any', () => {
    const s = screen([item()]);
    fromViewportTop(s, 10);
    expect(s).not.toHaveProperty('features');
  });
});

describe('cropScreen', () => {
  it("moves the words' capitals to the component's corner, and adds none where there were none", () => {
    const crop = { x: 10, y: 250, w: 200, h: 200, sx: 5, sy: 20 };
    const [cut, bare] = cropScreen(
      screen([item({ words: { x: 30, y: 314, w: 40, h: 10 } }), item({ id: 'bare' })]),
      crop,
      800,
    ).items;
    expect(cut.words).toEqual({ x: 15, y: 44, w: 40, h: 10 });
    expect(bare).not.toHaveProperty('words');
  });
});
