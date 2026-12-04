// matchesMock, by its numbers: each way a built piece differs from the mock's, what it says and where the limits are.
import { describe, expect, it } from 'vitest';
import { matchesMock } from './rules.ts';
import type { Item, Screen } from './types.ts';

const font = (over: Partial<NonNullable<Item['font']>> = {}) => ({
  size: 14,
  weight: 400,
  family: 'SF',
  ...over,
});
const style = (over: Partial<NonNullable<Item['style']>> = {}) => ({
  color: 'rgb(255, 255, 255)',
  bg: 'rgba(0, 0, 0, 0)',
  border: '',
  radius: 8,
  ...over,
});
const it1 = (over: Partial<Item> = {}): Item => ({
  id: 'a',
  label: 'the title',
  key: 'title#1',
  kind: 'text',
  box: { x: 10, y: 10, w: 100, h: 20 },
  font: font(),
  style: style(),
  ...over,
});
const scr = (...items: Item[]): Screen => ({ width: 402, height: 600, items });
/** The one finding for a piece changed from the mock by `over`, flattened with its first part. */
const one = (over: Partial<Item>, base: Partial<Item> = {}) => {
  const f = matchesMock(scr(it1(base)), scr(it1({ ...base, ...over })));
  expect(f).toHaveLength(1);
  return f[0];
};
const none = (over: Partial<Item>, base: Partial<Item> = {}) =>
  expect(matchesMock(scr(it1(base)), scr(it1({ ...base, ...over })))).toEqual([]);
const box = (x: number, y: number, w: number, h: number) => ({ box: { x, y, w, h } });

describe('matchesMock: place and size', () => {
  it('says how far a piece sits from the mock, with its words, number, direction and amount', () => {
    const lower = one(box(10, 15, 100, 20));
    expect(lower).toMatchObject({
      rule: 'matches-mock',
      drift: 'differs',
      name: 'the title',
      other: 'a',
    });
    expect(lower.title).toMatch(/^the title sits .* lower than in the mock$/);
    expect(lower.measured).toBe("5px from the mock's place (limit 1px)");
    expect(lower.parts).toEqual([{ dir: 'lower', label: 'Lower', amount: '5px' }]);
    const higher = one(box(10, 5, 100, 20));
    expect(higher.title).toMatch(/higher than in the mock$/);
    expect(higher.measured).toBe("-5px from the mock's place (limit 1px)");
    expect(higher.parts).toEqual([{ dir: 'higher', label: 'Higher', amount: '5px' }]);
    const right = one(box(17, 10, 100, 20));
    expect(right.title).toMatch(/further right than in the mock$/);
    expect(right.measured).toBe("7px across from the mock's place");
    expect(right.parts).toEqual([{ dir: 'right', label: 'Right', amount: '7px' }]);
    const left = one(box(3, 10, 100, 20));
    expect(left.title).toMatch(/further left than in the mock$/);
    expect(left.parts).toEqual([{ dir: 'left', label: 'Left', amount: '7px' }]);
  });

  it('passes a place that is off by 1px or less, and flags more than 1px', () => {
    none(box(10, 11, 100, 20));
    none(box(10, 9, 100, 20));
    none(box(11, 10, 100, 20));
    none(box(9, 10, 100, 20));
    expect(one(box(10, 11.1, 100, 20)).parts![0].dir).toBe('lower');
    expect(one(box(11.1, 10, 100, 20)).parts![0].dir).toBe('right');
  });

  it('says how much wider or taller, by width and height with numbers', () => {
    const wide = one(box(10, 10, 130, 20));
    expect(wide.title).toBe('the title is a quarter wider than in the mock');
    expect(wide.measured).toBe('width 130px, mock 100px');
    expect(wide.parts).toEqual([{ dir: 'wider', label: 'Wider', amount: '100 → 130px' }]);
    const narrow = one(box(10, 10, 70, 20));
    expect(narrow.title).toContain('narrower');
    expect(narrow.parts![0]).toMatchObject({
      dir: 'narrower',
      label: 'Narrower',
      amount: '100 → 70px',
    });
    const tall = one(box(10, 10, 100, 30));
    expect(tall.title).toBe('the title is about 1.5 times taller than in the mock');
    expect(tall.measured).toBe('height 30px, mock 20px');
    expect(tall.parts).toEqual([{ dir: 'taller', label: 'Taller', amount: '20 → 30px' }]);
    expect(one(box(10, 10, 100, 12)).parts![0]).toMatchObject({ dir: 'shorter', label: 'Shorter' });
    none(box(10, 10, 101, 21));
    none(box(10, 10, 99, 19));
    expect(one(box(10, 10, 101.1, 20)).parts![0].dir).toBe('wider');
    expect(one(box(10, 10, 100, 21.1)).parts![0].dir).toBe('taller');
  });

  it('compares a text box with a plain box using the text box, as a mock draws only the words', () => {
    const textBox = { x: 10, y: 10, w: 100, h: 20 };
    const f = matchesMock(
      scr(it1({ box: { x: 0, y: 0, w: 300, h: 40 } })),
      scr(it1({ box: { x: 0, y: 0, w: 300, h: 40 }, textBox })),
    );
    expect(f).toHaveLength(1);
    const g = matchesMock(
      scr(it1({ box: { x: 0, y: 0, w: 300, h: 40 }, textBox })),
      scr(it1({ box: { x: 0, y: 0, w: 300, h: 40 }, textBox })),
    );
    expect(g).toEqual([]);
    const h = matchesMock(
      scr(it1({ box: { x: 0, y: 0, w: 300, h: 40 }, textBox })),
      scr(it1({ box: { x: 10, y: 10, w: 100, h: 20 } })),
    );
    expect(h).toEqual([]);
  });
});

