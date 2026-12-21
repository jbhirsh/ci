// @vitest-environment node
// What the live page's harder conditions (live.ts) need of the rest of the lint: a condition held
// only to what it broke against the page as it stood (rules.ts), that screen read back from a
// result (result.ts), and the capitals of a control's own words moved with the item, up by the
// page's scroll and to a component's corner when the screen is cut to it (capture.ts).
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cropScreen, fromViewportTop } from './capture.ts';
import { readResult } from './result.ts';
import { stressFindings } from './rules.ts';
import type { Item, Screen } from './types.ts';

const clipped = (id: string): Item => ({
  id,
  label: id,
  kind: 'text',
  box: { x: 0, y: 0, w: 50, h: 20 },
  clipped: true,
});
const page = (items: Item[]): Screen => ({ width: 320, height: 600, items });

describe('stressFindings, with the page as it stood', () => {
  it('leaves out what the page already showed, on the build alone, and keeps what the condition broke', () => {
    const found = stressFindings([
      {
        condition: 'text at 200%',
        build: page([clipped('old'), clipped('new')]),
        mock: page([clipped('old')]),
        before: page([clipped('old')]),
      },
    ]);
    expect(found.map((f) => [f.side, f.item])).toEqual([
      ['build', 'new'],
      ['mock', 'old'],
    ]);
    // with nothing measured as it stood, everything counts
    expect(
      stressFindings([{ condition: 'text at 200%', build: page([clipped('old')]) }]),
    ).toHaveLength(1);
  });
});

describe('readResult, with the page as it stood', () => {
  const write = (extra: Record<string, unknown>) => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'lp-')), 'x-lint.json');
    const screen = { width: 10, height: 10, items: [] };
    writeFileSync(
      f,
      JSON.stringify({ name: 'x', checked: 1, build: screen, buildFile: 'b.png', ...extra }),
    );
    return f;
  };
  it('reads it back, and names one that is not a screen', () => {
    const screen = { width: 10, height: 10, items: [] };
    const stress = [{ condition: 'a long name', build: screen, before: screen }];
    expect(readResult(write({ stress })).stress).toEqual(stress);
    expect(() =>
      readResult(write({ stress: [{ condition: 'c', build: screen, before: { width: 1 } }] })),
    ).toThrow('(stress)');
  });
});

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
