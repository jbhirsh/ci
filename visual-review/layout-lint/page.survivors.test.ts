import { describe, expect, it } from 'vitest';
import { areaDiffers, failHtml, groupOf, labelOf, pageHtml, platformOf } from './page.ts';
import { listNames, nested, unitsOf } from './page-units.ts';
import { failedText } from './page-failed.ts';
import type { PageState } from './page.ts';
import type { Unit } from './page-units.ts';
import type { UnitItem, UnitPart } from './page-failed.ts';
import type { Row } from './report.ts';
import type { Check } from './rules.ts';
import type { Namer, Side } from './names.ts';
import type { Dir } from './types.ts';
import type { Json } from '../../lib/test-json.ts';

const base: Row = { n: 1, mark: 'fix', kind: 'differs', title: 'T', detail: 'D' };
const at = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
const row = (n: number, more: Partial<Row> = {}): Row => ({ ...base, n, name: `r${n}`, ...more });
type Data = { states: (Json & { units: Unit[]; label: string; platform: string })[] };
const dataOf = (h: string) => JSON.parse(/id="data">([\s\S]*?)<\/script>/.exec(h)?.[1] ?? '{}') as Data;

/** A namer that records which side each question was asked about. */
function stubNamer(more: Partial<Namer> = {}) {
  const asked: { what: string; id: string; side: Side }[] = [];
  const namer: Namer = {
    place: (id, side) => (asked.push({ what: 'place', id, side }), `place-${id}`),
    piece: (id, side) => (asked.push({ what: 'piece', id, side }), `piece-${id}`),
    title: (id, side) => (asked.push({ what: 'title', id, side }), `title-${id}`),
    outside: () => false,
    marked: false,
    ...more,
  };
  return { namer, asked };
}

describe('listNames: how many names a title keeps', () => {
  it('keeps one name and two short names whole, with no "others"', () => {
    expect(listNames(['a'])).toBe('a');
    expect(listNames(['a', 'b', 'a'])).toBe('a, b');
  });

  it('keeps two names that join to exactly 60 characters, and cuts them to one at 61', () => {
    const a = 'a'.repeat(29);
    expect(listNames([a, 'b'.repeat(29)])).toBe(`${a}, ${'b'.repeat(29)}`);
    expect(listNames([a, 'b'.repeat(30)])).toBe(`${a} and 1 other`);
    expect(listNames([a, 'b'.repeat(29), 'c'])).toBe(`${a}, ${'b'.repeat(29)} and 1 other`);
  });

  it('counts the names after the first two, judging only those two by length', () => {
    expect(listNames(['a', 'b', 'c'.repeat(80)])).toBe('a, b and 1 other');
    expect(listNames(['a', 'b', 'c', 'd'])).toBe('a, b and 2 others');
  });
});

describe('unitsOf: names of pieces as a person says them', () => {
  const nameOf = (name: string) => unitsOf('s', [row(1, { name })])[0].items[0].name;

  it('rewrites an icon name only when it is the whole name', () => {
    expect(nameOf('the icon in "Sort"')).toBe('Sort icon');
    expect(nameOf('x the icon in "Sort"')).toBe('x the icon in "Sort"');
    expect(nameOf('the icon in "Sort" tail')).toBe('the icon in "Sort" tail');
    expect(nameOf('an icon')).toBe('icon');
    expect(nameOf('"Save"')).toBe('Save');
  });

  it('counts "N more icons" and keeps the sentence when more follows', () => {
    expect(nameOf('3 more the icon')).toBe('3 more icons');
    expect(nameOf('12 more the icon')).toBe('12 more icons');
    expect(nameOf('3 more the icon x')).toBe('3 more the icon x');
    expect(nameOf('x 3 more the icon')).toBe('x 3 more the icon');
  });

  it('names pieces of a screen by the namer, except counts the finding already worded', () => {
    const { namer } = stubNamer();
    const name = (n: string) =>
      unitsOf('s', [row(1, { name: n, item: 'a' })], undefined, undefined, namer)[0].items[0].name;
    expect(name('Save')).toBe('piece-a');
    expect(name('5 more buttons')).toBe('5 more buttons');
    expect(name('12 more buttons')).toBe('12 more buttons');
    expect(name('x 5 more y')).toBe('piece-a');
    expect(name('2 of 3 the icon')).toBe('2 of 3 icons');
    expect(name('2 of 12 the icon')).toBe('2 of 12 icons');
    expect(name('12 of 30 the icon')).toBe('12 of 30 icons');
    expect(name('2 of 3 the icon x')).toBe('piece-a');
    expect(name('x 2 of 3 the icon')).toBe('piece-a');
    expect(name('a of 3 the icon')).toBe('piece-a');
    expect(name('2 of a the icon')).toBe('piece-a');
  });

  it('says a card’s items’ ids, and the group they sit in, from the page', () => {
    const units = unitsOf('s', [row(1, { item: 'x' }), row(2)]);
    expect(units[0].items[0].id).toBe('x');
    expect(units[1].items[0]).not.toHaveProperty('id');
  });
});

