import { describe, expect, it } from 'vitest';
import { areaDiffers, failHtml, pageHtml, softer } from './page.ts';
import { listNames, nested, unitsOf } from './page-units.ts';
import { failedText } from './page-failed.ts';
import type { PageState } from './page.ts';
import type { Unit } from './page-units.ts';
import type { Row } from './report.ts';
import type { Check } from './rules.ts';
import type { Json } from '../../lib/test-json.ts';

const base: Row = { n: 1, mark: 'fix', kind: 'differs', title: 'T', detail: 'D' };
const at = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
const row = (n: number, more: Partial<Row> = {}): Row => ({ ...base, n, name: `r${n}`, ...more });
type Data = { states: (Json & { units: Unit[]; label: string; platform: string })[] };
const dataOf = (h: string) => JSON.parse(/id="data">([\s\S]*?)<\/script>/.exec(h)?.[1] ?? '{}') as Data;

describe('unitsOf: how a group is named', () => {
  const look = (kind: 'text' | 'icon' | 'control' | 'image' | 'box') => ({ kind, bold: false });
  const three = (kind: 'text' | 'icon' | 'control' | 'image' | 'box', area?: string[]) =>
    [1, 2].map((n) => row(n, { group: 1, look: look(kind), area }));

  it.each(['control', 'text', 'image', 'icon', 'box'] as const)(
    'names %s pieces by their own labels, never by a count',
    (kind) => {
      expect(unitsOf('s', three(kind))[0].title).toBe('r1, r2');
    },
  );

  it('puts the last place they all share before their labels', () => {
    const rows = [
      row(1, { group: 1, look: look('control'), area: ['Page', 'Filters'] }),
      row(2, { group: 1, look: look('control'), area: ['Page', 'Filters', 'Sort'] }),
    ];
    expect(unitsOf('s', rows)[0].title).toBe('Filters: r1, r2');
  });

  it('shares only the places every row has', () => {
    const rows = [
      row(1, { group: 1, look: look('icon'), area: ['Page', 'Filters'] }),
      row(2, { group: 1, look: look('icon'), area: ['Page'] }),
    ];
    expect(unitsOf('s', rows)[0].title).toBe('Page: r1, r2');
  });

  it('shares nothing when the first row has no place', () => {
    const rows = [row(1, { group: 1, look: look('icon') }), row(2, { group: 1, look: look('icon'), area: ['Page'] })];
    expect(unitsOf('s', rows)[0].title).toBe('r1, r2');
  });

  it('names a group of three or more by its first two labels and how many others', () => {
    const four = [1, 2, 3, 4].map((n) => row(n, { group: 1, name: ['Quick', '30 min', '60 min', '90 min'][n - 1] }));
    expect(unitsOf('s', four)[0].title).toBe('Quick, 30 min and 2 others');
    const where = four.map((r) => ({ ...r, area: ['Duration'] }));
    expect(unitsOf('s', where)[0].title).toBe('Duration: Quick, 30 min and 2 others');
  });

  it('never calls a group "N pieces", whatever the looks and names', () => {
    const rows = [1, 2, 3, 4, 5].map((n) => row(n, { group: 1, look: look(n === 1 ? 'icon' : 'text') }));
    expect(unitsOf('s', rows)[0].title).not.toMatch(/pieces/);
  });

  it('names an icon by the control it is in, as words', () => {
    const [u] = unitsOf('s', [row(1, { name: 'the icon in "60 min"' }), row(2, { name: 'an icon', group: 3 })]);
    expect(u.items[0].name).toBe('60 min icon');
    expect(unitsOf('s', [row(1, { name: 'an icon' })])[0].items[0].name).toBe('icon');
  });

  it('calls a group at the top of the panel its header, up to 31px down', () => {
    const root = row(9, { name: 'The whole component', buildAt: at(0, 10, 400, 600), group: 9 });
    const inHeader = (y1: number, y2: number) => [
      root,
      row(1, { group: 1, look: look('control'), buildAt: at(5, y1, 20, 20) }),
      row(2, { group: 1, look: look('control'), buildAt: at(30, y2, 20, 20) }),
    ];
    expect(unitsOf('s', inHeader(10, 41))[1].title).toBe('Panel header');
    expect(unitsOf('s', inHeader(10, 42))[1].title).toBe('r1, r2');
  });

  it('is no header when a piece has no place, or there is no whole component', () => {
    const root = row(9, { name: 'The whole component', buildAt: at(0, 0, 400, 600), group: 9 });
    const noBox = [
      root,
      row(1, { group: 1, look: look('control'), buildAt: at(5, 1, 20, 20) }),
      row(2, { group: 1, look: look('control') }),
    ];
    expect(unitsOf('s', noBox)[1].title).toBe('r1, r2');
    const noRoot = [1, 2].map((n) => row(n, { group: 1, look: look('control'), buildAt: at(5, 1, 20, 20) }));
    expect(unitsOf('s', noRoot)[0].title).toBe('r1, r2');
  });

  it('names one item, not a group, and a slip by its title as written', () => {
    expect(unitsOf('s', [row(1, { name: '"Save"' })])[0].title).toBe('Save');
    const [slip] = unitsOf('s', [{ ...base, kind: 'slip', name: undefined, title: '"Save" is low' }]);
    expect(slip.title).toBe('"Save" is low');
    expect(slip.note).toBeUndefined();
    expect(slip.items[0].name).toBe('"Save" is low');
  });

  it('puts each kind in its own group even with one group number, and keeps slips apart', () => {
    const us = unitsOf('s', [
      row(1, { group: 1, kind: 'missing' }),
      row(2, { group: 1, kind: 'extra' }),
      { ...base, n: 3, kind: 'slip', title: 'a', group: 1 },
      { ...base, n: 4, kind: 'slip', title: 'b', group: 1 },
    ]);
    expect(us.map((u) => u.title)).toEqual(['r1', 'r2', 'a', 'b']);
    expect(us.map((u) => u.note)).toEqual(['Missing from the build', 'Not in the mock', undefined, undefined]);
  });

  it('gives rows with no group number a group each', () => {
    const us = unitsOf('s', [row(1), row(2)]);
    expect(us.map((u) => u.items.length)).toEqual([1, 1]);
  });

  it('notes a difference as it differs', () => {
    expect(unitsOf('s', [row(1)])[0].note).toBe('Differs from the mock');
  });
});

