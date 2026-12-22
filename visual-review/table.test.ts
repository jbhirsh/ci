import { describe, expect, it, vi } from 'vitest';
import { parseUpload, SECTION, uploadMarker, withSections } from '../describe/describe.ts';
import {
  UPLOAD_LIMIT,
  allPictures,
  isMinor,
  keyOf,
  leftOut,
  lines,
  frontOf,
  phoneless,
  pick,
  rank,
  renderTable,
  screenOf,
  share,
  shownWidth,
  summary,
  view,
  PAGE_MARK,
  noPageLine,
  pageLine,
} from './table.ts';
import type { Change } from './compare.ts';
import type { Look } from './zoom.ts';
import type { Line } from './table.ts';

const columns = [
  { label: 'Mobile', file: ['{state}-mobile-linux.png'] },
  { label: 'Desktop', file: ['{state}-desktop-linux.png'], width: 400 },
];
const DIFF = Buffer.from('d');
const changes: Change[] = [
  { file: 'm/trips-desktop-linux.png', kind: 'changed', ratio: 0.1, diff: DIFF, after: 'a1' },
  { file: 'm/trips-mobile-linux.png', kind: 'changed', ratio: 0.2, diff: DIFF, after: 'a2' },
  { file: 'm/new-mobile-linux.png', kind: 'added', after: 'a3' },
  { file: 'odd.png', kind: 'removed', after: '' },
];
const LOOK: Look = {
  places: [{ x: 10, y: 10, w: 20, h: 12 }],
  zoom: { x: 2, y: 2, w: 36, h: 30 },
  scale: 6,
  large: false,
  width: 402,
  height: 800,
};
const small: Change = {
  file: 'm/menu-mobile-linux.png',
  kind: 'changed',
  ratio: 0.0004,
  diff: DIFF,
  after: 'a4',
  look: LOOK,
};
const REPO = 'jbhirsh/app';
const BASE = '0123456789abcdef0123456789abcdef01234567';
const keysOf = (md: string) => [...md.matchAll(/^<!-- describe-part:(\S+) -->$/gm)].map((m) => m[1]);
const urls = (rows: Line[]) => new Map(pick(rows).map((p) => [keyOf(p), `https://u/${keyOf(p)}`]));

describe('lines', () => {
  it('puts the largest change first: new, gone and resized, then by share', () => {
    expect(lines(changes, columns).map((l) => l.label)).toEqual([
      'new, mobile',
      'odd.png',
      'trips, mobile',
      'trips, desktop',
    ]);
    const mix = lines([small, ...changes], columns);
    expect(mix.at(-1)?.label).toBe('menu, mobile');
    expect(mix.map(isMinor)).toEqual([false, false, false, false, true]);
  });

  it('puts changes of the same size in the order of their names, whatever order they came in', () => {
    const added = (file: string): Change => ({ file, kind: 'added', after: '' });
    for (const list of [
      [added('z.png'), added('a.png')],
      [added('a.png'), added('z.png')],
    ]) {
      expect(lines(list, columns).map((l) => l.label)).toEqual(['a.png', 'z.png']);
    }
  });

  it("carries each paired row's state, size and width, and a shot no column takes has no state", () => {
    expect(lines(changes, columns).map((l) => [l.state, l.size, l.width])).toEqual([
      ['new', 'mobile', 300],
      [undefined, undefined, 300],
      ['trips', 'mobile', 300],
      ['trips', 'desktop', 400],
    ]);
  });
});

describe('the module, loaded inside a test', () => {
  // What it defines as it loads (its headers, orders and one-line helpers) is read by a test only
  // when the test loads it, which Stryker needs to see them.
  it('sorts, names and heads a table', async () => {
    vi.resetModules();
    const t = await import('./table.ts');
    const rows = t.lines([small, ...changes], columns);
    expect(rows.map((r) => [r.label, t.isMinor(r), t.screenOf(r), t.view(r).size])).toEqual([
      ['new, mobile', false, 'new', 'phone'],
      ['odd.png', false, 'odd.png', 'other'],
      ['trips, mobile', false, 'trips', 'phone'],
      ['trips, desktop', false, 'trips', 'desktop'],
      ['menu, mobile', true, 'menu', 'phone'],
    ]);
    expect(t.keyOf({ side: 'after', file: 'a.png' } as Parameters<typeof t.keyOf>[0])).toBe('after:a.png');
    const links = new Map(t.pick(rows).map((p) => [t.keyOf(p), `https://u/${t.keyOf(p)}`]));
    const md = t.renderTable({ rows, links, base: BASE, repo: REPO, minor: 0.001 });
    expect(md).toContain('| Before | After | Diff |\n|---|---|---|');
    expect(md).toContain('| Where | Zoom: before, after, diff |\n|---|---|');
    expect(md.indexOf('trips-mobile')).toBeLessThan(md.indexOf('trips-desktop'));
  });
});

describe('share', () => {
  it('names a share briefly', () => {
    expect([0.5, 0.0655, 0.012, 0.0007, 0.00001].map(share)).toEqual(['50%', '6.6%', '1.2%', '0.07%', '<0.01%']);
  });
});

describe('summary', () => {
  it('counts the screens and links the base commit', () => {
    expect(summary({ count: 3, base: BASE, repo: REPO })).toBe(
      `Visual changes: 3 screens changed · compared with main at [\`0123456\`](https://github.com/${REPO}/commit/${BASE})`,
    );
    expect(summary({ count: 1, base: BASE, repo: REPO })).toContain('1 screen changed');
    expect(summary({ count: 0, base: BASE, repo: REPO })).toContain('Visual changes: none ·');
  });
});