describe('unitsOf: group titles', () => {
  it('names no place when a later row has none', () => {
    const rows = [row(1, { group: 1, area: ['Page'] }), row(2, { group: 1 })];
    expect(unitsOf('s', rows)[0].title).toBe('r1, r2');
  });

  it('keeps one row per kind and number: a slip, or a row with no number, is a group of its own', () => {
    const rows = [
      row(1, { group: 1, kind: 'slip', title: 'A' }),
      row(2, { group: 1, kind: 'slip', title: 'B' }),
      row(3),
      row(4),
    ];
    expect(unitsOf('s', rows)).toHaveLength(4);
  });
});

describe('unitsOf: which rows become cards', () => {
  it('shows only the rows to fix', () => {
    const rows = [
      row(1),
      row(2, { mark: 'warning' }),
      row(3, { mark: 'deliberate' }),
      row(4, { mark: 'matched', kind: 'matched' }),
      row(5, { mark: 'fix', kind: 'matched' }),
    ];
    expect(unitsOf('s', rows).map((u) => u.title)).toEqual(['r1']);
  });

  it('drops a piece that sits outside every component under review', () => {
    const { namer } = stubNamer({ outside: (id) => id === 'out' });
    const rows = [row(1, { item: 'out' }), row(2, { item: 'in' })];
    expect(unitsOf('s', rows, undefined, undefined, namer).map((u) => u.items[0].name)).toEqual(['piece-in']);
  });

  it('keeps a row with no piece of the screen as a card of its own', () => {
    const { namer } = stubNamer();
    const rows = [row(1, { group: 1 }), row(2, { group: 1 })];
    expect(unitsOf('s', rows, undefined, undefined, namer)).toHaveLength(2);
    const lone = [row(1, { kind: 'missing' }), row(2, { kind: 'extra' })];
    expect(unitsOf('s', lone, undefined, undefined, namer)).toHaveLength(2);
  });
});

describe('unitsOf: a slip is worded as the page names its piece', () => {
  const host = row(1, { buildAt: at(0, 0, 200, 100), name: 'host' });
  const labelOfSlip = (title: string, piece: string) => {
    const { namer } = stubNamer({ piece: () => piece });
    const slip = row(2, { kind: 'slip', title, item: 's', buildAt: at(10, 10, 20, 20) });
    const [u] = unitsOf('s', [host, slip], undefined, undefined, namer);
    return u.items[0].parts.at(-1)?.label;
  };

  it('puts the piece’s name where the lint quoted it, dropping drawn marks from other names', () => {
    expect(labelOfSlip('"Filters✕" is 3px off', 'Filters')).toBe('Filters is 3px off');
    expect(labelOfSlip('"Filters ✕" is 3px off', 'Filters')).toBe('Filters is 3px off');
    expect(labelOfSlip('"A" and "Sort ▲" differ', 'P')).toBe('P and "Sort" differ');
    expect(labelOfSlip('"▲" is off', 'sort arrow')).toBe('sort arrow is off');
    expect(labelOfSlip('"✕" and "▲" are off', 'Z')).toBe('Z and "▲" are off');
  });

  it('names an icon or a box by its piece', () => {
    expect(labelOfSlip('an icon is blurry', 'icon in Sort')).toBe('the icon in Sort is blurry');
    expect(labelOfSlip('an icon is blurry', 'Sort')).toBe('Sort is blurry');
    expect(labelOfSlip('the icon in "Sort A→Z" is off', 'icon in Sort')).toBe('the icon in Sort is off');
    expect(labelOfSlip('a box in "Sort A→Z" is off', 'box in Sort')).toBe('box in Sort is off');
    expect(labelOfSlip('In the mock: an icon is off', 'icon in Sort')).toBe('In the mock: the icon in Sort is off');
    expect(labelOfSlip('"Sort" is off', 'icon in Sort')).toBe('icon in Sort is off');
    expect(labelOfSlip('"A" and an icon are off', 'icon in Sort')).toBe('icon in Sort and an icon are off');
  });

  it('changes nothing when the quoted name is not at the start, or no space follows it', () => {
    expect(labelOfSlip('Gap above "Filters" is 4px', 'X')).toBe('Gap above "Filters" is 4px');
    expect(labelOfSlip('Gap above an icon is 4px', 'X')).toBe('Gap above an icon is 4px');
    expect(labelOfSlip('Gap above the icon in "A" is 4px', 'X')).toBe('Gap above the icon in "A" is 4px');
    expect(labelOfSlip('Gap above a box in "A" is 4px', 'X')).toBe('Gap above a box in "A" is 4px');
    expect(labelOfSlip('"Filters"is off', 'X')).toBe('"Filters"is off');
    expect(labelOfSlip('a box in "A"x is off', 'X')).toBe('a box in "A"x is off');
    expect(labelOfSlip('the icon in "A"x is off', 'X')).toBe('the icon in "A"x is off');
  });

  it('does not reword a difference that is not a slip, or a slip with no piece on the screen', () => {
    const { namer } = stubNamer();
    const diff = row(2, { title: '"Filters✕" is off', item: 'd', name: undefined });
    const [u] = unitsOf('s', [diff], undefined, undefined, namer);
    expect(u.items[0].parts[0].label).toBe('"Filters✕" is off');
    const slip = row(3, { kind: 'slip', title: '"Filters✕" is off', name: undefined });
    expect(unitsOf('s', [slip], undefined, undefined, namer)[0].title).toBe('"Filters✕" is off');
  });
});

