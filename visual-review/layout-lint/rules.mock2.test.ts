import { describe, expect, it } from 'vitest';
import { matchesMock } from './rules.ts';
import type { Item, Screen } from './types.ts';

const font = (over: Partial<NonNullable<Item['font']>> = {}) => ({
  size: 16,
  weight: 400,
  family: 'SF',
  ...over,
});
const style = (over: Partial<NonNullable<Item['style']>> = {}) => ({
  color: 'rgb(255, 255, 255)',
  bg: '',
  border: '',
  radius: 0,
  ...over,
});
const item = (over: Partial<Item> = {}): Item => ({
  id: 'a',
  label: 'Title',
  key: 'k:"Title"',
  kind: 'text',
  box: { x: 10, y: 10, w: 100, h: 20 },
  font: font(),
  style: style(),
  ...over,
});
const scr = (...items: Item[]): Screen => ({ width: 402, height: 300, items });
const one = (over: Partial<Item>, base: Partial<Item> = {}) => {
  const f = matchesMock(scr(item(base)), scr(item({ ...base, ...over })));
  expect(f).toHaveLength(1);
  return f[0];
};

describe('matchesMock: one difference, in words', () => {
  it('place down and up, by how far, past 1px', () => {
    const f = one({ box: { x: 10, y: 20, w: 100, h: 20 } });
    expect(f.title).toBe('Title sits far lower than in the mock');
    expect(f.measured).toBe("10px from the mock's place (limit 1px)");
    expect(f.parts).toEqual([{ dir: 'lower', label: 'Lower', amount: '10px' }]);
    expect(f.drift).toBe('differs');
    expect(f.name).toBe('Title');
    expect(f.rule).toBe('matches-mock');
    expect(f.look).toEqual({ kind: 'text', bold: false });
    expect(f.other).toBe('a');
    expect(one({ box: { x: 10, y: 8.5, w: 100, h: 20 } }).title).toBe(
      'Title sits a little higher than in the mock',
    );
    expect(one({ box: { x: 10, y: 8, w: 100, h: 20 } }).title).toBe(
      'Title sits some way higher than in the mock',
    );
    expect(one({ box: { x: 10, y: 8, w: 100, h: 20 } }).parts).toEqual([
      { dir: 'higher', label: 'Higher', amount: '2px' },
    ]);
    expect(matchesMock(scr(item()), scr(item({ box: { x: 10, y: 11, w: 100, h: 20 } })))).toEqual(
      [],
    );
    expect(
      matchesMock(scr(item()), scr(item({ box: { x: 10, y: 11.1, w: 100, h: 20 } }))),
    ).toHaveLength(1);
  });
  it('place across', () => {
    const f = one({ box: { x: 16, y: 10, w: 100, h: 20 } });
    expect(f.title).toBe('Title sits far further right than in the mock');
    expect(f.measured).toBe("6px across from the mock's place");
    expect(f.parts).toEqual([{ dir: 'right', label: 'Right', amount: '6px' }]);
    const g = one({ box: { x: 7, y: 10, w: 100, h: 20 } });
    expect(g.title).toBe('Title sits some way further left than in the mock');
    expect(g.measured).toBe("-3px across from the mock's place");
    expect(g.parts).toEqual([{ dir: 'left', label: 'Left', amount: '3px' }]);
    expect(matchesMock(scr(item()), scr(item({ box: { x: 11, y: 10, w: 100, h: 20 } })))).toEqual(
      [],
    );
  });
  it('width and height', () => {
    const w = one({ box: { x: 10, y: 10, w: 150, h: 20 } });
    expect(w.title).toBe('Title is about 1.5 times wider than in the mock');
    expect(w.measured).toBe('width 150px, mock 100px');
    expect(w.parts).toEqual([{ dir: 'wider', label: 'Wider', amount: '100 → 150px' }]);
    const n = one({ box: { x: 10, y: 10, w: 50, h: 20 } });
    expect(n.title).toBe('Title is about 2 times narrower than in the mock');
    expect(n.parts).toEqual([{ dir: 'narrower', label: 'Narrower', amount: '100 → 50px' }]);
    const t = one({ box: { x: 10, y: 10, w: 100, h: 30 } });
    expect(t.title).toBe('Title is about 1.5 times taller than in the mock');
    expect(t.measured).toBe('height 30px, mock 20px');
    expect(t.parts).toEqual([{ dir: 'taller', label: 'Taller', amount: '20 → 30px' }]);
    const s = one({ box: { x: 10, y: 10, w: 100, h: 10 } });
    expect(s.title).toBe('Title is about 2 times shorter than in the mock');
    expect(s.parts).toEqual([{ dir: 'shorter', label: 'Shorter', amount: '20 → 10px' }]);
    expect(matchesMock(scr(item()), scr(item({ box: { x: 10, y: 10, w: 101, h: 21 } })))).toEqual(
      [],
    );
  });
  it('text size, weight, font and letter spacing', () => {
    const big = one({ font: font({ size: 20 }) });
    expect(big.title).toBe('The text of Title is a quarter bigger than in the mock');
    expect(big.measured).toBe('20px, mock 16px');
    expect(big.parts).toEqual([{ dir: 'bigger', label: 'Bigger', amount: '16 → 20px' }]);
    expect(one({ font: font({ size: 8 }) }).parts).toEqual([
      { dir: 'smaller', label: 'Smaller', amount: '16 → 8px' },
    ]);
    const bold = one({ font: font({ weight: 700 }) });
    expect(bold.title).toBe('The text of Title is bolder than in the mock');
    expect(bold.measured).toBe('weight 700, mock 400');
    expect(bold.look).toEqual({ kind: 'text', bold: true });
    expect(one({ font: font({ weight: 300 }) }).title).toBe(
      'The text of Title is lighter than in the mock',
    );
    const fam = one({ font: font({ family: 'Mono' }) });
    expect(fam.title).toBe("The font of Title is not the mock's");
    expect(fam.measured).toBe('Mono, mock SF');
    const wide = one({ font: font({ spacing: 1 }) });
    expect(wide.title).toBe('The letters of Title are further apart than in the mock');
    expect(wide.measured).toBe('letter spacing 1px, mock 0px');
    expect(wide.parts).toEqual([{ dir: 'spacing', label: 'Letter spacing', amount: '0 → 1px' }]);
    expect(one({ font: font({ spacing: -1 }) }).title).toBe(
      'The letters of Title are closer together than in the mock',
    );
    expect(matchesMock(scr(item()), scr(item({ font: font({ spacing: 0.1 }) })))).toEqual([]);
    expect(matchesMock(scr(item()), scr(item({ font: font({ spacing: 0.11 }) })))).toHaveLength(1);
    expect(one({ font: font({ spacing: 0.5 }) }, { font: font({ spacing: 1 }) }).measured).toBe(
      'letter spacing 0.5px, mock 1px',
    );
    expect(
      matchesMock(scr(item({ font: undefined })), scr(item({ font: font({ size: 20 }) }))),
    ).toEqual([]);
    expect(
      matchesMock(scr(item({ font: font({ size: 20 }) })), scr(item({ font: undefined }))),
    ).toEqual([]);
  });
  it('icon drawing and colour, and text colour', () => {
    const icon = (over: Partial<Item> = {}) =>
      item({ kind: 'icon', font: undefined, label: 'the icon', shape: 'M0', ...over });
    const f = matchesMock(scr(icon()), scr(icon({ shape: 'M1' })));
    expect(f).toHaveLength(1);
    expect(f[0].title).toBe("the icon is drawn differently from the mock's");
    expect(f[0].measured).toBe("a different icon from the mock's (its shapes differ)");
    expect(f[0].parts).toEqual([{ dir: 'shape', label: 'Drawing', amount: 'a different icon' }]);
    expect(matchesMock(scr(icon({ shape: undefined })), scr(icon({ shape: 'M1' })))).toEqual([]);
    expect(matchesMock(scr(icon({ shape: 'M0' })), scr(icon({ shape: undefined })))).toEqual([]);
    expect(matchesMock(scr(item({ shape: 'M0' })), scr(item({ shape: 'M1' })))).toEqual([]);
    const c = matchesMock(scr(icon()), scr(icon({ style: style({ color: 'rgb(255, 0, 0)' }) })));
    expect(c[0].title).toBe("The colour of the icon is not the mock's");
    expect(c[0].measured).toBe('rgb(255, 0, 0), mock rgb(255, 255, 255)');
    expect(c[0].parts).toEqual([
      { dir: 'color', label: 'Icon colour', amount: '#ffffff → #ff0000' },
    ]);
    const t = one({ style: style({ color: 'rgb(255, 0, 0)' }) });
    expect(t.title).toBe("The text colour of Title is not the mock's");
    expect(t.parts).toEqual([{ dir: 'color', label: 'Text colour', amount: '#ffffff → #ff0000' }]);
    // an icon's colour is not a text colour, and a box with no words has none
    expect(c).toHaveLength(1);
    const box = (color: string) => item({ kind: 'box', font: undefined, style: style({ color }) });
    expect(matchesMock(scr(box('rgb(255,255,255)')), scr(box('rgb(1,2,3)')))).toEqual([]);
    const ctl = (color: string) => item({ kind: 'control', style: style({ color }) });
    expect(matchesMock(scr(ctl('rgb(255,255,255)')), scr(ctl('rgb(1,2,3)')))).toHaveLength(1);
    const ctlNoFont = (color: string) =>
      item({ kind: 'control', font: undefined, style: style({ color }) });
    expect(matchesMock(scr(ctlNoFont('rgb(255,255,255)')), scr(ctlNoFont('rgb(1,2,3)')))).toEqual(
      [],
    );
    expect(
      matchesMock(scr(item({ style: undefined })), scr(item({ style: style({ color: 'red' }) }))),
    ).toEqual([]);
    expect(
      matchesMock(scr(item({ style: style({ color: 'red' }) })), scr(item({ style: undefined }))),
    ).toEqual([]);
  });
  it('background and border', () => {
    const bg = one({ style: style({ bg: 'rgb(255, 0, 0)' }) });
    expect(bg.title).toBe("The background of Title is not the mock's");
    expect(bg.measured).toBe('rgb(255, 0, 0), mock none');
    expect(bg.parts).toEqual([{ dir: 'fill', label: 'Background', amount: 'none → #ff0000' }]);
    expect(
      one({ style: style({ bg: '' }) }, { style: style({ bg: 'rgb(0,0,255)' }) }).measured,
    ).toBe('none, mock rgb(0,0,255)');
    const br = one({ style: style({ border: '2px rgb(255, 0, 0)' }) });
    expect(br.title).toBe("The border of Title is not the mock's");
    expect(br.measured).toBe('2px rgb(255, 0, 0), mock none');
    expect(br.parts).toEqual([{ dir: 'border', label: 'Border', amount: 'none → 2px #ff0000' }]);
    const gone = one(
      { style: style({ border: '' }) },
      { style: style({ border: '1px rgb(0, 0, 255)' }) },
    );
    expect(gone.parts).toEqual([{ dir: 'border', label: 'Border', amount: '1px #0000ff → none' }]);
    expect(gone.measured).toBe('none, mock 1px rgb(0, 0, 255)');
    const wider = one(
      { style: style({ border: '3px rgb(0, 0, 255)' }) },
      { style: style({ border: '1px rgb(0, 0, 255)' }) },
    );
    expect(wider.parts).toEqual([
      { dir: 'border', label: 'Border', amount: '1px #0000ff → 3px #0000ff' },
    ]);
    const recol = one(
      { style: style({ border: '1px rgb(0, 0, 255)' }) },
      { style: style({ border: '1px rgb(0, 0, 200)' }) },
    );
    expect(recol.parts).toHaveLength(1);
    // a colour inside the limit with the same width is the same border
    expect(
      matchesMock(
        scr(item({ style: style({ border: '1px rgb(0, 0, 255)' }) })),
        scr(item({ style: style({ border: '1px rgb(0, 0, 250)' }) })),
      ),
    ).toEqual([]);
    expect(
      matchesMock(
        scr(item({ style: style({ border: '1px rgb(0, 0, 255)' }) })),
        scr(item({ style: style({ border: '1px rgb(0, 0, 248)' }) })),
      ),
    ).toHaveLength(1);
  });
  it('corners: the radius the browser draws, past 1px', () => {
    const r = one({ style: style({ radius: 8 }) });
    expect(r.title).toBe('The corners of Title are rounder than in the mock');
    expect(r.measured).toBe('radius 8px, mock 0px');
    expect(r.parts).toEqual([{ dir: 'rounder', label: 'Rounder', amount: '0 → 8px' }]);
    expect(one({ style: style({ radius: 0 }) }, { style: style({ radius: 8 }) }).parts).toEqual([
      { dir: 'squarer', label: 'Squarer', amount: '8 → 0px' },
    ]);
    // 999 is as round as half the shorter side, 10
    expect(
      matchesMock(
        scr(item({ style: style({ radius: 10 }) })),
        scr(item({ style: style({ radius: 999 }) })),
      ),
    ).toEqual([]);
    expect(
      matchesMock(
        scr(item({ style: style({ radius: 8 }) })),
        scr(item({ style: style({ radius: 9 }) })),
      ),
    ).toEqual([]);
    expect(
      matchesMock(
        scr(item({ style: style({ radius: 8 }) })),
        scr(item({ style: style({ radius: 9.1 }) })),
      ),
    ).toHaveLength(1);
    // the width limits the drawn radius too
    const narrow = (radius: number) =>
      item({ box: { x: 10, y: 10, w: 6, h: 40 }, style: style({ radius }) });
    expect(matchesMock(scr(narrow(3)), scr(narrow(30)))).toEqual([]);
    expect(
      matchesMock(scr(item({ style: undefined })), scr(item({ style: style({ radius: 8 }) }))),
    ).toEqual([]);
  });
  it('says every way one item differs on one line, with the numbers joined', () => {
    const f = one({ box: { x: 10, y: 20, w: 150, h: 20 }, font: font({ weight: 700 }) });
    expect(f.title).toBe(
      'Title differs from the mock: sits far lower, is about 1.5 times wider, its text is bolder',
    );
    expect(f.measured).toBe(
      "10px from the mock's place (limit 1px); width 150px, mock 100px; weight 700, mock 400",
    );
    expect(f.parts).toEqual([
      { dir: 'lower', label: 'Lower', amount: '10px' },
      { dir: 'wider', label: 'Wider', amount: '100 → 150px' },
      { dir: 'bolder', label: 'Bolder', amount: '400 → 700' },
    ]);
    const g = one({
      box: { x: 20, y: 10, w: 100, h: 30 },
      font: font({ size: 8, family: 'M', spacing: 2 }),
      style: style({ color: 'rgb(0,0,0)', bg: 'rgb(9,9,9)', border: '1px rgb(0,0,0)', radius: 9 }),
    });
    expect(g.title).toBe(
      'Title differs from the mock: sits far further right, is about 1.5 times taller, its text is about 2 times smaller, its font differs, its letters are further apart, its text colour differs, its background differs, its border differs, its corners are rounder',
    );
    expect(g.parts?.map((p) => p.dir)).toEqual([
      'right',
      'taller',
      'smaller',
      'font',
      'spacing',
      'color',
      'fill',
      'border',
      'rounder',
    ]);
  });
  it('carries the area and a bold look of a heavy weight, from 600', () => {
    expect(one({ area: ['Menu'], font: font({ size: 20, weight: 600 }) }, {}).area).toEqual([
      'Menu',
    ]);
    expect(
      one({ font: font({ size: 20, weight: 600 }) }, { font: font({ weight: 600 }) }).look,
    ).toEqual({ kind: 'text', bold: true });
    expect(
      one({ font: font({ size: 20, weight: 599 }) }, { font: font({ weight: 599 }) }).look,
    ).toEqual({ kind: 'text', bold: false });
    const noFont = one(
      { box: { x: 10, y: 20, w: 100, h: 20 }, font: undefined },
      { font: undefined },
    );
    expect(noFont.look).toEqual({ kind: 'text', bold: false });
  });
});