describe('the summary', () => {
  const rend = (list: Change[], omitted = 0) => {
    const rows = lines(list, columns);
    return renderTable({ rows, links: new Map(), base: BASE, repo: REPO, minor: 0.001, omitted });
  };

  it('says every change is minor, with no line about how large', () => {
    const md = rend([small]);
    expect(md).toContain('1 screen changed, all minor edge differences');
    expect(md).not.toContain('pixels of a');
  });

  it('counts the screens left out', () => {
    const md = rend(changes, 2);
    expect(md).toContain('5 screens changed');
    expect(md).toContain('2 more screens changed, not shown.');
    expect(rend(changes, 1)).toContain('\n1 more screen changed, not shown.');
  });
});

describe('pick', () => {
  it('takes one picture a row first, then the rest of each, then the diffs', () => {
    const rows = lines([...changes, small], columns);
    expect(pick(rows).map(keyOf)).toEqual([
      'after:m/new-mobile-linux.png',
      'after:m/trips-mobile-linux.png',
      'after:m/trips-desktop-linux.png',
      'zoom:m/menu-mobile-linux.png',
      'before:odd.png',
      'before:m/trips-mobile-linux.png',
      'before:m/trips-desktop-linux.png',
      'where:m/menu-mobile-linux.png',
      'diff:m/trips-mobile-linux.png',
      'diff:m/trips-desktop-linux.png',
    ]);
    expect(pick(rows, 3)).toHaveLength(3);
  });

  it('shows a change too large to zoom as its diff, with where it is', () => {
    const large = { ...small, look: { ...LOOK, large: true } };
    expect(pick(lines([large], columns)).map(keyOf)).toEqual([
      'diff:m/menu-mobile-linux.png',
      'where:m/menu-mobile-linux.png',
    ]);
  });
});