describe('unitsOf: the line of each item', () => {
  it('reads a whole finding as one line: its title when it has no name, its measure over its detail', () => {
    const [a] = unitsOf('s', [{ ...base, name: undefined, title: 'Too low', measured: '3px' }]);
    expect(a.items[0].parts[0]).toEqual({
      dir: 'box',
      label: 'Too low',
      whole: true,
      amount: '3px',
      key: 's.1',
      check: 'Matches the mock',
    });
    const [b] = unitsOf('s', [{ ...base, name: 'Save', rule: 'centred' }]);
    expect(b.items[0].parts[0]).toMatchObject({
      label: 'Differs from the mock',
      amount: 'D',
      check: 'Centring',
    });
  });

  it('falls back to the mock check for a rule it does not know, and keeps a part’s own check', () => {
    const [a] = unitsOf('s', [row(1, { rule: 'nonsense' })]);
    expect(a.items[0].parts[0].check).toBe('Matches the mock');
    const [b] = unitsOf('s', [
      row(1, {
        parts: [
          { dir: 'wider', label: 'W', amount: '1', check: 'Same size' },
          { dir: 'shorter', label: 'S', amount: '2' },
        ],
      }),
    ]);
    expect(b.items[0].parts.map((p) => p.check)).toEqual(['Same size', 'Matches the mock']);
  });

  it('carries each item’s boxes and what sits above it', () => {
    const above = { mock: at(0, 0, 1, 1), build: at(0, 0, 2, 2) };
    const [u] = unitsOf('s', [row(1, { mockAt: at(1, 2, 3, 4), buildAt: at(5, 6, 7, 8), above })]);
    expect(u.items[0]).toMatchObject({ mock: at(1, 2, 3, 4), build: at(5, 6, 7, 8), above });
  });

  it('gives items no checks when there is nothing that ran them', () => {
    const [u] = unitsOf('s', [row(1, { buildAt: at(0, 0, 10, 10) })]);
    expect(u.items[0]).not.toHaveProperty('checks');
    expect(u.items[0]).not.toHaveProperty('passed');
    expect(u).not.toHaveProperty('checks');
    expect(u).not.toHaveProperty('passed');
  });

  it('gives an item no checks when it has no place, though something ran them', () => {
    const [u] = unitsOf('s', [row(1)], () => [{ label: 'X', steps: [], what: '', n: 3 }]);
    expect(u.items[0]).not.toHaveProperty('checks');
    expect(u).not.toHaveProperty('checks');
  });
});

