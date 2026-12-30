import { describe, expect, it } from 'vitest';
import { groupOf, pageHtml } from './page.ts';
import { unitsOf } from './page-units.ts';
import type { PageState } from './page.ts';
import type { Unit } from './page-units.ts';
import type { Row } from './report.ts';
import type { Json } from '../../lib/test-json.ts';

const base = { n: 1, mark: 'fix' as const, kind: 'slip' as const, title: 'T', detail: '' };
const rowsOf = (): Row[] => [
  { ...base, title: 'Save is <b>low</b>', buildAt: { x: 1, y: 2, w: 3, h: 4 } },
  { ...base, n: 2, mark: 'deliberate', title: 'Art', detail: 'Deliberate: real art' },
  {
    ...base,
    n: 3,
    mark: 'matched',
    kind: 'matched',
    title: '9 more passing checks on the whole screen',
    detail: 'ok',
  },
];
const state = (name = 'normal'): PageState => ({
  name,
  mock: { file: `${name}-mock.png`, width: 402, height: 300 },
  build: { file: `${name}-build.png`, width: 402, height: 320 },
  rows: rowsOf(),
  checks: [
    { label: 'Centring', steps: ['one', 'two'], what: 'centred', n: 6 },
    { label: 'Tap areas', steps: ['one'], what: 'taps', n: 4 },
  ],
});
const html = pageHtml({ title: 'Edit game', states: [state()], lintOutput: 'out <x>' });
type Data = { states: (Json & { units: Unit[]; label: string; platform: string })[] };
const dataOf = (h: string) => JSON.parse(/id="data">([\s\S]*?)<\/script>/.exec(h)?.[1] ?? '{}') as Data;

describe('pageHtml', () => {
  it('carries each state with its pictures, their sizes and its groups as JSON', () => {
    const d = dataOf(html);
    expect(d.states[0].files).toEqual({ mock: 'normal-mock.png', build: 'normal-build.png' });
    expect(d.states[0].size).toEqual({ mock: [402, 300], build: [402, 320] });
    expect(d.states[0].units).toHaveLength(1);
    expect(d.states[0].units[0].items[0].parts[0].key).toBe('normal.1');
  });

  it('keeps the JSON from closing its own script tag, and escapes what a finding or the lint says', () => {
    const h = pageHtml({
      title: 't',
      states: [{ ...state(), rows: [{ ...base, title: '</script><i>' }] }],
      lintOutput: 'out <x>',
    });
    const json = /id="data">([\s\S]*?)<\/script>/.exec(h)?.[1] ?? '';
    expect(json).not.toContain('<');
    expect((JSON.parse(json) as Json).states[0].units[0].title).toBe('</script><i>');
    expect(h).not.toContain('out <x>');
    expect(h).not.toContain('Save is <b>low</b>');
  });

  it('lists a deliberate row as an exception with its reason, and the matched count as a line', () => {
    expect(html).toContain('Lint overrides (1)');
    expect(html).toContain('2. Art: real art');
    expect(html).toContain('Checks: all pass, whole screen');
    expect(html).toContain('<span class="mk">✓</span><span>one</span>');
    expect(html).toContain('<span class="mk">✓</span><span>two</span>');
  });

  it('has the whole-page buttons, a Done button, and no label the picture makes obvious', () => {
    expect(html).toContain('id="top"');
    expect(html).toContain('id="done"');
    expect(html).not.toMatch(/>\s*(phone|desktop|dark|light)\s*</i);
  });

  it('gives a state any name without it taking over the page: ids are prefixed', () => {
    const h = pageHtml({ title: 't', states: [state('done'), state('data')], lintOutput: '' });
    expect(h).toContain('id="state-done"');
    expect(h).toContain('id="state-data"');
    expect(h.match(/id="done"/g)).toHaveLength(1);
    expect(h.match(/id="data"/g)).toHaveLength(1);
  });

  it('keeps every small control small with a 44px tap area around it', () => {
    expect(html).toContain('.ib{width:32px;height:32px');
    expect(html).toContain('.ib::after{content:"";position:absolute;inset:-7px}');
    expect(html).toContain('.fa::after{content:"";position:absolute;inset:-7px}');
  });

  it('blinks a mark once and removes it', () => {
    expect(html).toContain('.an.go{animation:flash 2.2s ease both}');
    expect(html).toContain('100%{opacity:0}');
  });

  it('draws only the build when there is no mock', () => {
    const h = pageHtml({ title: 't', states: [{ ...state(), mock: undefined }], lintOutput: '' });
    const d = dataOf(h);
    expect(d.states[0].files.mock).toBeUndefined();
    expect(d.states[0].size.mock).toBeUndefined();
  });

  it('carries the generator marker, no round label, a reason for an unchecked mock and the misses', () => {
    const h = pageHtml({
      title: 't',
      page: 'ab12',
      states: [{ ...state(), round: 3, notChecked: 'no source <saved>' }],
      lintOutput: '',
      rounds: [
        {
          n: 1,
          threads: 1,
          comments: [{ state: 'normal', text: 'off', outcome: 'new-rule', rule: 'measure x' }],
        },
      ],
    });
    expect(h).toContain('<meta name="layout-lint-review" content="ab12">');
    expect(h).not.toContain('round 3');
    expect(h).toContain('Mock not checked');
    expect(h).toContain('no source &lt;saved&gt;');
    expect(h).toContain('A new rule could catch it: measure x');
    expect(html).not.toContain('layout-lint-review');
  });
});