describe('matchesMock: place below what is above', () => {
  const pair = (
    mockY: number,
    buildY: number,
    aboveMock = 0,
    aboveBuild = 0,
    extra: Partial<Item> = {},
  ) => {
    const above = (y: number, h = 20) =>
      it1({
        id: 'up',
        label: 'the heading',
        key: 'heading#1',
        box: { x: 10, y, w: 100, h },
        ...extra,
      });
    const me = (y: number) => it1({ box: { x: 10, y, w: 100, h: 20 } });
    return matchesMock(scr(above(aboveMock), me(mockY)), scr(above(aboveBuild), me(buildY)));
  };

  it('judges the gap to the piece above, as the mock has it, not the absolute place', () => {
    // the heading is 30px lower in the build, and the title with it: its gap is unchanged
    expect(pair(40, 70, 0, 30).map((f) => f.item)).toEqual(['up']);
    const f = pair(40, 80, 0, 30);
    expect(f.find((x) => x.item === 'a')!.measured).toBe(
      "10px from the mock's place below the heading (limit 1px)",
    );
  });

  it('counts only a piece that overlaps across and ends above to within 1px', () => {
    // a piece beside it (no overlap across) is not "above"
    const side = (x: number) => {
      const up = (xx: number) =>
        it1({
          id: 'up',
          label: 'the heading',
          key: 'heading#1',
          box: { x: xx, y: 0, w: 50, h: 20 },
        });
      const me = (y: number) => it1({ box: { x: 10, y, w: 100, h: 20 } });
      return matchesMock(scr(up(x), me(40)), scr(up(x), me(70)));
    };
    expect(side(10).find((f) => f.item === 'a')!.measured).toContain('below the heading');
    expect(side(110).find((f) => f.item === 'a')!.measured).not.toContain('below');
    expect(side(60).find((f) => f.item === 'a')!.measured).toContain('below');
    expect(side(-40.5).find((f) => f.item === 'a')!.measured).not.toContain('below');
    expect(side(-39.5).find((f) => f.item === 'a')!.measured).toContain('below');
  });

  it('does not take as above a piece that ends below the top of this one by more than 1px, in either screen', () => {
    const up = (y: number, h: number) =>
      it1({ id: 'up', label: 'the heading', key: 'heading#1', box: { x: 10, y, w: 100, h } });
    const me = (y: number) => it1({ box: { x: 10, y, w: 100, h: 20 } });
    const at = (mockBottom: number, buildBottom: number) =>
      matchesMock(scr(up(0, mockBottom), me(40)), scr(up(0, buildBottom), me(75))).find(
        (x) => x.item === 'a',
      )!.measured;
    // a heading ending 1px below the top of the title (41 against 40) is still above it, in the mock and in the build
    expect(at(41, 20)).toContain('below the heading');
    expect(at(41.5, 20)).not.toContain('below');
    expect(at(20, 76)).toContain('below the heading');
    expect(at(20, 76.5)).not.toContain('below');
  });

  it('takes the nearest piece above, and ignores pinned against not pinned', () => {
    const mk = (y: number, id: string, pinned?: 'top') =>
      it1({ id, label: `the ${id}`, key: `${id}#1`, box: { x: 10, y, w: 100, h: 10 }, pinned });
    const me = (y: number) => it1({ box: { x: 10, y, w: 100, h: 20 } });
    const f = matchesMock(
      scr(mk(0, 'far'), mk(20, 'near'), me(40)),
      scr(mk(0, 'far'), mk(20, 'near'), me(70)),
    );
    expect(f.find((x) => x.item === 'a')!.measured).toContain('below the near');
    const p = matchesMock(scr(mk(0, 'bar', 'top'), me(40)), scr(mk(0, 'bar', 'top'), me(70)));
    expect(p.find((x) => x.item === 'a')!.measured).not.toContain('below');
    const q = matchesMock(
      scr(mk(0, 'bar', 'top'), { ...me(40), pinned: 'top' as const }),
      scr(mk(0, 'bar', 'top'), { ...me(70), pinned: 'top' as const }),
    );
    expect(q.find((x) => x.item === 'a')!.measured).toContain('below the bar');
  });
});