describe('unitsOf: which picture a row is read on', () => {
  const sidesOf = (r: Row) => {
    const { namer, asked } = stubNamer();
    unitsOf('s', [{ ...r, item: 'x' }], undefined, undefined, namer);
    return asked.filter((a) => a.id === 'x').map((a) => a.side);
  };

  it('reads a missing piece, and a slip "In the mock", on the mock', () => {
    expect(new Set(sidesOf(row(1, { kind: 'missing' })))).toEqual(new Set(['mock']));
    expect(new Set(sidesOf(row(1, { kind: 'slip', title: 'In the mock: x' })))).toEqual(new Set(['mock']));
  });

  it('reads the rest on the build', () => {
    expect(new Set(sidesOf(row(1, { kind: 'differs' })))).toEqual(new Set(['build']));
    expect(new Set(sidesOf(row(1, { kind: 'extra' })))).toEqual(new Set(['build']));
    expect(new Set(sidesOf(row(1, { kind: 'slip', title: 'x In the mock: ' })))).toEqual(new Set(['build']));
    expect(new Set(sidesOf(row(1, { kind: 'slip', title: 'In the build: x' })))).toEqual(new Set(['build']));
  });
});

describe('unitsOf: a card’s title', () => {
  const run = (rows: Row[], namer: Namer, containerOf?: (i: string) => string | undefined) =>
    unitsOf('s', rows, undefined, containerOf, namer);

  it('is the namer’s title for one piece, and the place for several', () => {
    const { namer } = stubNamer({ place: () => 'P' });
    expect(run([row(1, { item: 'a' })], namer)[0].title).toBe('title-a');
    expect(run([row(1, { item: 'a' }), row(2, { item: 'b' })], namer)[0].title).toBe('P');
  });

  it('is the place alone on a screen whose components are marked', () => {
    const { namer } = stubNamer({ place: () => 'P', marked: true });
    expect(run([row(1, { item: 'a' })], namer)[0].title).toBe('P');
  });

  it('adds no nesting on a marked screen, and nests otherwise', () => {
    const rows = [row(1, { item: 'a', kind: 'differs' }), row(2, { item: 'b', kind: 'extra' })];
    const up = (id: string) => (id === 'a' ? 'b' : undefined);
    const free = stubNamer({ place: (id) => `place-${id}`, title: (id) => `T${id}` }).namer;
    expect(run(rows, free, up).map((u) => [u.title, u.depth])).toEqual([
      ['Tb', 0],
      ['Ta', 1],
    ]);
    const marked = stubNamer({ place: (id) => `place-${id}`, marked: true }).namer;
    expect(run(rows, marked, up).map((u) => u.depth)).toEqual([undefined, undefined]);
    expect(unitsOf('s', rows, undefined, up).map((u) => u.depth)).toEqual([0, 1]);
  });

  it('puts what is in a bare place after it, and only the three bare places', () => {
    const titled = (title: string) =>
      run([row(1, { item: 'a', name: 'Quick' })], stubNamer({ title: () => title, piece: () => 'Quick' }).namer)[0]
        .title;
    expect(titled('Top of the screen')).toBe('Top of the screen: Quick');
    expect(titled('Middle of the screen')).toBe('Middle of the screen: Quick');
    expect(titled('Bottom of the screen')).toBe('Bottom of the screen: Quick');
    expect(titled('The screen')).toBe('The screen: Quick');
    expect(titled('Top of the screen!')).toBe('Top of the screen!');
    expect(titled('xTop of the screen')).toBe('xTop of the screen');
    expect(titled('The screen!')).toBe('The screen!');
    expect(titled('xThe screen')).toBe('xThe screen');
  });

  it('tells two cards with one title apart by their first pieces, unless the title says them', () => {
    const named = (a: string, b: string, title: string) => {
      const { namer } = stubNamer({
        title: () => title,
        place: (id) => id,
        piece: (id) => (id === 'a' ? a : b),
      });
      return run([row(1, { item: 'a', name: a }), row(2, { item: 'b', name: b })], namer).map((u) => u.title);
    };
    expect(named('Quick', 'Slow', 'Chip')).toEqual(['Chip (Quick)', 'Chip (Slow)']);
    expect(named('quick', 'quickly', 'Quick chips')).toEqual(['Quick chips', 'Quick chips (quickly)']);
    expect(named('Quick', 'quick', 'Quick chips')).toEqual(['Quick chips (1 of 2)', 'Quick chips (2 of 2)']);
    expect(named('Same', 'Same', 'Chip')).toEqual(['Chip (Same) (1 of 2)', 'Chip (Same) (2 of 2)']);
  });
});