describe('renderTable', () => {
  const render = (list: Change[]) => {
    const rows = lines(list, columns);
    return renderTable({ rows, links: urls(rows), base: BASE, repo: REPO, minor: 0.001 });
  };

  it('shows a screen as its name once with the share beside it, then before, after and diff', () => {
    const md = render(changes);
    expect(md).toContain('Visual changes: 3 screens changed (1 new, 1 modified, 1 removed) · compared with main at');
    expect(md).toContain('<b>trips</b> · phone 20%, desktop 10%');
    expect(md).toContain('| Before | After | Diff |');
    expect(md).not.toContain('| Screen |');
    expect(md).toContain('| <img src="https://u/before:m/trips-mobile-linux.png"');
    expect(md).toContain('<b>new</b> · new');
    // A new screen has nothing to compare: its pictures sit side by side, in no table.
    expect(md).toMatch(/<b>new<\/b> · new\n\n<img [^\n]*after"[^\n]*>\n/);
    expect(md).toMatch(/<b>odd\.png<\/b> · removed/);
    expect(md).toMatch(/\| <img [^|]*> \| removed \| – \|/);
    expect(md).toContain('| <img src="https://u/diff:m/trips-desktop-linux.png"');
    expect(md).not.toContain('describe-part:fold');
  });

  it('shows a minor screen as where it is and a zoom, and the fold starts closed beside big ones', () => {
    const md = render([small, ...changes]);
    expect(md).toContain('| Where | Zoom: before, after, diff |');
    expect(md).toContain('<b>menu</b> · 0.04%');
    expect(md).toContain('| <img src="https://u/where:m/menu-mobile-linux.png"');
    expect(md).toContain('alt="menu, mobile, zoom" width="660"');
    expect(md).toContain('<!-- describe-part:fold:closed -->\nMinor edge differences (under 0.1%)');
  });

  it("folds a screen's other views under it, and shows its dark ones up front", () => {
    const rows = lines(
      [
        moved('v/a-dark-visual-phone-webkit-linux.png', 0.3),
        moved('v/a-dark-visual-webkit-linux.png', 0.2),
        moved('v/a-visual-phone-webkit-linux.png', 0.1),
      ],
      APPS.BoardGames,
    );
    const md = renderTable({ rows, links: urls(rows), base: BASE, repo: REPO, minor: 0.001 });
    expect(md.match(/<b>a<\/b>/g)).toHaveLength(1);
    const [front, rest] = md.split('<details><summary>Other views (1)</summary>');
    expect(front).toContain('a-dark, phone, after');
    expect(front).toContain('a-dark, desktop, after');
    expect(front).not.toContain('a, phone');
    expect(rest).toContain('a, phone, after');
    expect(rest).toContain('| Before | After | Diff |');
    expect(md).toContain('</details>');
  });

  it("leaves no fold when a screen has nothing else, and shows a screen with no dark shot's phone and desktop", () => {
    const md = render(changes);
    expect(md).not.toContain('<details>');
    expect([...frontOf(lines(changes, columns))].map((r) => r.label)).toEqual([
      'new, mobile',
      'odd.png',
      'trips, mobile',
      'trips, desktop',
    ]);
  });

  it('starts the fold open when every change is minor, and shows a large one as its diff', () => {
    const md = render([{ ...small, look: { ...LOOK, large: true } }]);
    expect(md).toContain('<!-- describe-part:fold:open -->');
    expect(md).toMatch(/\| <img [^|]*where[^|]*> \| <img src="https:\/\/u\/diff:m\/menu-mobile-linux.png"/);
  });

  it('says when a picture was left out', () => {
    const rows = lines([changes[2]], columns);
    const md = renderTable({ rows, links: new Map(), base: BASE, repo: REPO, minor: 0.001 });
    // No picture of it at all: no row, one line says so.
    expect(md).toContain('Not shown, too many pictures.');
    expect(md).not.toContain('| not shown');
  });

  it('escapes what could break the table or mention someone', () => {
    const rows = [
      {
        label: 'a|b @x',
        width: 300,
        change: {
          file: 'x.png',
          kind: 'added',
          after: '',
        } as Change,
      },
    ];
    const md = renderTable({
      rows,
      links: new Map([['after:x.png', 'https://u/"x']]),
      base: BASE,
      repo: REPO,
      minor: 0.001,
    });
    expect(md).toContain('a&#124;b &#64;x');
    expect(md).toContain('src="https://u/&quot;x"');
  });

  it('writes the summary and a part a screen, with no header parts', () => {
    const md = render([small, ...changes]);
    expect(keysOf(md)).toEqual(['head', 'big:new', 'big', 'big:trips', 'minor:menu', 'fold:closed']);
  });

  it('counts screens, not their sizes, and merges a state in two folders into one part', () => {
    const rows = lines(changes, columns);
    const twice = [...rows, { ...rows[2], change: { ...rows[2].change, file: 'other/trips-mobile-linux.png' } }];
    const md = renderTable({ rows: twice, links: new Map(), base: BASE, repo: REPO, minor: 0.001 });
    expect(md).toContain('3 screens changed');
    expect(md.match(/<!-- describe-part:big:trips -->/g)).toHaveLength(1);
  });

  it("keeps a state a marker can't hold out of the parts", () => {
    const mk = (state: string) => ({
      label: `${state}, mobile`,
      width: 300,
      state,
      size: 'mobile',
      change: {
        file: 'x.png',
        kind: 'added',
        after: '',
      } as Change,
    });
    const md = renderTable({
      rows: [mk('a--b'), mk('a b'), mk('<x>'), mk('ok')],
      links: new Map(),
      base: BASE,
      repo: REPO,
      minor: 0.001,
    });
    expect(keysOf(md)).toEqual(['head', 'big', 'big', 'big', 'big:ok']);
    expect(md).not.toContain('<x>');
  });
});

describe('renderTable, written by describe', () => {
  const rows = lines([small, ...changes], columns);
  const links = new Map(
    pick(rows).map((p) => [keyOf(p), `https://github.com/user-attachments/assets/${'a'.repeat(12)}`]),
  );
  const md = renderTable({ rows, links, base: BASE, repo: REPO, minor: 0.001 });
  const sha = 'b'.repeat(40);
  const upload = parseUpload(
    {
      id: 1,
      node_id: 'N',
      user: { login: 'o' },
      body: `${uploadMarker('visual-review', sha)}\n\n${SECTION}\n${md}`,
    },
    'o',
  );
  const write = (body: string) =>
    withSections(body, new Map([['visual-review', upload as NonNullable<typeof upload>]]));
  const slot = (state: string) => `<!-- describe:visual-review:${state} -->\n<!-- /describe:visual-review:${state} -->`;

  it('takes a section describe accepts', () => {
    expect(upload).not.toBeNull();
  });

  it('puts a screen under its change, the rest after the summary', () => {
    const out = write(`1. Trips.\n\n${slot('trips')}\n\n2. More.`);
    expect(out.indexOf('<b>trips</b>')).toBeLessThan(out.indexOf('2. More.'));
    expect(out.indexOf('2. More.')).toBeLessThan(out.indexOf('Visual changes: 4 screens changed'));
    expect(out.match(/<b>trips<\/b>/g)).toHaveLength(1);
    expect(out).not.toContain('describe-part');
    // Each screen is its own name and table, in its slot or after the summary.
    expect(out.match(/\| Before \| After \| Diff \|/g)).toHaveLength(2);
  });

  it("gives a slot named for a screen's dark state the whole screen, and counts it placed", () => {
    const out = write(`1. Trips.\n\n${slot('trips-dark')}`);
    expect(out.indexOf('<b>trips</b>')).toBeLessThan(out.indexOf('Visual changes: 4 screens'));
    expect(out.match(/<b>trips<\/b>/g)).toHaveLength(1);
  });

  it("gives a slot named for a screen's light state the whole screen too (ci#239)", () => {
    const out = write(`1. Trips.\n\n${slot('trips-light')}`);
    expect(out.indexOf('<b>trips</b>')).toBeLessThan(out.indexOf('Visual changes: 4 screens'));
    expect(out.match(/<b>trips<\/b>/g)).toHaveLength(1);
  });

  it('gives a screen to one slot when both its `-dark` and `-light` slots exist (ci#239)', () => {
    const out = write(`1. Trips.\n\n${slot('trips-dark')}\n\n${slot('trips-light')}`);
    expect(out.match(/<b>trips<\/b>/g)).toHaveLength(1);
  });

  it("puts the rows no slot took in the bot's block, the minor ones in a fold with their count", () => {
    const out = write(`1. Trips.\n\n${slot('trips')}`);
    expect(out).toContain('_Not placed under a change yet._');
    expect(out).toContain('<details><summary>Minor edge differences (under 0.1%): 1 screen</summary>');
    expect(out.indexOf('Not placed')).toBeLessThan(out.indexOf('<details>'));
  });

  it('writes the same description again, and takes the fold away once its screens are placed', () => {
    const body = `${slot('trips')}\n\n${slot('menu')}`;
    const once = write(body);
    expect(write(once)).toBe(once);
    expect(once).not.toContain('Minor edge differences (under 0.1%): ');
    expect(once).not.toContain('<details><summary>Minor');
    expect(once).toContain('| Where | Zoom: before, after, diff |');
  });

  it('leaves the fold open when every change is minor, with no placed slots and no note', () => {
    const only = lines([small], columns);
    const text = renderTable({
      rows: only,
      links: new Map(),
      base: BASE,
      repo: REPO,
      minor: 0.001,
    });
    const u = parseUpload(
      {
        id: 2,
        node_id: 'M',
        user: { login: 'o' },
        body: `${uploadMarker('visual-review', sha)}\n\n${SECTION}\n${text}`,
      },
      'o',
    );
    const out = withSections('Body', new Map([['visual-review', u as NonNullable<typeof u>]]));
    expect(out).toContain('<details open><summary>Minor edge differences (under 0.1%): 1 screen</summary>');
    expect(out).not.toContain('Not placed');
  });
});

/** Each app's columns, as its `.github/ci.json` has them. */
const APPS = {
  BoardGames: [
    { label: 'Phone', file: ['{state}-visual-phone-webkit-linux.png'] },
    { label: 'Desktop', file: ['{state}-visual-webkit-linux.png'] },
  ],
  sift: [
    { label: 'Light', file: ['light-{state}.png'], width: 220 },
    { label: 'Dark', file: ['dark-{state}.png'], width: 220 },
  ],
  fog: [
    { label: 'Mobile', file: ['{state}-mobile-linux.png'], width: 200 },
    { label: 'Desktop', file: ['{state}-desktop-linux.png'] },
  ],
};
const added = (file: string): Change => ({ file, kind: 'added', after: 'x' });
const moved = (file: string, ratio: number): Change => ({
  file,
  kind: 'changed',
  ratio,
  diff: DIFF,
  after: 'x',
});
/** BoardGames' shots of a state: light on the phone and desktop, dark on the desktop. */
const boardGames = (state: string, make: (file: string) => Change) => [
  make(`v/${state}-visual-phone-webkit-linux.png`),
  make(`v/${state}-visual-webkit-linux.png`),
  make(`v/${state}-dark-visual-webkit-linux.png`),
];
/** `n` changed BoardGames states, largest first, each in its three shots. */
const many = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    boardGames(`s${String(i).padStart(2, '0')}`, (f) => moved(f, 0.5 - i / 1000)),
  ).flat();