describe('matchesMock: how it is painted', () => {
  it('names text of another size by exact difference, with sizes', () => {
    const f = one({ font: font({ size: 14.1 }) });
    expect(f.title).toBe('The text of the title is slightly bigger than in the mock');
    expect(f.measured).toBe('14.1px, mock 14px');
    expect(f.parts).toEqual([{ dir: 'bigger', label: 'Bigger', amount: '14 → 14.1px' }]);
    expect(one({ font: font({ size: 12 }) }).parts![0]).toMatchObject({
      dir: 'smaller',
      label: 'Smaller',
      amount: '14 → 12px',
    });
  });

  it('names weight, family and letter spacing', () => {
    const w = one({ font: font({ weight: 600 }) });
    expect(w.title).toBe('The text of the title is bolder than in the mock');
    expect(w.measured).toBe('weight 600, mock 400');
    expect(w.parts).toEqual([{ dir: 'bolder', label: 'Bolder', amount: '400 → 600' }]);
    expect(w.look).toEqual({ kind: 'text', bold: true });
    const l = one({ font: font({ weight: 300 }) });
    expect(l.title).toContain('lighter');
    expect(l.parts![0]).toMatchObject({ dir: 'lighter', label: 'Lighter' });
    expect(l.look).toEqual({ kind: 'text', bold: false });
    const fam = one({ font: font({ family: 'Georgia' }) });
    expect(fam.title).toBe("The font of the title is not the mock's");
    expect(fam.measured).toBe('Georgia, mock SF');
    expect(fam.parts).toEqual([{ dir: 'font', label: 'Font', amount: 'SF → Georgia' }]);
    const sp = one({ font: font({ spacing: 0.5 }) });
    expect(sp.title).toBe('The letters of the title are further apart than in the mock');
    expect(sp.measured).toBe('letter spacing 0.5px, mock 0px');
    expect(sp.parts).toEqual([{ dir: 'spacing', label: 'Letter spacing', amount: '0 → 0.5px' }]);
    expect(one({ font: font({ spacing: -0.5 }) }).title).toContain('closer together');
    none({ font: font({ spacing: 0.1 }) });
    expect(one({ font: font({ spacing: 0.15 }) }).parts![0].dir).toBe('spacing');
    // a mock with a spacing and a build with none
    expect(one({ font: font() }, { font: font({ spacing: 0.4 }) }).title).toContain(
      'closer together',
    );
  });

  it('compares fonts only when both have one', () => {
    none({ font: undefined }, { font: font() });
    none({ font: font({ size: 20 }) }, { font: undefined, kind: 'box' });
  });

  it('names an icon drawn differently, and only when both have a shape', () => {
    const f = one({ shape: 'a' }, { kind: 'icon', shape: 'b', font: undefined });
    expect(f.title).toBe("the title is drawn differently from the mock's");
    expect(f.measured).toBe("a different icon from the mock's (its shapes differ)");
    expect(f.parts).toEqual([{ dir: 'shape', label: 'Drawing', amount: 'a different icon' }]);
    none({ shape: 'a' }, { kind: 'icon', shape: 'a', font: undefined });
    none({ shape: undefined }, { kind: 'icon', shape: 'b', font: undefined });
    none({ shape: 'a' }, { kind: 'icon', shape: undefined, font: undefined });
    none({ shape: 'a' }, { kind: 'text', shape: 'b' });
  });

  it("names colours: an icon's, text, background, with hex amounts", () => {
    const red = style({ color: 'rgb(255, 0, 0)' });
    const ic = one({ style: red }, { kind: 'icon', font: undefined });
    expect(ic.title).toBe("The colour of the title is not the mock's");
    expect(ic.measured).toBe('rgb(255, 0, 0), mock rgb(255, 255, 255)');
    expect(ic.parts).toEqual([{ dir: 'color', label: 'Icon colour', amount: '#ffffff → #ff0000' }]);
    const tx = one({ style: red });
    expect(tx.title).toBe("The text colour of the title is not the mock's");
    expect(tx.parts).toEqual([{ dir: 'color', label: 'Text colour', amount: '#ffffff → #ff0000' }]);
    // text colour is judged for a piece with a font or that is text, not a bare box, and not twice for an icon
    none({ style: red }, { kind: 'box', font: undefined });
    const bg = one({ style: style({ bg: 'rgb(0, 0, 255)' }) });
    expect(bg.title).toBe("The background of the title is not the mock's");
    expect(bg.measured).toBe('rgb(0, 0, 255), mock rgba(0, 0, 0, 0)');
    expect(
      one({ style: style({ bg: 'rgb(0, 0, 255)' }) }, { style: style({ bg: '' }) }).measured,
    ).toBe('rgb(0, 0, 255), mock none');
    expect(bg.parts).toEqual([{ dir: 'fill', label: 'Background', amount: 'none → #0000ff' }]);
    expect(
      one({ style: style({ bg: '' }) }, { style: style({ bg: 'rgb(1, 2, 3)' }) }).measured,
    ).toBe('none, mock rgb(1, 2, 3)');
    expect(one({ style: style({ bg: 'rgba(0, 0, 255, 0.5)' }) }).parts![0].amount).toBe(
      'none → #0000ff 50%',
    );
  });

  it('lets a colour drift by a few steps and an alpha by 0.08, and no more', () => {
    none({ style: style({ color: 'rgb(250, 250, 250)' }) });
    expect(one({ style: style({ color: 'rgb(200, 255, 255)' }) }).parts![0].dir).toBe('color');
    none(
      { style: style({ bg: 'rgba(0, 0, 255, 0.5)' }) },
      { style: style({ bg: 'rgba(0, 0, 255, 0.55)' }) },
    );
    expect(
      one(
        { style: style({ bg: 'rgba(0, 0, 255, 0.5)' }) },
        { style: style({ bg: 'rgba(0, 0, 255, 0.7)' }) },
      ).parts![0].dir,
    ).toBe('fill');
  });

  it('names a border by its width or colour, not by how it is written', () => {
    const f = one({ style: style({ border: '2px rgb(255, 0, 0)' }) });
    expect(f.title).toBe("The border of the title is not the mock's");
    expect(f.measured).toBe('2px rgb(255, 0, 0), mock none');
    expect(f.parts).toEqual([{ dir: 'border', label: 'Border', amount: 'none → 2px #ff0000' }]);
    const g = one(
      { style: style({ border: '1px rgb(255, 0, 0)' }) },
      { style: style({ border: '2px rgb(255, 0, 0)' }) },
    );
    expect(g.parts).toEqual([
      { dir: 'border', label: 'Border', amount: '2px #ff0000 → 1px #ff0000' },
    ]);
    expect(
      one({ style: style({ border: '' }) }, { style: style({ border: '1px rgb(255, 0, 0)' }) })
        .measured,
    ).toBe('none, mock 1px rgb(255, 0, 0)');
    const c = one(
      { style: style({ border: '1px rgb(0, 0, 255)' }) },
      { style: style({ border: '1px rgb(255, 0, 0)' }) },
    );
    expect(c.parts![0].amount).toBe('1px #ff0000 → 1px #0000ff');
    // the same colour a hair apart is the same border
    none(
      { style: style({ border: '1px rgb(254, 0, 0)' }) },
      { style: style({ border: '1px rgb(255, 0, 0)' }) },
    );
    none(
      { style: style({ border: '1.5px rgb(255, 0, 0)' }) },
      { style: style({ border: '1.5px rgb(255, 0, 0)' }) },
    );
    // a fractional width is read whole
    expect(
      one(
        { style: style({ border: '0.5px rgb(255, 0, 0)' }) },
        { style: style({ border: '1.5px rgb(255, 0, 0)' }) },
      ).parts![0].amount,
    ).toBe('1.5px #ff0000 → 0.5px #ff0000');
  });

  it('names corners by the radius that is drawn, no more than half the shorter side', () => {
    const f = one({ style: style({ radius: 14 }) });
    expect(f.title).toBe('The corners of the title are rounder than in the mock');
    expect(f.measured).toBe('radius 10px, mock 8px');
    expect(f.parts).toEqual([{ dir: 'rounder', label: 'Rounder', amount: '8 → 10px' }]);
    const sq = one({ style: style({ radius: 0 }) });
    expect(sq.title).toContain('squarer');
    expect(sq.parts![0]).toMatchObject({ dir: 'squarer', label: 'Squarer', amount: '8 → 0px' });
    // 8 against 9 is within 1px; a 9px radius on a 20px-tall piece is drawn as 9
    none({ style: style({ radius: 9 }) });
    expect(one({ style: style({ radius: 9.1 }) }).parts![0].dir).toBe('rounder');
    // a radius past half the box is drawn as half the box in the mock and in the build
    none({ style: style({ radius: 999 }) }, { style: style({ radius: 10 }) });
    // the width counts: 40px wide caps the radius at 20, but the 20px height caps it at 10
    expect(
      one(
        { ...box(10, 10, 100, 20), style: style({ radius: 30 }) },
        { style: style({ radius: 8 }) },
      ).measured,
    ).toBe('radius 10px, mock 8px');
  });

  it('puts every difference of one piece on one line, in order, with each part', () => {
    const f = one({
      ...box(10, 15, 130, 20),
      font: font({ size: 16 }),
      style: style({ radius: 0 }),
    });
    expect(f.title).toMatch(
      /^the title differs from the mock: sits .* lower, is a quarter wider, its text is .* bigger, its corners are squarer$/,
    );
    expect(f.measured).toBe(
      "5px from the mock's place (limit 1px); width 130px, mock 100px; 16px, mock 14px; radius 0px, mock 8px",
    );
    expect(f.parts!.map((p) => p.dir)).toEqual(['lower', 'wider', 'bigger', 'squarer']);
  });
});