describe('unitsOf: pieces of one name in a card', () => {
  const item = (name: string, build?: ReturnType<typeof at>, more: Partial<UnitItem> = {}) => ({
    name,
    ...(build ? { build } : {}),
    ...more,
  });
  const named = (...items: { name: string; build?: ReturnType<typeof at>; kind?: string }[]) => {
    const rows = items.map((it, i) =>
      row(i + 1, {
        name: it.name,
        buildAt: it.build,
        look: it.kind ? { kind: it.kind as 'text', bold: false } : undefined,
      }),
    );
    return unitsOf(
      's',
      rows.map((r) => ({ ...r, group: 1 })),
    )[0].items.map((i) => i.name);
  };

  it('tells them apart by the piece before them, reading down when they stand in a column', () => {
    expect(named(item('A', at(0, 0, 10, 10)), item('B', at(0, 50, 10, 10)), item('A', at(0, 100, 10, 10)))).toEqual([
      'A (top)',
      'B',
      'A (below B)',
    ]);
  });

  it('reads across when they stand in a line, and when the spreads are equal', () => {
    expect(named(item('A', at(0, 0, 10, 10)), item('B', at(50, 0, 10, 10)), item('A', at(100, 0, 10, 10)))).toEqual([
      'A (left)',
      'B',
      'A (right of B)',
    ]);
    expect(named(item('A', at(0, 0, 10, 10)), item('A', at(40, 40, 10, 10)))).toEqual(
      ['A (left)', 'A (left)'].map((n, i) => `A (${i + 1} of 2)`),
    );
  });

  it('judges the direction by the spread, not by sum of the extremes', () => {
    // x spread 10, y spread 25: a column. (max + min would read 30 against 25: a line)
    expect(named(item('A', at(10, 0, 5, 5)), item('B', at(0, 10, 5, 5)), item('A', at(20, 25, 5, 5)))).toEqual([
      'A (top)',
      'B',
      'A (below B)',
    ]);
  });

  it('takes the nearest piece before them', () => {
    expect(
      named(
        item('B', at(0, 10, 10, 10)),
        item('C', at(0, 50, 10, 10)),
        item('A', at(0, 100, 10, 10)),
        item('A', at(0, 200, 10, 10)),
      ),
    ).toEqual(['B', 'C', 'A (below C)', 'A (below C)'].map((n, i) => (i > 1 ? `A (${i - 1} of 2)` : n)));
  });

  it('does not count a piece that stands where they stand as before them', () => {
    expect(named(item('A', at(0, 0, 10, 10)), item('B', at(0, 0, 10, 10)), item('A', at(0, 100, 10, 10)))).toEqual(
      ['A (top)', 'B', 'A (below B)'].map((n) => (n.startsWith('A (top)') ? 'A (top)' : n)),
    );
  });

  it('numbers a piece with no place by its rank, boxed pieces after it', () => {
    expect(named(item('A', at(0, 100, 10, 10)), item('A'))).toEqual(['A (top)', 'A (1 of 2)']);
  });

  it('tells a button from its text by what each is, when each says another kind', () => {
    expect(
      named(
        { name: 'Save', build: at(0, 0, 10, 10), kind: 'control' },
        { name: 'Save', build: at(0, 0, 8, 8), kind: 'text' },
      ),
    ).toEqual(['Save (button)', 'Save (text)']);
    expect(
      named(
        { name: 'Save', build: at(0, 0, 10, 10), kind: 'icon' },
        { name: 'Save', build: at(0, 20, 10, 10), kind: 'image' },
        { name: 'Save', build: at(0, 40, 10, 10), kind: 'box' },
      ),
    ).toEqual(['Save (icon)', 'Save (picture)', 'Save (box)']);
  });

  it('tells by place when the kinds repeat, or one has none', () => {
    expect(
      named(
        { name: 'Save', build: at(0, 0, 10, 10), kind: 'control' },
        { name: 'Save', build: at(0, 30, 10, 10), kind: 'control' },
      ),
    ).toEqual(['Save (top)', 'Save (top)'].map((_, i) => `Save (${i + 1} of 2)`));
    expect(
      named({ name: 'Save', build: at(0, 0, 10, 10), kind: 'control' }, { name: 'Save', build: at(0, 30, 10, 10) }),
    ).toEqual(['Save (1 of 2)', 'Save (2 of 2)']);
    expect(named({ name: 'Save', build: at(0, 0, 10, 10) }, { name: 'Save', build: at(0, 30, 10, 10) })).toEqual([
      'Save (1 of 2)',
      'Save (2 of 2)',
    ]);
  });

  it('reads the build’s place, and the mock’s only when the build has none', () => {
    const rows = [
      row(1, { name: 'A', buildAt: at(0, 0, 10, 10), mockAt: at(0, 100, 10, 10), group: 1 }),
      row(2, { name: 'B', buildAt: at(0, 50, 10, 10), mockAt: at(0, 50, 10, 10), group: 1 }),
      row(3, { name: 'A', buildAt: at(0, 100, 10, 10), mockAt: at(0, 0, 10, 10), group: 1 }),
    ];
    expect(unitsOf('s', rows)[0].items.map((i) => i.name)).toEqual(['A (top)', 'B', 'A (below B)']);
  });
});