describe('view', () => {
  const viewOf = (file: string, columns: (typeof APPS)[keyof typeof APPS]) => view(lines([added(file)], columns)[0]);

  it("reads a shot's theme and size from the app's names, whole words only", () => {
    expect(viewOf('v/home-dark-visual-phone-webkit-linux.png', APPS.BoardGames)).toEqual({
      dark: true,
      size: 'phone',
    });
    expect(viewOf('v/home-visual-webkit-linux.png', APPS.BoardGames)).toEqual({
      dark: false,
      size: 'desktop',
    });
    expect(viewOf('dark-queue.png', APPS.sift)).toEqual({ dark: true, size: 'other' });
    expect(viewOf('m-mobile-linux.png', APPS.fog)).toEqual({ dark: false, size: 'phone' });
    expect(viewOf('v/darkroom-visual-webkit-linux.png', APPS.BoardGames).dark).toBe(false);
    expect(view({ label: 'x', width: 1, size: 'wide', change: added('x') }).size).toBe('desktop');
  });
});

describe('frontOf', () => {
  const front = (list: Change[], columns: (typeof APPS)[keyof typeof APPS]) =>
    [...frontOf(lines(list, columns))].map((r) => r.label).sort();

  it("keeps a screen's dark phone and dark desktop, folding its light ones", () => {
    expect(front(boardGames('scores', added), APPS.BoardGames)).toEqual(['scores-dark, desktop']);
  });

  it('folds a `-light` state under its dark screen, and keeps a screen with only a light shot up front (ci#239)', () => {
    const list = [
      added('v/picker-cards-dark-visual-phone-webkit-linux.png'),
      added('v/picker-cards-dark-visual-webkit-linux.png'),
      added('v/picker-cards-light-visual-phone-webkit-linux.png'),
      added('v/picker-cards-light-visual-webkit-linux.png'),
      added('v/timer-light-visual-phone-webkit-linux.png'),
    ];
    expect(front(list, APPS.BoardGames)).toEqual([
      'picker-cards-dark, desktop',
      'picker-cards-dark, phone',
      'timer-light, phone',
    ]);
    const rows = lines(list, APPS.BoardGames);
    expect(new Set(rows.map(screenOf))).toEqual(new Set(['picker-cards', 'timer']));
  });
});

describe('review findings (ci#225)', () => {
  const rows = (list: Change[]) => lines(list, APPS.BoardGames);

  it("reads a size from the column only, so a state called mobile-nav isn't a phone's", () => {
    const [row] = rows([added('v/mobile-nav-visual-webkit-linux.png')]);
    expect(view(row)).toEqual({ dark: false, size: 'desktop' });
  });

  it('keeps a screen out of the minor fold when a folded view changed a lot', () => {
    const list = [{ ...small, file: 'v/a-dark-visual-webkit-linux.png' }, moved('v/a-visual-webkit-linux.png', 0.3)];
    const r = rows(list);
    const md = renderTable({ rows: r, links: new Map(), base: BASE, repo: REPO, minor: 0.001 });
    expect(keysOf(md)).toContain('big:a');
    expect(keysOf(md)).not.toContain('minor:a');
  });

  it('leaves the minor fold out when no screen goes in it, and says what is new and what is modified', () => {
    const list = lines(changes, columns);
    const md = renderTable({ rows: list, links: urls(list), base: BASE, repo: REPO, minor: 0.001 });
    expect(md).not.toContain('Minor edge differences');
    expect(keysOf(md)).not.toContain('fold:closed');
    const all = renderTable({
      rows: lines([moved('m/x-mobile-linux.png', 0.5), moved('m/y-mobile-linux.png', 0.4)], columns),
      links: new Map(),
      base: BASE,
      repo: REPO,
      minor: 0.001,
    });
    expect(all).toContain('Visual changes: 2 screens changed ·');
    expect(summary({ count: 4, base: BASE, repo: REPO, kinds: { added: 1, modified: 3, removed: 0 } })).toContain(
      '4 screens changed (1 new, 3 modified)',
    );
  });

  it('says how many views of a screen are not shown when some of it is', () => {
    const r = rows([moved('v/a-dark-visual-webkit-linux.png', 0.3), moved('v/a-visual-webkit-linux.png', 0.2)]);
    const links = new Map(
      ['before', 'after', 'diff'].map((side) => [`${side}:v/a-dark-visual-webkit-linux.png`, 'https://u/x']),
    );
    const md = renderTable({ rows: r, links, base: BASE, repo: REPO, minor: 0.001 });
    // Nothing in the other view to open, so no fold: the line sits under the screen.
    expect(md).not.toContain('<details>');
    expect(md).toContain('Not shown, too many pictures: light desktop.');
  });

  it('puts a new dark shot with no size first, as sift has it', () => {
    const r = lines([added('dark-q.png'), added('light-q.png')], APPS.sift);
    const front = frontOf(r);
    expect(r.map((x) => rank(x, front))).toEqual([0, 3]);
  });

  it("gives a screen to one slot when both `X` and `X-dark` have one, and leaves an older section's rows by state", () => {
    const list = rows([moved('v/home-dark-visual-webkit-linux.png', 0.2)]);
    const md = renderTable({ rows: list, links: new Map(), base: BASE, repo: REPO, minor: 0.001 });
    const section = { section: md } as NonNullable<ReturnType<typeof parseUpload>>;
    const slot = (n: string) => `<!-- describe:visual-review:${n} -->\n<!-- /describe:visual-review:${n} -->`;
    const out = withSections(`${slot('home')}\n\n${slot('home-dark')}`, new Map([['visual-review', section]]));
    expect(out.match(/<b>home<\/b>/g)).toHaveLength(1);
    const old = withSections(
      slot('home-dark'),
      new Map([
        [
          'visual-review',
          {
            section: [
              '<!-- describe-part:head -->',
              'Visual changes: 2',
              '<!-- describe-part:header:big -->',
              '| H |',
              '|---|',
              '<!-- describe-part:big:home -->',
              '| light row |',
              '<!-- describe-part:big:home-dark -->',
              '| dark row |',
            ].join('\n'),
          } as NonNullable<ReturnType<typeof parseUpload>>,
        ],
      ]),
    );
    const slotText = old.slice(0, old.indexOf('<!-- describe:visual-review -->'));
    expect(slotText).toContain('dark row');
    expect(slotText).not.toContain('light row');
  });
});