describe('unitsOf', () => {
  it('names an item as a person says it, without the quotes the lint keeps', () => {
    const [u] = unitsOf('s', [{ ...base, name: '"Any length"', kind: 'missing', title: 'x' }]);
    expect(u.title).toBe('Any length');
    expect(u.note).toBe('Missing from the build');
    expect(u.items[0].name).toBe('Any length');
  });

  it('opens an item that differs in several ways into one line each, each with its own key', () => {
    const [u] = unitsOf('s', [
      {
        ...base,
        name: 'Sort',
        kind: 'differs',
        parts: [
          { dir: 'wider', label: 'Wider', amount: '56 → 64px' },
          { dir: 'shorter', label: 'Shorter', amount: '32 → 28px' },
        ],
      },
    ]);
    expect(u.items[0].parts.map((p) => p.key)).toEqual(['s.1.0', 's.1.1']);
    expect(u.items[0].parts[0]).toMatchObject({ dir: 'wider', amount: '56 → 64px' });
  });

  it('puts rows that share a place in one group, under their names, in order of the first', () => {
    const us = unitsOf('s', [
      { ...base, n: 1, kind: 'missing', name: 'Any length', group: 1 },
      { ...base, n: 2, kind: 'missing', name: 'Icon', group: 2 },
      { ...base, n: 3, kind: 'missing', name: 'Any', group: 1 },
    ]);
    expect(us.map((u) => u.title)).toEqual(['Any length, Any', 'Icon']);
    expect(us[0].items.map((i) => i.name)).toEqual(['Any length', 'Any']);
  });

  it('gives each slip a group of its own, and never lists a deliberate or matched row', () => {
    const us = unitsOf('s', [
      { ...base, n: 1, title: 'A is low' },
      { ...base, n: 2, title: 'B is left' },
      { ...base, n: 3, mark: 'deliberate' },
      { ...base, n: 4, mark: 'matched', kind: 'matched' },
    ]);
    expect(us.map((u) => u.title)).toEqual(['A is low', 'B is left']);
  });

  it('keeps every item that differs, each with its own line and key, however alike they are', () => {
    const parts = [{ dir: 'fill' as const, label: 'Background', amount: '#131316 → #242428' }];
    const rows = ['a', 'b', 'c', 'd'].map((name, i) => ({
      ...base,
      n: i + 1,
      kind: 'differs' as const,
      name,
      group: 1,
      parts,
    }));
    const [u] = unitsOf('s', rows);
    expect(u.items.map((i) => i.name)).toEqual(['a', 'b', 'c', 'd']);
    expect(u.items.map((i) => i.parts[0].key)).toEqual(['s.1.0', 's.2.0', 's.3.0', 's.4.0']);
  });

  it('names a long group by what it is and the place it shares, or a header by its position', () => {
    const rows = ['a', 'b', 'c', 'd', 'e'].map((name, i) => ({
      ...base,
      n: i + 1,
      kind: 'differs' as const,
      name,
      group: 1,
    }));
    expect(unitsOf('s', rows)[0].title).toBe('a, b and 3 others');
    const chips = rows.map((r) => ({
      ...r,
      look: { kind: 'control' as const, bold: false },
      area: ['Kind of game'],
    }));
    expect(unitsOf('s', chips)[0].title).toBe('Kind of game: a, b and 3 others');
    const head = ['a', 'b'].map((name, i) => ({
      ...base,
      n: i + 1,
      kind: 'differs' as const,
      name,
      group: 1,
      buildAt: { x: 0, y: 12, w: 50, h: 20 },
    }));
    const root = {
      ...base,
      n: 9,
      kind: 'differs' as const,
      name: 'The whole component',
      buildAt: { x: 0, y: 0, w: 400, h: 300 },
    };
    expect(unitsOf('s', [root, ...head])[1].title).toBe('Panel header');
  });

  it('has a Done button that is always pressable, named, with a snapshot line under it', () => {
    const h = pageHtml({
      title: 't',
      states: [state()],
      lintOutput: '',
      at: '2026-12-04T19:30:00.000Z',
    });
    expect(h).toMatch(/<button class="btn done" id="done" type="button">Done, send to agent<\/button>/);
    expect(h).not.toMatch(/id="done"[^>]*disabled/);
    expect(h).toContain('aria-label="Done: send your decisions to the agent"');
    expect(h).toContain('This page is a snapshot from <time datetime="2026-12-04T19:30:00.000Z">');
    expect(h).toContain('Changes made since then appear after the rebuild.');
  });

  it('carries the regions of the feature for each picture, and a contrast finding’s colours', () => {
    const features = { build: [{ name: 'Filters', box: { x: 1, y: 2, w: 3, h: 4 } }] };
    const contrast = { fg: '#aaaaaa', bg: '#ffffff', fade: 1, ratio: 2.3, need: 4.5, sample: 'Go' };
    const s: PageState = {
      ...state(),
      features,
      rows: [{ ...base, title: 'Go is hard to read', measured: '2.3', rule: 'contrast', contrast }],
    };
    const d = dataOf(pageHtml({ title: 't', states: [s], lintOutput: '' }));
    expect(d.states[0].features).toEqual(features);
    expect(d.states[0].units[0].items[0].parts[0].contrast).toEqual(contrast);
  });
});

describe('groupOf', () => {
  const st = (name: string) => ({ name });
  const all = [st('desk-toolbar'), st('desk-toolbar--sort-open'), st('desk-tags')];
  it('puts "base--part" states and their base under one screen, with the part as the state', () => {
    expect(groupOf(st('desk-toolbar'), all)).toEqual({ group: 'Toolbar', sub: 'Closed' });
    expect(groupOf(st('desk-toolbar--sort-open'), all)).toEqual({
      group: 'Toolbar',
      sub: 'Sort open',
    });
  });
  it('leaves a state alone when no other shares its base', () => {
    expect(groupOf(st('desk-tags'), all)).toEqual({});
  });
});