describe('nested: loops and ties', () => {
  const unit = (title: string, ...ids: string[]) => ({
    title,
    items: ids.map((id) => ({ id, name: id, parts: [] as UnitPart[] })),
  });

  it('stops at a container that holds itself in a loop', () => {
    const up: Record<string, string> = { p: 'q', q: 'p' };
    const out = nested([unit('U', 'p')], (id) => up[id]);
    expect(out.map((u) => u.depth)).toEqual([0]);
  });

  it('takes the first of two groups held at the same depth, and the nearer of two held at different ones', () => {
    const up: Record<string, string> = { a: 'x', b: 'y', c: 'm', m: 'y' };
    const tie = nested([unit('U', 'a', 'b'), unit('X', 'x'), unit('Y', 'y')], (id) => up[id]);
    expect(tie.find((u) => u.title === 'U')?.parent).toBe('X');
    const near = nested([unit('U', 'c'), unit('Y', 'y'), unit('M', 'm')], (id) => up[id]);
    expect(near.find((u) => u.title === 'U')?.parent).toBe('M');
    expect(near.find((u) => u.title === 'M')?.parent).toBe('Y');
  });

  it('is no child of the group its own items hold it by', () => {
    const up: Record<string, string> = { a: 'b' };
    const out = nested([unit('U', 'a', 'b')], (id) => up[id]);
    expect(out[0]).not.toHaveProperty('parent');
    expect(out[0].depth).toBe(0);
  });

  it('skips containers no group holds, on the way up', () => {
    const up: Record<string, string> = { a: 'gap', gap: 'x' };
    const out = nested([unit('U', 'a'), unit('X', 'x')], (id) => up[id]);
    expect(out.map((u) => [u.title, u.depth, u.parent])).toEqual([
      ['X', 0, undefined],
      ['U', 1, 'X'],
    ]);
  });

  it('cuts a loop of groups it is not part of, and says each parent', () => {
    const up: Record<string, string> = { a: 'b', b: 'c', c: 'b' };
    const out = nested([unit('A', 'a'), unit('B', 'b'), unit('C', 'c')], (id) => up[id]);
    expect(out.map((u) => [u.title, u.depth, u.parent])).toEqual([
      ['A', 0, undefined],
      ['B', 0, undefined],
      ['C', 1, 'B'],
    ]);
  });
});

describe('failedText: places and pieces', () => {
  const part = (label: string, amount = '', dir: Dir | 'box' = 'box', whole?: boolean) =>
    ({ dir, label, amount, key: '', check: 'c', ...(whole ? { whole } : {}) }) as UnitPart;
  const fail = (label: string, piece: string, where?: string, amount?: string, dir?: Dir) => ({
    part: part(label, amount, dir),
    piece,
    where,
  });
  const whole = (label: string, piece: string, where?: string) => ({
    part: part(label, '', 'box', true),
    piece,
    where,
  });

  it('names a place once when one of its pieces is not the place itself', () => {
    expect(
      failedText([
        fail('Missing from the build', 'Toolbar', 'Toolbar'),
        fail('Missing from the build', 'Save', 'Toolbar'),
      ]),
    ).toBe('Missing from the build (2)\n@ Toolbar\n- Toolbar\n- Save');
    expect(
      failedText([
        fail('Missing from the build', 'Toolbar', 'Toolbar'),
        fail('Missing from the build', 'Toolbar', 'Toolbar'),
      ]),
    ).toBe('Missing from the build (2)\n- Toolbar\n- Toolbar');
  });

  it('writes a lone missing piece with no place as its name alone', () => {
    expect(failedText([fail('Missing from the build', 'Save')])).toBe('Missing from the build: Save');
    expect(failedText([fail('Not in the mock', 'Save', 'Save')])).toBe('Extra in the build: Save');
    expect(failedText([fail('Not in the mock', 'Save', 'Bar')])).toBe('Extra in the build: Save (Bar)');
  });

  it('says a move in words only for a move with a length', () => {
    const one = (amount: string, dir: Dir | 'box', w?: boolean) =>
      failedText([{ part: part('Lbl', amount, dir, w), piece: 'P' }]);
    expect(one('5px', 'lower')).toBe('P: sits 5px lower than in the mock');
    expect(one('5.5px', 'left')).toBe('P: sits 5.5px further left than in the mock');
    expect(one('5px', 'box')).toBe('P: Lbl (5px)');
    expect(one('5px', 'lower', true)).toBe('Lbl (5px)');
    expect(one('x5px', 'lower')).toBe('P: Lbl (x5px)');
    expect(one('5px more', 'lower')).toBe('P: Lbl (5px more)');
    expect(one('', 'lower')).toBe('P: Lbl');
  });

  it('says a difference of the mock alone as "In the mock", and one of both once', () => {
    expect(failedText([fail('In the mock: gap', 'P', undefined, '3px')])).toBe('P: In the mock: gap (3px)');
    expect(failedText([fail('In the mock: gap', 'P'), fail('gap', 'P')])).toBe('P: gap (in the mock and the build)');
    expect(failedText([fail('gap', 'P'), fail('gap', 'P')])).toBe('P: gap');
  });

  it('lists whole sentences as bullets, and a piece with several lines once', () => {
    expect(failedText([whole('One', 'P'), whole('Two', 'Q')])).toBe('2 differences\n- One\n- Two');
    expect(failedText([fail('a', 'P', 'W'), fail('b', 'P', 'W'), fail('c', 'Q', 'W'), fail('d', 'P', 'V')])).toBe(
      '4 differences\n@ W\n> P\n- a\n- b\n- Q: c\n@ V\n- P: d',
    );
    expect(failedText([fail('a', 'P', 'W'), fail('b', 'P', 'W'), whole('c', 'P', 'W')])).toBe(
      '3 differences\n@ W\n> P\n- a\n- b\n- c',
    );
  });

  it('does not name a place that all its pieces are', () => {
    expect(failedText([fail('a', 'W', 'W'), fail('b', 'W', 'W')])).toBe('2 differences\n> W\n- a\n- b');
  });
});