describe('rank', () => {
  const rankOf = (list: Change[], columns: (typeof APPS)[keyof typeof APPS]) => {
    const rows = lines(list, columns);
    const front = frontOf(rows);
    return Object.fromEntries(rows.map((l) => [l.label, rank(l, front)]));
  };

  it('puts a new phone shot up front first, then other new ones up front, changed ones, then the folds', () => {
    expect(
      rankOf(
        [
          added('v/a-dark-visual-phone-webkit-linux.png'),
          added('v/a-dark-visual-webkit-linux.png'),
          added('v/a-visual-webkit-linux.png'),
          moved('v/b-dark-visual-webkit-linux.png', 0.5),
          moved('v/b-visual-webkit-linux.png', 0.4),
        ],
        APPS.BoardGames,
      ),
    ).toEqual({
      'a-dark, phone': 0,
      'a-dark, desktop': 1,
      'a, desktop': 3,
      'b-dark, desktop': 2,
      'b, desktop': 4,
    });
  });
});

describe('pick, over the limit', () => {
  it('changes nothing when every picture fits', () => {
    for (const columns of Object.values(APPS)) {
      const rows = lines([...changes, small, ...boardGames('scores', added)], columns);
      expect(pick(rows)).toEqual(allPictures(rows));
      expect(leftOut(rows, pick(rows))).toEqual([]);
    }
  });

  it('gives the new shots their pictures first: dark phone, then dark desktop, then the changes', () => {
    const rows = lines([...many(20), ...boardGames('zz-new', added)], APPS.BoardGames);
    expect(allPictures(rows).length).toBeGreaterThan(UPLOAD_LIMIT);
    const picked = pick(rows).map(keyOf);
    expect(picked).toHaveLength(UPLOAD_LIMIT);
    // zz-new has no dark phone shot, so its dark desktop is the one new shot up front.
    expect(picked.slice(0, 1)).toEqual(['after:v/zz-new-dark-visual-webkit-linux.png']);
    // Then each changed screen's dark row whole: after, before and diff.
    expect(picked.slice(1, 4)).toEqual([
      'after:v/s00-dark-visual-webkit-linux.png',
      'before:v/s00-dark-visual-webkit-linux.png',
      'diff:v/s00-dark-visual-webkit-linux.png',
    ]);
  });

  it("takes a screen's dark phone with its dark desktop, largest screen first, however each row's own change compares", () => {
    const rows = lines(
      [
        moved('v/a-dark-visual-webkit-linux.png', 0.9),
        moved('v/a-dark-visual-phone-webkit-linux.png', 0.05),
        moved('v/b-dark-visual-webkit-linux.png', 0.5),
        moved('v/b-dark-visual-phone-webkit-linux.png', 0.45),
        moved('v/c-dark-visual-webkit-linux.png', 0.6),
        moved('v/c-dark-visual-phone-webkit-linux.png', 0.01),
      ],
      APPS.BoardGames,
    );
    const rowsOf = (limit: number) =>
      [...new Set(pick(rows, limit).map((p) => p.file))].filter((f) => f.includes('-dark-'));
    // Six pictures are two whole rows: the largest screen's phone, then its desktop.
    expect(rowsOf(6)).toEqual(['v/a-dark-visual-phone-webkit-linux.png', 'v/a-dark-visual-webkit-linux.png']);
    // Twelve are four: the next screen by its largest row is c, then its phone before its desktop.
    expect(rowsOf(12)).toEqual([
      'v/a-dark-visual-phone-webkit-linux.png',
      'v/a-dark-visual-webkit-linux.png',
      'v/c-dark-visual-phone-webkit-linux.png',
      'v/c-dark-visual-webkit-linux.png',
    ]);
  });

  it('keeps no more than the limit, and cuts the row that crosses it to its first pictures', () => {
    const rows = lines(many(20), APPS.BoardGames);
    const picked = pick(rows);
    expect(picked).toHaveLength(UPLOAD_LIMIT);
    // 50 = 16 whole dark rows (48) and the first two pictures of the 17th.
    expect(picked.at(-1)).toEqual({ file: 'v/s16-dark-visual-webkit-linux.png', side: 'before' });
  });

  it('names the screens none of whose rows has a picture', () => {
    const rows = lines(many(20), APPS.BoardGames);
    const left = leftOut(rows, pick(rows));
    // Screens 17 to 19 have nothing up front kept; every folded light row goes too.
    expect(left).toEqual(['s17', 's18', 's19']);
  });
});