describe('unitsOf: checks that ran inside', () => {
  const ran = (n: number): Check[] => [
    { label: 'Centring', steps: ['s'], what: 'w', n },
    { label: 'Same size', steps: ['s'], what: 'w', n: 2 },
  ];

  it('asks for an item’s own checks with its box and its item', () => {
    const calls: unknown[] = [];
    unitsOf('s', [row(1, { buildAt: at(1, 2, 3, 4), item: 'abc' })], (box, item) => {
      calls.push([box, item]);
      return [];
    });
    expect(calls).toContainEqual([at(1, 2, 3, 4), 'abc']);
  });

  it('counts what passed after each failure under the same check', () => {
    const [u] = unitsOf(
      's',
      [
        row(1, {
          rule: 'centred',
          buildAt: at(0, 0, 10, 10),
          parts: [
            { dir: 'wider', label: 'Low', amount: '1', check: 'Centring' },
            { dir: 'wider', label: 'Left', amount: '1', check: 'Centring' },
          ],
        }),
      ],
      () => ran(5),
    );
    const item = u.items[0];
    expect(item.checks?.[0]).toMatchObject({ label: 'Centring', pass: 3, failed: ['Low', 'Left'] });
    expect(item.checks?.[1]).toMatchObject({ label: 'Same size', pass: 2, failed: [] });
    expect(item.passed).toBe(5);
  });

  it('never counts fewer than none passing', () => {
    const [u] = unitsOf(
      's',
      [
        row(1, {
          buildAt: at(0, 0, 10, 10),
          parts: [
            { dir: 'wider', label: 'a', amount: '1', check: 'Centring' },
            { dir: 'wider', label: 'b', amount: '1', check: 'Centring' },
            { dir: 'wider', label: 'c', amount: '1', check: 'Centring' },
          ],
        }),
      ],
      () => ran(1),
    );
    expect(u.items[0].checks?.[0].pass).toBe(0);
  });

  it('asks for a group’s checks over the box that holds all its items', () => {
    const boxes: unknown[] = [];
    const rows = [
      row(1, { group: 1, buildAt: at(10, 20, 30, 40) }),
      row(2, { group: 1, buildAt: at(50, 15, 10, 100) }),
    ];
    unitsOf('s', rows, (box, item) => {
      if (item === undefined) boxes.push(box);
      return [];
    });
    expect(boxes).toContainEqual(at(10, 15, 50, 100));
  });

  it('gives a group the checks counted by its items’ failures', () => {
    const [u] = unitsOf(
      's',
      [
        row(1, {
          buildAt: at(0, 0, 10, 10),
          parts: [{ dir: 'wider', label: 'Low', amount: '1', check: 'Centring' }],
        }),
      ],
      () => ran(4),
    );
    expect(u.checks?.[0]).toMatchObject({ pass: 3, failed: ['Low'] });
    expect(u.passed).toBe(5);
  });

  it('skips the box of an item with no place when joining a group’s box', () => {
    const boxes: unknown[] = [];
    unitsOf('s', [row(1, { group: 1, buildAt: at(4, 5, 6, 7) }), row(2, { group: 1 })], (box) => {
      boxes.push(box);
      return [];
    });
    expect(boxes).toContainEqual(at(4, 5, 6, 7));
  });
});