describe('failHtml: headers, bullets and folds', () => {
  it('reads a count only at the end of a header line', () => {
    expect(failHtml('Missing from the build (3) tail')).toBe('<span class="fl">Missing from the build (3) tail</span>');
    expect(failHtml('Missing (12)\n- a')).toContain('Missing (12)');
    expect(failHtml('Missing (12)\n- a')).toContain('<summary>Missing (12)</summary>');
    expect(failHtml('See 3 differences')).toBe('<span class="fl">See 3 differences</span>');
    expect(failHtml('3 differences left')).toBe('<span class="fl">3 differences left</span>');
    expect(failHtml('12 differences\n- a')).toContain('12 differences');
    expect(failHtml('12 differences\n- a')).not.toContain('(12)');
  });

  it('starts a block at a line that is not a bullet, even when it holds a dash', () => {
    const h = failHtml('Header (2)\n- x\nfoo - bar');
    expect(h).toBe('<span class="fl">Header (2)</span><span class="fl fb">• x</span><span class="fl">foo - bar</span>');
  });

  it('starts with a bullet line as a block of its own', () => {
    expect(failHtml('- x')).toBe('<span class="fl fb">• x</span>');
  });

  it('folds more than eight, not eight, and never folds a header with nothing under it', () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `- p${i}`).join('\n');
    expect(failHtml(`H (8)\n${lines(8)}`)).not.toContain('<details');
    expect(failHtml(`H (9)\n${lines(9)}`)).toContain('<details class="fold"><summary>H (9)</summary>');
    expect(failHtml('H (12)')).toBe('<span class="fl">H (12)</span>');
  });
});

describe('the checks that ran, by rule', () => {
  const steps = ['place', 'size', 'text', 'look'];
  const mock: Check = { label: 'Matches the mock', steps, what: 'w', n: 5 };
  const other: Check = { label: 'Centring', steps: ['find', 'centred'], what: 'w', n: 5 };
  const partOf = (dir: string, check: string, label = 'x'): UnitPart => ({
    dir: dir as Dir,
    label,
    amount: '',
    key: '',
    check,
  });
  const rulesAfter = (parts: UnitPart[], check: Check) => {
    const r = row(1, { buildAt: at(0, 0, 10, 10), parts: parts as Row['parts'] });
    const [u] = unitsOf('s', [r], () => [check]);
    return u.checks?.[0].rules?.map((x) => x.failedText !== undefined);
  };

  it('files a difference under the rule for what differs', () => {
    expect(rulesAfter([partOf('higher', 'Matches the mock')], mock)).toEqual([true, false, false, false]);
    expect(rulesAfter([partOf('box', 'Matches the mock')], mock)).toEqual([true, false, false, false]);
    expect(rulesAfter([partOf('wider', 'Matches the mock')], mock)).toEqual([false, true, false, false]);
    expect(rulesAfter([partOf('bigger', 'Matches the mock')], mock)).toEqual([false, false, true, false]);
    expect(rulesAfter([partOf('spacing', 'Matches the mock')], mock)).toEqual([false, false, true, false]);
  });

  it('files a difference it has no step for under the last rule, and never past the last', () => {
    expect(rulesAfter([partOf('other', 'Matches the mock')], mock)).toEqual([false, false, false, true]);
    const short: Check = { ...mock, steps: ['place', 'size'] };
    expect(rulesAfter([partOf('bigger', 'Matches the mock')], short)).toEqual([false, true]);
    expect(rulesAfter([partOf('other', 'Matches the mock')], short)).toEqual([false, true]);
  });

  it('files every other check’s failure under its last rule', () => {
    expect(rulesAfter([partOf('higher', 'Centring')], other)).toEqual([false, true]);
    expect(rulesAfter([partOf('wider', 'Centring')], other)).toEqual([false, true]);
  });
});