describe('renderTable, over the limit', () => {
  const rows = lines([...many(20), ...boardGames('zz-new', added)], APPS.BoardGames);
  const picked = pick(rows);
  const links = new Map(picked.map((p) => [keyOf(p), `https://u/${keyOf(p)}`]));
  const left = leftOut(rows, picked);
  const needed = allPictures(rows).length;
  const runUrl = 'https://github.com/jbhirsh/app/actions/runs/7';
  const md = renderTable({
    rows,
    links,
    base: BASE,
    repo: REPO,
    minor: 0.001,
    left,
    needed,
    runUrl,
  });

  it('says how many pictures are not shown, in what order, and links the full set, in one line', () => {
    expect(md).toContain('Visual changes: 21 screens changed');
    expect(md).toContain(
      `**${needed - UPLOAD_LIMIT} pictures not shown.** GitHub attaches 50 a run, so new screens come first, dark phone then dark desktop, then the largest changes. [Full set of screenshots](${runUrl}).`,
    );
    expect(md.indexOf('pictures not shown')).toBeLessThan(md.indexOf('| Before |'));
  });

  it('gives a screen with no picture a line of its own, saying so where it is', () => {
    expect(md).toMatch(/<b>s19<\/b> · [^\n]*\n\nNot shown, too many pictures\./);
    expect(md).not.toContain('No picture at all');
    expect(md).toContain('<b>zz-new</b>');
    expect(md).toContain('<b>s00</b>');
  });

  it('counts the screens when nothing is over the limit but a screen has no picture', () => {
    const one = renderTable({
      rows,
      links,
      base: BASE,
      repo: REPO,
      minor: 0.001,
      left: ['s19'],
      needed: 40,
    });
    expect(one).toContain('**1 screen not shown.**');
    expect(one).not.toContain('Full set');
  });

  it('lists 20 screens with no picture at most, then counts the rest', () => {
    const lots = lines(many(100), APPS.BoardGames);
    const all = leftOut(lots, []);
    const text = renderTable({
      rows: lots,
      links: new Map(),
      base: BASE,
      repo: REPO,
      minor: 0.001,
      left: all,
      needed: 900,
    });
    expect(text).toContain('80 more screens with no picture not listed.');
    expect(text.match(/Not shown, too many pictures\./g)).toHaveLength(20);
  });

  it('escapes a name it shows', () => {
    const odd = [{ label: 'a|b @x', width: 300, change: added('a.png') }];
    const text = renderTable({
      rows: odd,
      links: new Map(),
      base: BASE,
      repo: REPO,
      minor: 0.001,
      left: ['a|b @x'],
      needed: 51,
    });
    expect(text).toContain('<b>a&#124;b &#64;x</b>');
  });

  it('counts every screen, and tells how small the largest minor change shown is', () => {
    const minors = [0.0009, 0.0008].map((ratio, i) => ({
      ...small,
      file: `m/m${i}-mobile-linux.png`,
      ratio,
    }));
    const r = lines(minors, columns);
    const text = renderTable({
      rows: r,
      links: new Map(),
      base: BASE,
      repo: REPO,
      minor: 0.001,
      left: ['m0'],
      needed: 51,
    });
    expect(text).toContain('2 screens changed, all minor edge differences');
    expect(text).toContain('<!-- describe-part:fold:open -->');
  });
});