describe('unitsOf: pieces that belong together', () => {
  it('joins groups of one kind whose pieces are the same size, to 3px', () => {
    const us = unitsOf('s', [
      row(1, { group: 1, buildAt: at(0, 0, 20, 20) }),
      row(2, { group: 2, buildAt: at(30, 0, 23, 17) }),
    ]);
    expect(us).toHaveLength(1);
    expect(us[0].items.map((i) => i.name)).toEqual(['r1', 'r2']);
  });

  it('keeps them apart past 3px in width or in height', () => {
    expect(
      unitsOf('s', [row(1, { group: 1, buildAt: at(0, 0, 20, 20) }), row(2, { group: 2, buildAt: at(30, 0, 24, 20) })]),
    ).toHaveLength(2);
    expect(
      unitsOf('s', [row(1, { group: 1, buildAt: at(0, 0, 20, 20) }), row(2, { group: 2, buildAt: at(30, 0, 20, 24) })]),
    ).toHaveLength(2);
  });

  it('keeps pieces of another kind apart, and a piece with no box', () => {
    expect(
      unitsOf('s', [
        row(1, { group: 1, buildAt: at(0, 0, 20, 20) }),
        row(2, { group: 2, kind: 'extra', buildAt: at(30, 0, 20, 20) }),
      ]),
    ).toHaveLength(2);
    expect(unitsOf('s', [row(1, { group: 1, buildAt: at(0, 0, 20, 20) }), row(2, { group: 2 })])).toHaveLength(2);
    expect(unitsOf('s', [row(1, { group: 1 }), row(2, { group: 2, buildAt: at(30, 0, 20, 20) })])).toHaveLength(2);
  });

  const slip = (n: number, buildAt?: ReturnType<typeof at>): Row => ({
    ...base,
    n,
    kind: 'slip',
    name: undefined,
    title: `"Slip ${n}"`,
    measured: `${n}px`,
    rule: 'centred',
    buildAt,
  });

  it('files a slip under the piece it sits in, as one more line', () => {
    const us = unitsOf('s', [row(1, { buildAt: at(0, 0, 100, 100) }), slip(2, at(40, 40, 10, 10))]);
    expect(us).toHaveLength(1);
    expect(us[0].items[0].parts.map((p) => [p.label, p.amount, p.check])).toEqual([
      ['Differs from the mock', 'D', 'Matches the mock'],
      ['Slip 2', '2px', 'Centring'],
    ]);
  });

  it('keeps the lines a piece already had when a slip joins it', () => {
    const us = unitsOf('s', [
      row(1, { buildAt: at(0, 0, 100, 100), parts: [{ dir: 'wider', label: 'W', amount: '1' }] }),
      slip(2, at(40, 40, 10, 10)),
    ]);
    expect(us[0].items[0].parts.map((p) => p.label)).toEqual(['W', 'Slip 2']);
  });

  it('checks a slip as alignment when its rule has no check', () => {
    const us = unitsOf('s', [
      row(1, { buildAt: at(0, 0, 100, 100) }),
      { ...slip(2, at(40, 40, 10, 10)), rule: 'nonsense', measured: undefined, detail: 'why' },
    ]);
    const part = us[0].items[0].parts[1];
    expect(part.check).toBe('Alignment');
    expect(part.amount).toBe('why');
  });

  it('files it under the smallest piece it sits in', () => {
    const us = unitsOf('s', [
      row(1, { group: 1, buildAt: at(0, 0, 200, 200) }),
      row(2, { group: 2, buildAt: at(30, 30, 50, 50) }),
      slip(3, at(40, 40, 10, 10)),
    ]);
    const byName = Object.fromEntries(us.flatMap((u) => u.items).map((i) => [i.name, i]));
    expect(byName.r2.parts).toHaveLength(2);
    expect(byName.r1.parts).toHaveLength(1);
  });

  it('counts a piece’s size by width times height', () => {
    const us = unitsOf('s', [
      row(1, { group: 1, buildAt: at(0, 0, 100, 10) }),
      row(2, { group: 2, buildAt: at(0, 0, 40, 40) }),
      slip(3, at(18, 3, 4, 4)),
    ]);
    const byName = Object.fromEntries(us.flatMap((u) => u.items).map((i) => [i.name, i]));
    expect(byName.r1.parts).toHaveLength(2);
    expect(byName.r2.parts).toHaveLength(1);
  });

  it('counts a slip as inside by its centre, edges included', () => {
    const inside = (b: ReturnType<typeof at>) =>
      unitsOf('s', [row(1, { buildAt: at(10, 10, 100, 100) }), slip(2, b)]).length === 1;
    expect(inside(at(-10, 40, 40, 20))).toBe(true); // centre x = 10: the left edge
    expect(inside(at(-11, 40, 40, 20))).toBe(false);
    expect(inside(at(90, 40, 40, 20))).toBe(true); // centre x = 110: the right edge
    expect(inside(at(91, 40, 40, 20))).toBe(false);
    expect(inside(at(40, -10, 20, 40))).toBe(true); // centre y = 10: the top edge
    expect(inside(at(40, -11, 20, 40))).toBe(false);
    expect(inside(at(40, 90, 20, 40))).toBe(true); // centre y = 110: the bottom edge
    expect(inside(at(40, 91, 20, 40))).toBe(false);
  });

  it('leaves a slip alone when it sits in no piece, has no place, or the piece is missing or extra', () => {
    const lone = (rows: Row[]) => unitsOf('s', rows).length;
    expect(lone([row(1, { buildAt: at(0, 0, 10, 10) }), slip(2, at(50, 50, 4, 4))])).toBe(2);
    expect(lone([row(1, { buildAt: at(0, 0, 100, 100) }), slip(2)])).toBe(2);
    expect(lone([row(1, { kind: 'missing', buildAt: at(0, 0, 100, 100) }), slip(2, at(40, 40, 4, 4))])).toBe(2);
    expect(lone([row(1, { kind: 'extra', buildAt: at(0, 0, 100, 100) }), slip(2, at(40, 40, 4, 4))])).toBe(2);
    expect(lone([row(1), slip(2, at(40, 40, 4, 4))])).toBe(2);
  });
});