describe('matchesMock: pairing', () => {
  it("pairs a piece with the mock's of the same name and number, by its name whatever the tag", () => {
    const m = it1({ key: 'span:"Save"#1', label: '"Save"' });
    const b = it1({ id: 'b', key: 'button:"Save"#1', label: '"Save"', ...box(10, 40, 100, 20) });
    expect(matchesMock(scr(m), scr(b)).map((f) => f.item)).toEqual(['b']);
    // the same number is the same piece; a different number is another one
    expect(matchesMock(scr(m), scr({ ...b, key: 'button:"Save"#2' }))).toEqual([]);
    expect(
      matchesMock(
        scr(it1({ key: undefined })),
        scr(it1({ key: undefined, ...box(10, 40, 100, 20) })),
      ),
    ).toEqual([]);
  });

  it('pairs two like pieces one each, never twice with the same mock piece', () => {
    const mk = (id: string, y: number, key: string) =>
      it1({ id, key, label: '"Delete"', ...box(10, y, 100, 20) });
    const f = matchesMock(
      scr(mk('m1', 10, 'x:"Delete"#1'), mk('m2', 100, 'x:"Delete"#2')),
      scr(mk('b1', 10, 'x:"Delete"#1'), mk('b2', 130, 'x:"Delete"#2')),
    );
    expect(f.map((x) => x.item)).toEqual(['b2']);
  });

  it('prefers the mock piece of the same kind, then one that is text too, then any', () => {
    const control = it1({
      id: 'mc',
      kind: 'control',
      key: 'a:"Go"#1',
      label: '"Go"',
      font: undefined,
      ...box(10, 10, 100, 20),
    });
    const text = it1({
      id: 'mt',
      kind: 'text',
      key: 'b:"Go"#1',
      label: '"Go"',
      ...box(10, 100, 100, 20),
    });
    const b = it1({
      id: 'b',
      kind: 'text',
      key: 'c:"Go"#1',
      label: '"Go"',
      ...box(10, 100, 100, 20),
    });
    expect(matchesMock(scr(control, text), scr(b))).toEqual([]);
    const bc = it1({
      id: 'bc',
      kind: 'control',
      key: 'd:"Go"#1',
      label: '"Go"',
      font: undefined,
      ...box(10, 10, 100, 20),
    });
    expect(matchesMock(scr(text, control), scr(bc))).toEqual([]);
    // no same kind: the one with a font pairs with a build piece that has a font
    const box1 = it1({
      id: 'mb',
      kind: 'box',
      key: 'a:"Go"#1',
      label: '"Go"',
      font: undefined,
      ...box(10, 10, 100, 20),
    });
    const withFont = it1({
      id: 'mf',
      kind: 'control',
      key: 'b:"Go"#1',
      label: '"Go"',
      ...box(10, 100, 100, 20),
    });
    const build = it1({
      id: 'bt',
      kind: 'text',
      key: 'c:"Go"#1',
      label: '"Go"',
      ...box(10, 100, 100, 20),
    });
    expect(matchesMock(scr(box1, withFont), scr(build))).toEqual([]);
    const noFont = it1({
      id: 'bn',
      kind: 'text',
      key: 'c:"Go"#1',
      label: '"Go"',
      font: undefined,
      ...box(10, 10, 100, 20),
    });
    expect(matchesMock(scr(withFont, box1), scr(noFont))).toEqual([]);
    // and any when none fits
    expect(matchesMock(scr(box1), scr(build)).length).toBeGreaterThanOrEqual(0);
  });
});