describe('a result that fits, in each app', () => {
  /** A few shots in an app's columns: moved, new, gone and a minor one. */
  const result = (columns: (typeof APPS)[keyof typeof APPS]) => {
    const file = (column: number, state: string) => `v/${columns[column].file[0].replace('{state}', state)}`;
    return lines(
      [
        { ...moved(file(1, 'about'), 1), resized: true },
        moved(file(0, 'home'), 0.2),
        moved(file(1, 'home'), 0.1),
        added(file(0, 'scores-dark')),
        added(file(1, 'scores-dark')),
        { file: file(1, 'rules'), kind: 'removed', after: '' },
        { ...small, file: file(0, 'menu') },
      ],
      columns,
    );
  };
  const render = (rows: Line[]) =>
    renderTable({
      rows,
      links: new Map(pick(rows).map((p) => [keyOf(p), `https://u/${keyOf(p)}`])),
      base: BASE,
      repo: REPO,
      minor: 0.001,
      left: leftOut(rows, pick(rows)),
      needed: allPictures(rows).length,
    });

  it("writes BoardGames' table, dark views up front (ci#225)", () => {
    expect(render(result(APPS.BoardGames))).toMatchInlineSnapshot(`
      "<!-- describe-part:head -->
      Visual changes: 5 screens changed (1 new, 3 modified, 1 removed) · compared with main at [\`0123456\`](https://github.com/jbhirsh/app/commit/0123456789abcdef0123456789abcdef01234567)

      <!-- describe-part:big:about -->
      <b>about</b> · resized

      | Before | After | Diff |
      |---|---|---|
      | <img src="https://u/before:v/about-visual-webkit-linux.png" alt="about, desktop, before" width="300"> | <img src="https://u/after:v/about-visual-webkit-linux.png" alt="about, desktop, after" width="300"> | <img src="https://u/diff:v/about-visual-webkit-linux.png" alt="about, desktop, diff" width="300"> |

      <!-- describe-part:big:rules -->
      <b>rules</b> · removed

      | Before | After | Diff |
      |---|---|---|
      | <img src="https://u/before:v/rules-visual-webkit-linux.png" alt="rules, desktop, before" width="300"> | removed | – |

      <!-- describe-part:big:scores -->
      <b>scores</b> · new

      <table><tr><td valign="top"><img src="https://u/after:v/scores-dark-visual-phone-webkit-linux.png" alt="scores-dark, phone, after" width="300"></td><td valign="top"><img src="https://u/after:v/scores-dark-visual-webkit-linux.png" alt="scores-dark, desktop, after" width="300"></td></tr></table>

      <!-- describe-part:big:home -->
      <b>home</b> · phone 20%, desktop 10%

      | Before | After | Diff |
      |---|---|---|
      | <img src="https://u/before:v/home-visual-phone-webkit-linux.png" alt="home, phone, before" width="300"> | <img src="https://u/after:v/home-visual-phone-webkit-linux.png" alt="home, phone, after" width="300"> | <img src="https://u/diff:v/home-visual-phone-webkit-linux.png" alt="home, phone, diff" width="300"> |
      | <img src="https://u/before:v/home-visual-webkit-linux.png" alt="home, desktop, before" width="300"> | <img src="https://u/after:v/home-visual-webkit-linux.png" alt="home, desktop, after" width="300"> | <img src="https://u/diff:v/home-visual-webkit-linux.png" alt="home, desktop, diff" width="300"> |

      <!-- describe-part:minor:menu -->
      <b>menu</b> · 0.04%

      | Where | Zoom: before, after, diff |
      |---|---|
      | <img src="https://u/where:v/menu-visual-phone-webkit-linux.png" alt="menu, phone, where" width="160"> | <img src="https://u/zoom:v/menu-visual-phone-webkit-linux.png" alt="menu, phone, zoom" width="660"> |

      <!-- describe-part:fold:closed -->
      Minor edge differences (under 0.1%)"
    `);
  });

  it("writes sift's table, dark views up front (ci#225)", () => {
    expect(render(result(APPS.sift))).toMatchInlineSnapshot(`
      "<!-- describe-part:head -->
      Visual changes: 5 screens changed (1 new, 3 modified, 1 removed) · compared with main at [\`0123456\`](https://github.com/jbhirsh/app/commit/0123456789abcdef0123456789abcdef01234567)

      <!-- describe-part:big:about -->
      <b>about</b> · resized

      | Before | After | Diff |
      |---|---|---|
      | <img src="https://u/before:v/dark-about.png" alt="about, dark, before" width="220"> | <img src="https://u/after:v/dark-about.png" alt="about, dark, after" width="220"> | <img src="https://u/diff:v/dark-about.png" alt="about, dark, diff" width="220"> |

      <!-- describe-part:big:rules -->
      <b>rules</b> · removed

      | Before | After | Diff |
      |---|---|---|
      | <img src="https://u/before:v/dark-rules.png" alt="rules, dark, before" width="220"> | removed | – |

      <!-- describe-part:big:scores -->
      <b>scores</b> · new

      <table><tr><td valign="top"><img src="https://u/after:v/dark-scores-dark.png" alt="scores-dark, dark, after" width="220"></td><td valign="top"><img src="https://u/after:v/light-scores-dark.png" alt="scores-dark, light, after" width="220"></td></tr></table>

      <!-- describe-part:big:home -->
      <b>home</b> · 10%

      | Before | After | Diff |
      |---|---|---|
      | <img src="https://u/before:v/dark-home.png" alt="home, dark, before" width="220"> | <img src="https://u/after:v/dark-home.png" alt="home, dark, after" width="220"> | <img src="https://u/diff:v/dark-home.png" alt="home, dark, diff" width="220"> |

      <details><summary>Other views (1)</summary>

      | Before | After | Diff |
      |---|---|---|
      | <img src="https://u/before:v/light-home.png" alt="home, light, before" width="220"> | <img src="https://u/after:v/light-home.png" alt="home, light, after" width="220"> | <img src="https://u/diff:v/light-home.png" alt="home, light, diff" width="220"> |

      </details>

      <!-- describe-part:minor:menu -->
      <b>menu</b> · 0.04%

      | Where | Zoom: before, after, diff |
      |---|---|
      | <img src="https://u/where:v/light-menu.png" alt="menu, light, where" width="160"> | <img src="https://u/zoom:v/light-menu.png" alt="menu, light, zoom" width="660"> |

      <!-- describe-part:fold:closed -->
      Minor edge differences (under 0.1%)"
    `);
  });

  it("writes fog-and-frontier's table, dark views up front (ci#225)", () => {
    expect(render(result(APPS.fog))).toMatchInlineSnapshot(`
      "<!-- describe-part:head -->
      Visual changes: 5 screens changed (1 new, 3 modified, 1 removed) · compared with main at [\`0123456\`](https://github.com/jbhirsh/app/commit/0123456789abcdef0123456789abcdef01234567)

      <!-- describe-part:big:about -->
      <b>about</b> · resized

      | Before | After | Diff |
      |---|---|---|
      | <img src="https://u/before:v/about-desktop-linux.png" alt="about, desktop, before" width="300"> | <img src="https://u/after:v/about-desktop-linux.png" alt="about, desktop, after" width="300"> | <img src="https://u/diff:v/about-desktop-linux.png" alt="about, desktop, diff" width="300"> |

      <!-- describe-part:big:rules -->
      <b>rules</b> · removed

      | Before | After | Diff |
      |---|---|---|
      | <img src="https://u/before:v/rules-desktop-linux.png" alt="rules, desktop, before" width="300"> | removed | – |

      <!-- describe-part:big:scores -->
      <b>scores</b> · new

      <table><tr><td valign="top"><img src="https://u/after:v/scores-dark-mobile-linux.png" alt="scores-dark, mobile, after" width="200"></td><td valign="top"><img src="https://u/after:v/scores-dark-desktop-linux.png" alt="scores-dark, desktop, after" width="300"></td></tr></table>

      <!-- describe-part:big:home -->
      <b>home</b> · phone 20%, desktop 10%

      | Before | After | Diff |
      |---|---|---|
      | <img src="https://u/before:v/home-mobile-linux.png" alt="home, mobile, before" width="200"> | <img src="https://u/after:v/home-mobile-linux.png" alt="home, mobile, after" width="200"> | <img src="https://u/diff:v/home-mobile-linux.png" alt="home, mobile, diff" width="200"> |
      | <img src="https://u/before:v/home-desktop-linux.png" alt="home, desktop, before" width="300"> | <img src="https://u/after:v/home-desktop-linux.png" alt="home, desktop, after" width="300"> | <img src="https://u/diff:v/home-desktop-linux.png" alt="home, desktop, diff" width="300"> |

      <!-- describe-part:minor:menu -->
      <b>menu</b> · 0.04%

      | Where | Zoom: before, after, diff |
      |---|---|
      | <img src="https://u/where:v/menu-mobile-linux.png" alt="menu, mobile, where" width="160"> | <img src="https://u/zoom:v/menu-mobile-linux.png" alt="menu, mobile, zoom" width="660"> |

      <!-- describe-part:fold:closed -->
      Minor edge differences (under 0.1%)"
    `);
  });

  it('keeps the order at exactly the limit, though rank would change it', () => {
    const rows = result(APPS.BoardGames);
    const all = allPictures(rows);
    expect(pick(rows, all.length)).toEqual(all);
    expect(pick(rows, all.length - 1)).not.toEqual(all.slice(0, -1));
  });
});