describe('pageHtml: the checks that passed', () => {
  const matchedRow: Row = { ...base, n: 9, mark: 'matched', kind: 'matched', title: 'ok' };
  const state = (more: Partial<PageState> = {}): PageState => ({
    name: 's',
    mock: { file: 'm.png', width: 402, height: 300 },
    build: { file: 'b.png', width: 402, height: 300 },
    rows: [matchedRow],
    checks: [
      { label: 'Centring', steps: ['a <b>', 'c'], what: 'w', n: 3 },
      { label: 'Same size', steps: ['d'], what: 'w', n: 1 },
      { label: 'Tap areas', steps: ['e'], what: 'w', n: 0 },
    ],
    ...more,
  });
  const page = (s: PageState) => pageHtml({ title: 't', states: [s], lintOutput: '' }).split('<script')[0];

  it('lists each check that ran with its rules, each marked, and no count of runs', () => {
    const h = page(state());
    expect(h).toContain('Checks: all pass, whole screen');
    expect(h).toContain('<span class="mk">✓</span><span>a &lt;b&gt;</span>');
    expect(h).toContain('<span class="mk">✓</span><span>c</span>');
    expect(h).not.toContain('Ran ');
    expect(h).not.toContain('class="cnt"');
    expect(h).not.toContain('Tap areas');
    expect(h).not.toContain('<p class="no">');
  });

  it('marks the rule that failed and names the pieces under it', () => {
    const h = page(
      state({
        rows: [
          matchedRow,
          row(1, {
            parts: [
              { dir: 'wider', label: 'Low', amount: '1', check: 'Centring' },
              { dir: 'wider', label: 'Left', amount: '1', check: 'Centring' },
            ],
          }),
        ],
      }),
    );
    expect(h).toContain('<span class="tick bad"></span>Centring');
    expect(h).toContain('<span class="mk">✓</span><span>a &lt;b&gt;</span>');
    expect(h).toContain(
      '<span class="mk bad">×</span><span>c<span class="no">Failed: <span class="fl">2 differences</span><span class="fl fp">r1</span><span class="fl fb">\u2022 Low (1)</span><span class="fl fb">\u2022 Left (1)</span></span></span>',
    );
    expect(h).toContain('Checks: 2 to decide, whole screen');
  });

  it('says nothing when no row matched, and no list when no check ran', () => {
    expect(page(state({ rows: [] }))).not.toContain('Checks:');
    const h = page(state({ checks: [] }));
    expect(h).toContain('Checks: all pass, whole screen');
    expect(h).not.toContain('class="rl"');
  });
});

describe('pageHtml: names and notes', () => {
  const st = (name: string, width: number): PageState => ({
    name,
    build: { file: `${name}.png`, width, height: 100 },
    rows: [],
  });
  const labels = (states: PageState[]) =>
    dataOf(pageHtml({ title: 't', states, lintOutput: '' })).states.map(
      (s: { label: string; platform: string }) => `${s.platform}|${s.label}`,
    );

  it('reads the platform from the name’s prefix and drops it from the label', () => {
    expect(labels([st('phone-default', 402), st('desk-tags', 1470), st('desk-toolbar', 1470)])).toEqual([
      'ios|Default',
      'desktop|Tags',
      'desktop|Toolbar',
    ]);
  });

  it('takes an explicit platform over the prefix, and none when there is neither', () => {
    expect(labels([{ ...st('phone-a', 402), platform: 'desktop' }, st('plain', 402)])).toEqual(['desktop|A', '|Plain']);
  });

  it('turns dashes into spaces and starts with a capital', () => {
    expect(labels([st('phone-time-picked', 402)])).toEqual(['ios|Time picked']);
  });

  it('says nothing about exceptions or a mock when there are none', () => {
    const h = pageHtml({ title: 't', states: [st('a', 402)], lintOutput: '' });
    expect(h).not.toContain('Exceptions');
    expect(h).not.toContain('Mock not checked');
    expect(h).not.toContain('Misses, round by round');
    expect(h).not.toContain('layout-lint-review');
  });

  it('lists exceptions with their reason, number by number', () => {
    const h = pageHtml({
      title: 't',
      states: [
        {
          ...st('a', 402),
          rows: [
            { ...base, n: 4, mark: 'deliberate', title: 'Art <i>', detail: 'Deliberate: real art' },
            { ...base, n: 5, mark: 'deliberate', title: 'Font', detail: 'kept' },
          ],
        },
      ],
      lintOutput: '',
    });
    expect(h).toContain('Lint overrides (2)');
    expect(h).toContain('<li>4. Art &lt;i&gt;: real art</li><li>5. Font: kept</li>');
  });

  it('names each round and each comment’s outcome, and its note when it has no rule', () => {
    const h = pageHtml({
      title: 't',
      states: [st('a', 402)],
      lintOutput: '',
      rounds: [
        {
          n: 2,
          threads: 3,
          comments: [
            { state: 'a', text: 'low', outcome: 'rule-bug', rule: 'centred' },
            { state: 'a', text: 'pretty', outcome: 'no-rule', note: 'a taste' },
            { state: 'a', text: 'odd', outcome: 'new-rule' },
          ],
        },
      ],
    });
    expect(h).toContain('Misses, round by round');
    expect(h).toContain('Round 2: 3 comments');
    expect(h).toContain('An existing rule should have flagged it: centred');
    expect(h).toContain('Cannot be a rule: a taste');
    expect(h).toContain('A new rule could catch it: </span>');
  });
});