describe('matchesMock: place against the piece above', () => {
  const at = (
    id: string,
    key: string,
    x: number,
    y: number,
    w = 100,
    h = 20,
    over: Partial<Item> = {},
  ) => item({ id, key: `k:"${key}"`, label: key, box: { x, y, w, h }, ...over });
  it('judges the gap to the piece above, as the mock has it, and says which', () => {
    const mock = scr(at('m1', 'A', 0, 0), at('m2', 'B', 0, 25));
    const build = scr(at('b1', 'A', 0, 0), at('b2', 'B', 0, 40));
    const f = matchesMock(mock, build);
    expect(f).toHaveLength(1);
    expect(f[0].item).toBe('b2');
    expect(f[0].measured).toBe("15px from the mock's place below A (limit 1px)");
    // the whole stack shifted down by 30: only the first moved by itself
    const shifted = matchesMock(
      scr(at('m1', 'A', 0, 0), at('m2', 'B', 0, 25)),
      scr(at('b1', 'A', 0, 30), at('b2', 'B', 0, 55)),
    );
    expect(shifted.map((x) => x.item)).toEqual(['b1']);
  });
  it('takes the nearest piece above that shares columns, in the page the same way, within the 1px', () => {
    const base = (over: Partial<Item>) =>
      matchesMock(
        scr(at('m1', 'A', 0, 0), at('m2', 'B', 0, 25)),
        scr(at('b1', 'A', 0, 0), at('b2', 'B', 0, 40, 100, 20, over)),
      );
    expect(base({})[0].measured).toContain('below A');
    // a piece that is above by pinning is not above
    const pinned = matchesMock(
      scr(at('m1', 'A', 0, 0, 100, 20, { pinned: 'top' }), at('m2', 'B', 0, 25)),
      scr(at('b1', 'A', 0, 0, 100, 20, { pinned: 'top' }), at('b2', 'B', 0, 40)),
    );
    expect(pinned[0].measured).toBe("15px from the mock's place (limit 1px)");
    // side by side does not count as above
    const beside = matchesMock(
      scr(at('m1', 'A', 200, 0), at('m2', 'B', 0, 25)),
      scr(at('b1', 'A', 200, 0), at('b2', 'B', 0, 40)),
    );
    expect(beside[0].measured).toBe("15px from the mock's place (limit 1px)");
    // the nearest one above wins
    const three = matchesMock(
      scr(at('m0', 'Z', 0, 0), at('m1', 'A', 0, 25), at('m2', 'B', 0, 50)),
      scr(at('b0', 'Z', 0, 0), at('b1', 'A', 0, 25), at('b2', 'B', 0, 70)),
    );
    expect(three[0].measured).toBe("20px from the mock's place below A (limit 1px)");
    // one that overlaps by 1px still counts as above
    const touching = matchesMock(
      scr(at('m1', 'A', 0, 0, 100, 26), at('m2', 'B', 0, 25)),
      scr(at('b1', 'A', 0, 0, 100, 26), at('b2', 'B', 0, 40)),
    );
    expect(touching[0].measured).toContain('below A');
    const overlap = matchesMock(
      scr(at('m1', 'A', 0, 0, 100, 27), at('m2', 'B', 0, 25)),
      scr(at('b1', 'A', 0, 0, 100, 27), at('b2', 'B', 0, 40)),
    );
    expect(overlap[0].measured).toBe("15px from the mock's place (limit 1px)");
  });
  it('compares the words of a control with a switch by the words alone', () => {
    const tb = { x: 10, y: 10, w: 100, h: 20 };
    const wordsOnly = item({ box: { x: 10, y: 10, w: 100, h: 20 } });
    const withSwitch = item({ kind: 'text', box: { x: 10, y: 10, w: 160, h: 20 }, textBox: tb });
    expect(matchesMock(scr(wordsOnly), scr(withSwitch))).toEqual([]);
    expect(matchesMock(scr(withSwitch), scr(wordsOnly))).toEqual([]);
    expect(
      matchesMock(scr(wordsOnly), scr({ ...withSwitch, textBox: { ...tb, w: 160 } })),
    ).toHaveLength(1);
  });
});