describe('rows folded into the card of the piece they sit in', () => {
  const card = (rows: Row[]) => unitsOf('s', rows);

  it('folds a slip into the smallest piece whose box holds its centre, and not a bigger slip group of its size', () => {
    const big = row(1, { buildAt: at(0, 0, 100, 100), name: 'big', kind: 'differs' });
    const small = row(2, { buildAt: at(10, 10, 30, 30), name: 'small', kind: 'differs' });
    const slip = row(3, { kind: 'slip', title: 'Off', buildAt: at(15, 15, 10, 10) });
    const units = card([big, small, slip]);
    expect(units.find((u) => u.items[0].name === 'small')?.items[0].parts).toHaveLength(2);
    expect(units.find((u) => u.items[0].name === 'big')?.items[0].parts).toHaveLength(1);
  });

  it('keeps two slips of one size apart when no piece holds them', () => {
    const a = row(1, { kind: 'slip', title: 'A', buildAt: at(0, 0, 10, 10) });
    const b = row(2, { kind: 'slip', title: 'B', buildAt: at(0, 50, 10, 10) });
    expect(card([a, b])).toHaveLength(2);
  });

  it('does not make a card of a slip that is on the mock when its piece is on the mock too', () => {
    const piece = row(1, { mockAt: at(0, 0, 100, 100), name: 'piece' });
    const slip = row(2, { kind: 'slip', title: 'In the mock: off', mockAt: at(10, 10, 10, 10) });
    expect(card([piece, slip])).toHaveLength(1);
  });

  const missingIcon = (more: Partial<Row> = {}) =>
    row(9, { kind: 'missing', name: 'the icon in "Sort"', mockAt: at(10, 10, 10, 10), ...more });

  it('folds an icon missing from the build into the piece that holds it on the mock', () => {
    const host = row(1, { kind: 'differs', mockAt: at(0, 0, 100, 40), buildAt: at(0, 0, 100, 40) });
    const units = card([host, missingIcon()]);
    expect(units).toHaveLength(1);
    expect(units[0].items[0].parts.at(-1)?.label).toBe('Its icon is missing from the build');
  });

  it('folds an extra icon by the build’s box, and the smaller holder wins', () => {
    const wide = row(1, { buildAt: at(0, 0, 200, 200), name: 'wide' });
    const narrow = row(2, { buildAt: at(0, 0, 50, 50), name: 'narrow' });
    const icon = row(3, { kind: 'extra', name: 'an icon', buildAt: at(10, 10, 10, 10) });
    const units = card([wide, narrow, icon]);
    expect(units).toHaveLength(2);
    const parts = (name: string) => units.find((u) => u.items[0].name === name)?.items[0].parts;
    expect(parts('narrow')?.at(-1)?.label).toBe('Its icon is not in the mock');
    expect(parts('wide')).toHaveLength(1);
  });

  it('keeps an icon that no bigger piece holds, one of the same size, or another icon’s holder', () => {
    const same = row(1, { buildAt: at(10, 10, 10, 10), name: 'same' });
    const icon = row(2, { kind: 'extra', name: 'an icon', buildAt: at(10, 10, 10, 10) });
    expect(card([same, icon])).toHaveLength(2);
    const bigIcon = row(3, { kind: 'extra', name: 'an icon', buildAt: at(0, 0, 50, 50) });
    expect(card([icon, bigIcon])).toHaveLength(2);
    const noBox = row(4, { kind: 'extra', name: 'an icon' });
    expect(card([same, noBox])).toHaveLength(2);
    const host = row(5, { name: 'host', buildAt: at(0, 0, 50, 50) });
    expect(card([noBox, host])).toHaveLength(2);
  });

  it('knows an icon by the word icon in its name or, with no name, its title', () => {
    const host = row(1, { buildAt: at(0, 0, 100, 100), name: 'host' });
    const byTitle = row(2, {
      kind: 'extra',
      name: undefined,
      title: 'An icon is extra',
      buildAt: at(10, 10, 10, 10),
    });
    expect(card([host, byTitle])).toHaveLength(1);
    const named = row(3, {
      kind: 'extra',
      name: 'Save',
      title: 'icon in title',
      buildAt: at(10, 10, 10, 10),
    });
    expect(card([host, named])).toHaveLength(2);
    const sneaky = row(4, {
      kind: 'extra',
      name: 'the icon',
      title: 'no word',
      buildAt: at(10, 10, 10, 10),
    });
    expect(card([host, sneaky])).toHaveLength(1);
  });
});

describe('pageHtml: what the page says', () => {
  const state = (more: Partial<PageState> = {}): PageState => ({
    name: 'phone-a',
    mock: { file: 'm.png', width: 402, height: 300 },
    build: { file: 'b.png', width: 402, height: 300 },
    rows: [],
    ...more,
  });
  const page = (s: PageState) => pageHtml({ title: 't', states: [s], lintOutput: '' });
  const top = (s: PageState) => page(s).split('<script')[0];

  it('lists warnings with what was measured, else the detail', () => {
    const h = top(
      state({
        rows: [
          row(1, { mark: 'warning', title: 'Five sizes', measured: '5 sizes' }),
          row(2, { mark: 'warning', title: 'Edge', detail: 'close <b>' }),
        ],
      }),
    );
    expect(h).toContain(
      '<div class="exc"><b>Warnings (2)</b><ul><li>Five sizes: 5 sizes</li><li>Edge: close &lt;b&gt;</li></ul></div>',
    );
    expect(top(state({ rows: [row(1)] }))).not.toContain('Warnings');
  });

  it('strips "Deliberate: " from the start of an override’s reason only', () => {
    const h = top(
      state({
        rows: [
          row(1, { mark: 'deliberate', title: 'A', detail: 'Deliberate: because' }),
          row(2, { mark: 'deliberate', title: 'B', detail: 'not Deliberate: here' }),
        ],
      }),
    );
    expect(h).toContain('<li>1. A: because</li>');
    expect(h).toContain('<li>2. B: not Deliberate: here</li>');
  });

  it('lists checks only when a row matched', () => {
    const checks: Check[] = [{ label: 'Centring', steps: ['a'], what: 'w', n: 1 }];
    expect(top(state({ checks, rows: [row(1)] }))).not.toContain('whole screen');
    expect(top(state({ checks, rows: [row(1, { mark: 'matched', kind: 'matched' })] }))).toContain('whole screen');
  });

  it('counts the failures of each state’s own rows in its own headline', () => {
    const checks: Check[] = [{ label: 'Centring', steps: ['a'], what: 'w', n: 2 }];
    const bad = row(1, {
      buildAt: at(0, 0, 10, 10),
      parts: [{ dir: 'color', label: 'x', amount: '', check: 'Centring' }] as Row['parts'],
    });
    const h = pageHtml({
      title: 't',
      lintOutput: '',
      states: [
        state({ name: 'one', checks, rows: [row(9, { mark: 'matched', kind: 'matched' })] }),
        state({ name: 'two', checks, rows: [bad, row(9, { mark: 'matched', kind: 'matched' })] }),
      ],
    });
    expect(h).toContain('Checks: all pass, whole screen');
    expect(h).toContain('Checks: 1 to decide, whole screen');
    const units = dataOf(h).states.map((s: { units: Unit[] }) => s.units.length);
    expect(units).toEqual([0, 1]);
  });

  it('gives the data each picture’s size, and the real size of one cut short', () => {
    const d = dataOf(
      page(
        state({
          mock: { file: 'm.png', width: 402, height: 300, picture: { width: 402, height: 120 } },
          build: { file: 'b.png', width: 402, height: 300, picture: { width: 402, height: 90 } },
        }),
      ),
    ).states[0];
    expect(d.size).toEqual({ mock: [402, 300], build: [402, 300] });
    expect(d.shown).toEqual({ mock: [402, 120], build: [402, 90] });
    const plain = dataOf(page(state())).states[0];
    expect(plain.shown).toEqual({});
    const noMock = dataOf(page(state({ mock: undefined }))).states[0];
    expect(noMock.size).toEqual({ build: [402, 300] });
  });

  it('words a piece outside the other picture’s area softly, in the data and the checks', () => {
    const s = state({
      build: { file: 'b.png', width: 402, height: 500 },
      rows: [
        row(1, { kind: 'missing', name: 'Save', mockAt: at(0, 0, 5, 5) }),
        row(2, { mark: 'matched', kind: 'matched' }),
      ],
      checks: [{ label: 'Centring', steps: ['a'], what: 'w', n: 1 }],
    });
    const d = dataOf(page(s)).states[0];
    expect(d.areas).toBe(true);
    expect(JSON.stringify(d.units)).toContain('Outside the area the build covers');
  });
});