describe('failedText: what failed, by name', () => {
  const part = (label: string, amount = '') => ({
    dir: 'box' as const,
    label,
    amount,
    key: '',
    check: 'Matches the mock',
  });
  const fail = (label: string, piece: string, where?: string, amount?: string) => ({
    part: part(label, amount),
    piece,
    where,
  });

  it('names and counts what is missing from the build, with each place once', () => {
    const text = failedText([
      fail('Missing from the build', 'Save', 'Toolbar'),
      fail('Missing from the build', 'Undo', 'Toolbar'),
      fail('Missing from the build', 'Undo', 'Undo'),
    ]);
    expect(text).toBe('Missing from the build (3)\n@ Toolbar\n- Save\n- Undo\n- Undo');
  });

  it('calls what is not in the mock extra in the build', () => {
    expect(failedText([fail('Not in the mock', 'Sort', 'Row')])).toBe('Extra in the build: Sort (Row)');
  });

  it('says what differs for the rest, one line each, under the place and the piece', () => {
    expect(failedText([fail('Higher', 'Save', 'Bar', '110 → 120px'), fail('Wider', 'Undo')])).toBe(
      '2 differences\n@ Bar\n- Save: Higher (110 → 120px)\n- Undo: Wider',
    );
    expect(
      failedText([
        fail('Higher', 'Save', 'Bar', '110 → 120px'),
        fail('Wider', 'Save', 'Bar', '10 → 20px'),
        fail('Wider', 'Undo', 'Bar', '10 → 20px'),
      ]),
    ).toBe('3 differences\n@ Bar\n> Save\n- Higher (110 → 120px)\n- Wider (10 → 20px)\n- Undo: Wider (10 → 20px)');
  });

  it('lists every name, never "and N more"', () => {
    const many = Array.from({ length: 11 }, (_, i) => fail('Missing from the build', `p${i + 1}`));
    expect(failedText(many)).toBe(
      `Missing from the build (11)\n${Array.from({ length: 11 }, (_, i) => `- p${i + 1}`).join('\n')}`,
    );
  });

  it('folds a list of more than eight under its count in the page, and lays out the rest as lines', () => {
    const many = Array.from({ length: 11 }, (_, i) => `- p${i + 1}`).join('\n');
    const html = failHtml(`Missing from the build (11)\n@ Bar\n${many}`);
    expect(html).toContain('<details class="fold"><summary>Missing from the build (11)</summary>');
    expect(html).toContain('<span class="fl fh">Bar</span><span class="fl fb">\u2022 p1</span>');
    expect(failHtml('Missing from the build (2)\n- a\n- b')).toBe(
      '<span class="fl">Missing from the build (2)</span><span class="fl fb">\u2022 a</span><span class="fl fb">\u2022 b</span>',
    );
    expect(failHtml('Extra in the build: a')).toBe('<span class="fl">Extra in the build: a</span>');
    const nine = Array.from({ length: 9 }, (_, i) => `- d${i}`).join('\n');
    expect(failHtml(`9 differences\n${nine}`)).toContain('<summary>9 differences</summary>');
  });

  it('says what moved against what, and a sentence the mock and the build share once', () => {
    const moved = {
      ...fail('Lower', 'Players', 'Filters', '340.5px'),
      part: { ...part('Lower', '340.5px'), dir: 'lower' as const },
    };
    expect(failedText([moved])).toBe('Players: sits 340.5px lower than in the mock');
    const slip = (label: string) => ({
      ...fail(label, 'Name', 'Name'),
      part: { ...part(label), whole: true },
    });
    expect(failedText([slip('In the mock: padding too small'), slip('padding too small')])).toBe(
      'padding too small (in the mock and the build)',
    );
  });

  it('puts each kind first, and is empty with nothing failed', () => {
    expect(failedText([fail('Missing from the build', 'a'), fail('Not in the mock', 'b'), fail('Left', 'c')])).toBe(
      'Missing from the build: a\nExtra in the build: b\nc: Left',
    );
    expect(failedText([])).toBe('');
  });
});