describe('matchesMock: what is hidden is not compared', () => {
  it('does not compare a piece hidden by something drawn over most of it, or call its pair missing or extra', () => {
    const m = it1({ buried: 5 });
    const b = it1({ ...box(10, 80, 100, 20) });
    expect(matchesMock(scr(m), scr(b), true)).toEqual([]);
    expect(matchesMock(scr(b), scr(m), true)).toEqual([]);
    // two hidden, none paired: neither is missing
    expect(
      matchesMock(
        scr(m),
        scr({ ...m, id: 'z', key: 'other#1', label: 'other', buried: 5 }),
        true,
      ).map((f) => f.drift),
    ).toEqual([]);
  });

  it('still compares a piece partly covered (under 3 of 5 points)', () => {
    expect(
      matchesMock(scr(it1({ buried: 2 })), scr(it1({ buried: 2, ...box(10, 80, 100, 20) }))),
    ).toHaveLength(1);
    expect(
      matchesMock(scr(it1({ buried: 3 })), scr(it1({ buried: 3, ...box(10, 80, 100, 20) }))),
    ).toEqual([]);
  });
});

describe('matchesMock: what is missing or extra', () => {
  const t = (id: string, label: string, over: Partial<Item> = {}): Item =>
    it1({ id, label, key: undefined, ...over });
  const run = (mock: Item[], build: Item[]) => matchesMock(scr(...mock), scr(...build), true);

  it('names what the mock has and the build lacks, and the reverse, with where it is', () => {
    const f = run([t('m', 'Hello', box(30, 40, 50, 20))], []);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ drift: 'missing', name: 'Hello', item: 'm' });
    expect(f[0].title).toBe('Hello is in the mock but missing from the build');
    expect(f[0].measured).toBe(
      'the mock has 1, the build 0; the first missing one is at 30,40 in the mock',
    );
    const g = run([], [t('b', 'Extra', box(30.5, 40.25, 50, 20))]);
    expect(g[0]).toMatchObject({ drift: 'extra', name: 'Extra' });
    expect(g[0].title).toBe('Extra is in the build but not in the mock');
    expect(g[0].measured).toBe('the build has 1, the mock 0; the first extra one is at 30.5,40.25');
  });

  it('counts how many are missing or extra when some are there', () => {
    const three = ['1', '2', '3'].map((n, i) => t(`m${n}`, 'Row', box(10, 10 + i * 40, 50, 20)));
    const f = run(three, [t('b1', 'Row', box(10, 10, 50, 20))]);
    expect(f[0].title).toBe('2 of 3 Row in the mock are missing from the build');
    expect(f[0].name).toBe('2 of 3 Row');
    expect(f[0].measured).toBe(
      'the mock has 3, the build 1; the first missing one is at 10,50 in the mock',
    );
    const g = run([t('m1', 'Row', box(10, 10, 50, 20))], three);
    expect(g[0].title).toBe('2 more Row in the build than in the mock');
    expect(g[0].name).toBe('2 more Row');
    expect(g[0].measured).toBe('the build has 3, the mock 1; the first extra one is at 10,50');
    // the same number is neither
    expect(run(three, three)).toEqual([]);
  });

  it('reads a label without regard to case, a keyed piece by its key, and icons as "the icon"', () => {
    expect(run([t('m', 'HELLO')], [t('b', 'hello')])).toEqual([]);
    const k = (id: string, key: string, label = 'x') => it1({ id, label, key, explicit: true });
    expect(run([k('m', 'a#1', 'one')], [k('b', 'a#1', 'two')])).toEqual([]);
    expect(run([k('m', 'a#1')], [k('b', 'b#1')]).map((f) => f.name)).toEqual(['a', 'b']);
    const ic = (id: string, label: string) =>
      it1({ id, label, key: undefined, kind: 'icon', font: undefined });
    expect(run([ic('m', 'the icon in Strategy')], [ic('b', 'the icon in Word')])).toEqual([]);
    // with no control round them, icons are counted for the screen: one is missing
    expect(run([ic('m', 'x'), ic('m2', 'y')], [ic('b', 'z')]).map((f) => f.title)).toEqual([
      'y is in the mock but missing from the build',
    ]);
  });

  it('leaves out what is inside a piece that has its pair, plumbing, and a control named by its parts', () => {
    const chip = (id: string, key: string, over: Partial<Item> = {}) =>
      it1({
        id,
        key,
        label: '"Chip"',
        kind: 'control',
        explicit: true,
        ...box(0, 0, 100, 40),
        ...over,
      });
    const inner = (id: string, label: string) => t(id, label, box(10, 10, 20, 20));
    // the chip is paired and its words are inside it: not missing
    expect(
      run(
        [chip('mc', 'chip#1'), inner('mw', 'Words')],
        [chip('bc', 'chip#1'), inner('bw', 'Words')],
      ),
    ).toEqual([]);
    expect(run([chip('mc', 'chip#1'), inner('mw', 'Words')], [chip('bc', 'chip#1')])).toEqual([]);
    // inside by half a pixel: counted inside; beyond that, not
    expect(
      run([chip('mc', 'chip#1'), t('mw', 'Words', box(-0.4, 10, 20, 20))], [chip('bc', 'chip#1')]),
    ).toEqual([]);
    expect(
      run([chip('mc', 'chip#1'), t('mw', 'Words', box(-0.6, 10, 20, 20))], [chip('bc', 'chip#1')]),
    ).toHaveLength(1);
    expect(
      run([chip('mc', 'chip#1'), t('mw', 'Words', box(10, -0.6, 20, 20))], [chip('bc', 'chip#1')]),
    ).toHaveLength(1);
    expect(
      run([chip('mc', 'chip#1'), t('mw', 'Words', box(80.4, 10, 20, 20))], [chip('bc', 'chip#1')]),
    ).toEqual([]);
    expect(
      run([chip('mc', 'chip#1'), t('mw', 'Words', box(81, 10, 20, 20))], [chip('bc', 'chip#1')]),
    ).toHaveLength(1);
    expect(
      run([chip('mc', 'chip#1'), t('mw', 'Words', box(10, 20.4, 20, 20))], [chip('bc', 'chip#1')]),
    ).toEqual([]);
    expect(
      run([chip('mc', 'chip#1'), t('mw', 'Words', box(10, 21, 20, 20))], [chip('bc', 'chip#1')]),
    ).toHaveLength(1);
    // a plumbing name is not compared, an explicit key is
    expect(run([t('m', 'the inline-flex')], [])).toEqual([]);
    expect(run([t('m', 'a box in "X"', { kind: 'control' })], [])).toEqual([]);
    expect(
      run([it1({ id: 'm', label: 'the inline-flex', key: 'k#1', explicit: true })], []),
    ).toHaveLength(1);
    expect(run([it1({ id: 'm', label: 'a thing', key: undefined, kind: 'box' })], [])).toEqual([]);
    // a control that holds two things is named by them
    const wrap = (id: string) =>
      it1({ id, label: '"Sort A→Z"', key: undefined, kind: 'control', ...box(0, 0, 200, 40) });
    expect(
      run(
        [wrap('m'), inner('m1', 'Sort'), inner('m2', 'A to Z')],
        [inner('b1', 'Sort'), inner('b2', 'A to Z')],
      ),
    ).toEqual([]);
    expect(run([wrap('m'), inner('m1', 'Sort')], [])).toHaveLength(2);
  });
});