describe('matchesMock: the screens it compares', () => {
  const t = (id: string, key: string, over: Partial<Item> = {}) =>
    item({ id, key: `k:"${key}"`, label: key, ...over });
  it('leaves out what is mostly hidden, and its pair in the other screen', () => {
    expect(
      matchesMock(
        scr(t('m', 'A', { buried: 3 })),
        scr(t('b', 'A', { box: { x: 60, y: 10, w: 100, h: 20 } })),
        true,
      ),
    ).toEqual([]);
    expect(
      matchesMock(
        scr(t('m', 'A')),
        scr(t('b', 'A', { buried: 4, box: { x: 60, y: 10, w: 100, h: 20 } })),
        true,
      ),
    ).toEqual([]);
    expect(
      matchesMock(
        scr(t('m', 'A')),
        scr(t('b', 'A', { buried: 2, box: { x: 60, y: 10, w: 100, h: 20 } })),
        true,
      ),
    ).toHaveLength(1);
  });
  it('judges only the page marked under review, and only inside the feature regions', () => {
    const marked = (i: Item, inTop: boolean) => ({ ...scr({ ...i, inTop }), marked: true });
    expect(
      matchesMock(
        marked(t('m', 'A'), false),
        marked(t('b', 'A', { box: { x: 60, y: 10, w: 100, h: 20 } }), false),
        true,
      ),
    ).toEqual([]);
    expect(
      matchesMock(
        marked(t('m', 'A'), true),
        marked(t('b', 'A', { box: { x: 60, y: 10, w: 100, h: 20 } }), true),
        true,
      ),
    ).toHaveLength(1);
    const f = (i: Item) => ({
      ...scr(i),
      features: [{ name: 'f', box: { x: 0, y: 0, w: 20, h: 20 } }],
    });
    expect(
      matchesMock(
        f(t('m', 'A', { box: { x: 200, y: 200, w: 10, h: 10 } })),
        f(t('b', 'A', { box: { x: 250, y: 200, w: 10, h: 10 } })),
        true,
      ),
    ).toEqual([]);
  });
  it('pairs a button the build names by one word with the mock control holding two texts', () => {
    const mockCtl = t('mc', 'PlayersAny', {
      kind: 'control',
      key: 'span:"PlayersAny"',
      label: '"PlayersAny"',
      box: { x: 0, y: 0, w: 200, h: 40 },
    });
    const mockText = t('mt', 'Players', {
      kind: 'text',
      key: 'span:"Players"',
      label: '"Players"',
      box: { x: 10, y: 10, w: 60, h: 20 },
    });
    const buildBtn = t('bb', 'Players', {
      kind: 'control',
      key: 'button:"Players"',
      label: '"Players"',
      box: { x: 0, y: 0, w: 200, h: 40 },
    });
    const buildText = t('bt', 'Players', {
      kind: 'text',
      key: 'x:"Players"',
      label: '"Players"',
      box: { x: 10, y: 10, w: 60, h: 20 },
    });
    expect(matchesMock(scr(mockCtl, mockText), scr(buildBtn, buildText), true)).toEqual([]);
  });
});