describe('nested: which group sits inside which', () => {
  const unit = (title: string, ...ids: string[]) => ({
    title,
    items: ids.map((id) => ({ id, name: id, parts: [] })),
  });
  const up: Record<string, string> = { icon: 'button', label: 'button', button: 'bar' };

  it('names the parent when it is the first group listed', () => {
    const out = nested([unit('Bar', 'bar'), unit('Button', 'button')], (id) => up[id]);
    expect(out[1]).toMatchObject({ title: 'Button', depth: 1, parent: 'Bar' });
  });

  it('puts a group under the group that holds one of its pieces, after it, indented by depth', () => {
    const out = nested([unit('Icon', 'icon'), unit('Bar', 'bar'), unit('Button', 'button')], (id) => up[id]);
    expect(out.map((u) => [u.title, u.depth])).toEqual([
      ['Bar', 0],
      ['Button', 1],
      ['Icon', 2],
    ]);
  });

  it('leaves unrelated groups at the top, and puts a child right after its parent', () => {
    const out = nested([unit('Label', 'label'), unit('Bar', 'bar'), unit('Other', 'x')], (id) => up[id]);
    expect(out.map((u) => [u.title, u.depth])).toEqual([
      ['Bar', 0],
      ['Label', 1],
      ['Other', 0],
    ]);
  });

  it('cuts a loop where it closes, rather than losing a group', () => {
    const out = nested([unit('A', 'a1', 'a2'), unit('B', 'b1', 'b2')], (id) => ({ a1: 'b1', b2: 'a2' })[id]);
    expect(out).toHaveLength(2);
  });

  it('does not nest anything without the page’s nesting', () => {
    const [a, b] = unitsOf('s', [
      { n: 1, mark: 'fix', kind: 'differs', title: 'T', detail: '', name: 'a', item: 'x' },
      { n: 2, mark: 'fix', kind: 'differs', title: 'T', detail: '', name: 'b', item: 'y' },
    ]);
    expect([a.depth, b.depth]).toEqual([undefined, undefined]);
  });
});

describe('areas and titles', () => {
  it('knows when the two pictures cover different areas, and words the difference', () => {
    const box = { file: 'a.png', width: 400, height: 800 };
    expect(areaDiffers({ mock: box, build: { ...box, height: 820 } })).toBe(false);
    expect(areaDiffers({ mock: box, build: { ...box, height: 900 } })).toBe(true);
    expect(areaDiffers({ build: box })).toBe(false);
    expect(softer('Not in the mock. Missing from the build')).toBe(
      'Outside the area the mock covers. Outside the area the build covers',
    );
  });
});