describe('areaDiffers: the 5% line', () => {
  const sized = (mw: number, mh: number, bw: number, bh: number) => ({
    mock: { file: 'm', width: mw, height: mh },
    build: { file: 'b', width: bw, height: bh },
  });

  it('holds at exactly 5% of the larger, and breaks past it', () => {
    expect(areaDiffers(sized(100, 100, 95, 100))).toBe(false);
    expect(areaDiffers(sized(95, 100, 100, 100))).toBe(false);
    expect(areaDiffers(sized(100, 100, 100, 95))).toBe(false);
    expect(areaDiffers(sized(100, 100, 94, 100))).toBe(true);
    expect(areaDiffers(sized(100, 100, 100, 94))).toBe(true);
  });
});

describe('a long failure text', () => {
  const list = (n: number) => Array.from({ length: n }, (_, i) => `- piece ${i}`).join('\n');

  it('folds a list of differences counted in two digits under its own header', () => {
    const h = failHtml(`12 differences\n${list(12)}`);
    expect(h).toContain('<details class="fold"><summary>12 differences</summary>');
  });

  it('keeps a line with a dash in its middle out of the list above it', () => {
    const h = failHtml(`Not in the mock (9)\n${list(9)}\nWide - narrow`);
    expect(h).toContain('</details></span><span class="fl">Wide - narrow</span>');
  });

  it('says a piece’s name once over its two differences', () => {
    const part = (label: string) => ({ dir: 'wider' as const, label, amount: '', key: '', check: 'Same size' });
    const text = failedText([
      { part: part('one'), piece: 'Save' },
      { part: part('two'), piece: 'Save' },
    ]);
    expect(text).toBe('2 differences\n> Save\n- one\n- two');
  });
});

describe('names of screens', () => {
  it('drops a dash left at the end of a state’s name', () => {
    expect(groupOf({ name: 'a--x-' }, [{ name: 'a--x-' }, { name: 'a' }]).sub).toBe('X');
  });

  it('reads a platform only from the start of the name', () => {
    expect(platformOf({ name: 'phone-a' })).toBe('ios');
    expect(platformOf({ name: 'IOS_a' })).toBe('ios');
    expect(platformOf({ name: 'desk a' })).toBe('desktop');
    expect(platformOf({ name: 'desktop-a' })).toBe('desktop');
    expect(platformOf({ name: 'my-phone-a' })).toBeUndefined();
    expect(platformOf({ name: 'my-desk-a' })).toBeUndefined();
    expect(platformOf({ name: 'phone' })).toBeUndefined();
  });

  it('drops the platform only from the start of the name', () => {
    expect(labelOf({ name: 'phone-a' })).toBe('A');
    expect(labelOf({ name: 'my-phone-a' })).toBe('My phone a');
    expect(labelOf({ name: 'my-desktop-a' })).toBe('My desktop a');
    expect(labelOf({ name: 'desk-a__b--c' })).toBe('A b c');
  });

  it('turns every run of dashes and underscores in a state into one space', () => {
    const all = [{ name: 'a' }, { name: 'a--sort__-open' }];
    expect(groupOf(all[1], all)).toEqual({ group: 'A', sub: 'Sort open' });
    expect(groupOf(all[0], all)).toEqual({ group: 'A', sub: 'Closed' });
    expect(groupOf({ name: 'a--x_y' }, [{ name: 'a--x_y' }, { name: 'a' }]).sub).toBe('X y');
  });
});