describe('shownWidth', () => {
  const row = (size?: { width: number; height: number }) =>
    ({
      label: 'x',
      width: 300,
      change: { file: 'x.png', kind: 'added', after: 'a', size },
    }) as Line;
  it('keeps the column width when the size is unknown', () => {
    expect(shownWidth(row())).toBe(300);
  });
  it('keeps the column width for a size with no width or no height', () => {
    expect(shownWidth(row({ width: 0, height: 700 }))).toBe(300);
    expect(shownWidth(row({ width: 1280, height: 0 }))).toBe(300);
    expect(shownWidth(row({ width: 402, height: 0 }))).toBe(300);
  });
  it('counts a screen of 768px as a desktop, and one of 767px as a phone', () => {
    expect(shownWidth(row({ width: 768, height: 800 }))).toBe(420);
    expect(shownWidth(row({ width: 767, height: 800 }))).toBe(300);
    expect(shownWidth(row({ width: 768, height: 20000 }))).toBe(300);
    expect(shownWidth(row({ width: 767, height: 20000 }))).toBe(200);
  });
  it('keeps a phone of ordinary height at the column width', () => {
    expect(shownWidth(row({ width: 402, height: 700 }))).toBe(300);
  });
  it('narrows a very tall screen so it is never over 560px tall', () => {
    expect(shownWidth(row({ width: 402, height: 874 }))).toBe(257);
    expect(shownWidth(row({ width: 402, height: 2500 }))).toBe(200);
  });
  it('keeps a very tall desktop page readable instead of a strip', () => {
    expect(shownWidth(row({ width: 1280, height: 3840 }))).toBe(300);
    expect(shownWidth(row({ width: 1280, height: 20000 }))).toBe(300);
  });
  it('shows a desktop wider than a phone so its text reads', () => {
    expect(shownWidth(row({ width: 1280, height: 800 }))).toBe(420);
  });
});

describe('phoneless', () => {
  const added = (file: string): Change => ({ file, kind: 'added', after: 'a' });
  it('names a new screen shot on a desktop and not on a phone', () => {
    const rows = lines(
      [added('m/both-desktop-linux.png'), added('m/both-mobile-linux.png'), added('m/wide-desktop-linux.png')],
      columns,
    );
    expect(phoneless(rows, columns)).toEqual(['wide']);
  });

  it('counts a phone shot of the other theme as the same screen', () => {
    const rows = lines([added('m/a-dark-desktop-linux.png'), added('m/a-dark-mobile-linux.png')], columns);
    expect(phoneless(rows, columns)).toEqual([]);
  });

  it("leaves out the crawl's shots, which exist only in the projects that offer the state", () => {
    const rows = lines(
      [
        added('m/coverage.spec.ts-snapshots/panel-desktop-linux.png'),
        added('coverage.spec.ts-snapshots/root-desktop-linux.png'),
        added('m/visual.spec.ts-snapshots/wide-desktop-linux.png'),
        added('m/mycoverage.spec.ts-snapshots/other-desktop-linux.png'),
      ],
      columns,
    );
    expect(phoneless(rows, columns)).toEqual(['other', 'wide']);
  });

  it('leaves a screen that only changed, and an app whose columns have no phone, alone', () => {
    const changed: Change = {
      file: 'm/old-desktop-linux.png',
      kind: 'changed',
      ratio: 0.2,
      after: 'b',
    };
    expect(phoneless(lines([changed], columns), columns)).toEqual([]);
    const themes = [
      { label: 'Light', file: ['{state}-light.png'] },
      { label: 'Dark', file: ['{state}-dark.png'] },
    ];
    expect(phoneless(lines([added('m/x-light.png')], themes), themes)).toEqual([]);
    const noDesktop = [columns[0], { label: 'Dark', file: ['{state}-dark-linux.png'] }];
    expect(phoneless(lines([added('m/wide-desktop-linux.png')], noDesktop), noDesktop)).toEqual([]);
  });
});

describe('the before-and-after page', () => {
  const render = (page: boolean) =>
    renderTable({ rows: lines(changes, columns), links: new Map(), base: BASE, repo: REPO, minor: 0.001, page });

  it('leaves a mark for its link only when one is asked for', () => {
    expect(render(true)).toContain(PAGE_MARK);
    expect(render(false)).not.toContain(PAGE_MARK);
  });

  it('links the page and the day it goes, or the run only when pictures were left out', () => {
    expect(pageLine('o/r', { run: 1, artifact: 2, until: '2027-03-01' })).toBe(
      '**[Every screen, before and after](https://github.com/o/r/actions/runs/1/artifacts/2)** (works until Mar 1).',
    );
    expect(noPageLine({ over: false, runUrl: 'u' })).toBe('');
    expect(noPageLine({ over: true, runUrl: 'u' })).toBe('[Full set of screenshots](u).');
  });
});