describe('titles that fit a phone and carry no status', () => {
  it('lists two names and then only how many others, and one long name alone', () => {
    expect(listNames(['a'])).toBe('a');
    expect(listNames(['a', 'b'])).toBe('a, b');
    expect(listNames(['a', 'b', 'c'])).toBe('a, b and 1 other');
    expect(listNames(['Good for', 'Party', 'Family', 'Team', 'Adult'])).toBe('Good for, Party and 3 others');
    expect(listNames(['x'.repeat(40), 'y'.repeat(40), 'z'])).toBe(`${'x'.repeat(40)} and 2 others`);
    expect(listNames(['a', 'a', 'b'])).toBe('a, b');
  });

  it('numbers two cards with one title, and never writes their status into it', () => {
    const missing = row(1, { kind: 'missing', item: 'i1', name: 'Any' });
    const slip = row(2, { kind: 'slip', item: 'i1', name: 'Any', title: 'Any', measured: '1px' });
    const units = unitsOf('s', [missing, slip]);
    expect(units.map((u) => u.title)).toEqual(['Any (1 of 2)', 'Any (2 of 2)']);
    expect(units[0].note).toBe('Missing from the build');
    for (const u of units) expect(u.title.toLowerCase()).not.toMatch(/missing|slip|not in the mock/);
  });

  it('says in plain words that two pictures show different areas, with no code names', () => {
    const box = { file: 'a.png', width: 400, height: 800 };
    const html = pageHtml({
      title: 't',
      lintOutput: '',
      states: [{ name: 's', mock: box, build: { ...box, height: 1000 }, rows: [] }],
    });
    expect(html).toContain("pieces outside the other picture's area are not compared");
    expect(html).not.toMatch(/mockScope|the state's scope/);
  });
});

describe('unitsOf: a piece shows once for each state', () => {
  const chip = (n: number, name: string, y: number, more: Partial<Row> = {}): Row =>
    row(n, {
      name: `"${name}"`,
      group: 1,
      item: `b${n}`,
      mockAt: at(100, y, 94, 39),
      buildAt: at(98, y + 2, 94, 43),
      parts: [{ dir: 'taller', label: 'Taller', amount: '4px' } as never],
      ...more,
    });
  const slip = (n: number, name: string, y: number): Row => ({
    ...base,
    n,
    kind: 'slip',
    title: `In the mock: "${name}" has more room on its bottom side than on its top`,
    detail: '',
    mockAt: at(100, y, 94, 39),
    item: `m${n}`,
    rule: 'padding',
  });
  const icon = (n: number, y: number, kind: 'missing' | 'extra' = 'missing'): Row => ({
    ...base,
    n,
    kind,
    name: 'an icon',
    title: 'an icon',
    group: 2,
    mockAt: kind === 'missing' ? at(140, y + 12, 14, 14) : undefined,
    buildAt: kind === 'extra' ? at(138, y + 14, 14, 14) : undefined,
  });

  it('a piece in both the mock and the build is one card, with the mock slip as a line of it', () => {
    const units = unitsOf('s', [chip(1, 'Classic', 600), slip(2, 'Classic', 600)]);
    expect(units).toHaveLength(1);
    expect(units[0].items).toHaveLength(1);
    expect(units[0].items[0].parts.map((p) => p.label)).toEqual([
      'Taller',
      'In the mock: "Classic" has more room on its bottom side than on its top',
    ]);
  });

  it('bad: a slip on another piece is not folded into a piece it does not sit on', () => {
    const units = unitsOf('s', [chip(1, 'Classic', 600), slip(2, 'Family', 900)]);
    expect(units).toHaveLength(2);
    expect(units.flatMap((u) => u.items).map((i) => i.parts.length)).toEqual([1, 1]);
  });

  it('a mock-only icon inside a piece is a line of that piece, never a card', () => {
    const units = unitsOf('s', [chip(1, 'Classic', 600), icon(3, 600)]);
    expect(units).toHaveLength(1);
    expect(units[0].items[0].parts.map((p) => p.label)).toContain('Its icon is missing from the build');
  });

  it('an icon the build adds inside a piece is a line of it as well', () => {
    const units = unitsOf('s', [chip(1, 'Classic', 600), icon(3, 600, 'extra')]);
    expect(units).toHaveLength(1);
    expect(units[0].items[0].parts.map((p) => p.label)).toContain('Its icon is not in the mock');
  });

  it('a piece that is only a slip takes the icon inside it too', () => {
    const units = unitsOf('s', [slip(2, 'Classic', 1200), icon(3, 1200)]);
    expect(units).toHaveLength(1);
    expect(units[0].items).toHaveLength(1);
    expect(units[0].items[0].parts).toHaveLength(2);
  });

  it('bad: an icon that sits in no piece keeps its own card', () => {
    const units = unitsOf('s', [chip(1, 'Classic', 600), icon(3, 2000)]);
    expect(units).toHaveLength(2);
  });

  it('two chips with one label are told apart by the piece before them, not by upper and lower', () => {
    const rows = [chip(1, 'Strategy', 100), chip(2, 'Family', 200), chip(3, 'Strategy', 300)];
    const names = unitsOf('s', rows)[0].items.map((i) => i.name);
    expect(names).toEqual(['Strategy (top)', 'Family', 'Strategy (below Family)']);
    expect(names.join()).not.toMatch(/upper|lower/);
  });

  it('chips of one row are told apart left to right', () => {
    const wide = (n: number, name: string, x: number) =>
      chip(n, name, 100, { mockAt: at(x, 100, 60, 30), buildAt: at(x, 100, 60, 30) });
    const names = unitsOf('s', [wide(1, 'Any', 10), wide(2, 'Max', 100), wide(3, 'Any', 200)])[0].items.map(
      (i) => i.name,
    );
    expect(names).toEqual(['Any (left)', 'Max', 'Any (right of Max)']);
  });

  it('bad: two alike that no other piece tells apart are numbered, never left the same', () => {
    const names = unitsOf('s', [chip(1, 'Any', 100), chip(2, 'Any', 200)])[0].items.map((i) => i.name);
    expect(names).toEqual(['Any (1 of 2)', 'Any (2 of 2)']);
  });
});
