import { describe, expect, it } from 'vitest';
import { parseUpload, SECTION, uploadMarker, withSections } from '../describe/describe.ts';
import {
  UPLOAD_LIMIT,
  allPictures,
  isMinor,
  keyOf,
  leftOut,
  lines,
  pick,
  rank,
  renderTable,
  share,
  summary,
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
const keysOf = (md: string) =>
  [...md.matchAll(/^<!-- describe-part:(\S+) -->$/gm)].map((m) => m[1]);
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

describe('share', () => {
  it('names a share briefly', () => {
    expect([0.5, 0.0655, 0.012, 0.0007, 0.00001].map(share)).toEqual([
      '50%',
      '6.6%',
      '1.2%',
      '0.07%',
      '<0.01%',
    ]);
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

  it('says every change is minor and how small the most is', () => {
    const md = rend([small]);
    expect(md).toContain('1 screen changed, all minor edge differences');
    expect(md).toContain('The most is 0.04%, about 129 pixels of a 402×800 screen.');
    expect(md).toContain('Largest first. The outline shows where on the screen.');
  });

  it('has no such line when nothing is minor, and counts the screens left out', () => {
    expect(rend(changes)).not.toContain('The most is');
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

  it('shows a big row as before, after and diff, the share under its name', () => {
    const md = render(changes);
    expect(md).toContain('Visual changes: 3 screens changed · compared with main at');
    expect(md).toContain(
      '| <b>trips, mobile</b><br><sub>20%</sub> | <img src="https://u/before:m/trips-mobile-linux.png"',
    );
    expect(md).toContain('| <b>new, mobile</b><br><sub>new</sub> | new | <img');
    expect(md).toMatch(
      /\| <b>odd\.png<\/b><br><sub>removed<\/sub> \| <img [^|]*> \| removed \| – \|/,
    );
    expect(md).toContain('| <img src="https://u/diff:m/trips-desktop-linux.png"');
    expect(md).toContain('| Screen | Before | After | Diff |');
    expect(md).toContain('<!-- describe-part:fold:closed -->');
  });

  it('shows a minor row as where it is and a zoom, and the fold starts closed beside big ones', () => {
    const md = render([small, ...changes]);
    expect(md).toContain('| Screen | Where | Zoom: before, after, diff |');
    expect(md).toContain(
      '| <b>menu, mobile</b><br><sub>0.04%</sub> | <img src="https://u/where:m/menu-mobile-linux.png"',
    );
    expect(md).toContain('alt="menu, mobile, zoom" width="660"');
    expect(md).toContain('<!-- describe-part:fold:closed -->\nMinor edge differences (under 0.1%)');
  });

  it('starts the fold open when every change is minor, and shows a large one as its diff', () => {
    const md = render([{ ...small, look: { ...LOOK, large: true } }]);
    expect(md).toContain('<!-- describe-part:fold:open -->');
    expect(md).toMatch(
      /\| <img [^|]*where[^|]*> \| <img src="https:\/\/u\/diff:m\/menu-mobile-linux.png"/,
    );
  });

  it('says when a picture was left out', () => {
    const rows = lines([changes[2]], columns);
    const md = renderTable({ rows, links: new Map(), base: BASE, repo: REPO, minor: 0.001 });
    expect(md).toContain('not shown (too many pictures)');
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

  it("writes the summary, each table's header and a part of rows a screen", () => {
    const md = render([small, ...changes]);
    expect(keysOf(md)).toEqual([
      'head',
      'header:big',
      'big:new',
      'big',
      'big:trips',
      'header:minor',
      'minor:menu',
      'fold:closed',
    ]);
  });

  it('counts screens, not their sizes, and merges a state in two folders into one part', () => {
    const rows = lines(changes, columns);
    const twice = [
      ...rows,
      { ...rows[2], change: { ...rows[2].change, file: 'other/trips-mobile-linux.png' } },
    ];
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
    expect(keysOf(md)).toEqual(['head', 'header:big', 'big', 'big:ok', 'fold:closed']);
    expect(md).not.toContain('<x>');
  });
});

describe('renderTable, written by describe', () => {
  const rows = lines([small, ...changes], columns);
  const links = new Map(
    pick(rows).map((p) => [
      keyOf(p),
      `https://github.com/user-attachments/assets/${'a'.repeat(12)}`,
    ]),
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
  const slot = (state: string) =>
    `<!-- describe:visual-review:${state} -->\n<!-- /describe:visual-review:${state} -->`;

  it('takes a section describe accepts', () => {
    expect(upload).not.toBeNull();
  });

  it('puts a screen under its change with one header a table, the rest after the summary', () => {
    const out = write(`1. Trips.\n\n${slot('trips')}\n\n2. More.`);
    expect(out.indexOf('<b>trips, mobile</b>')).toBeLessThan(out.indexOf('2. More.'));
    expect(out.indexOf('2. More.')).toBeLessThan(out.indexOf('Visual changes: 4 screens changed'));
    expect(out.match(/<b>trips, mobile<\/b>/g)).toHaveLength(1);
    expect(out).not.toContain('describe-part');
    // The slot's table has its own header; the leftovers one more.
    expect(out.match(/\| Screen \| Before \| After \| Diff \|/g)).toHaveLength(2);
  });

  it("puts the rows no slot took in the bot's block, the minor ones in a fold with their count", () => {
    const out = write(`1. Trips.\n\n${slot('trips')}`);
    expect(out).toContain('_Not placed under a change yet._');
    expect(out).toContain(
      '<details><summary>Minor edge differences (under 0.1%): 1 screen</summary>',
    );
    expect(out.indexOf('Not placed')).toBeLessThan(out.indexOf('<details>'));
  });

  it('writes the same description again, and takes the fold away once its screens are placed', () => {
    const body = `${slot('trips')}\n\n${slot('menu')}`;
    const once = write(body);
    expect(write(once)).toBe(once);
    expect(once).not.toContain('Minor edge differences (under 0.1%): ');
    expect(once).not.toContain('<details><summary>Minor');
    expect(once).toContain('| Screen | Where | Zoom: before, after, diff |');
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
    expect(out).toContain(
      '<details open><summary>Minor edge differences (under 0.1%): 1 screen</summary>',
    );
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
  make(`v/${state}-light-visual-phone-webkit-linux.png`),
  make(`v/${state}-light-visual-webkit-linux.png`),
  make(`v/${state}-dark-visual-webkit-linux.png`),
];
/** `n` changed BoardGames states, largest first, each in its three shots. */
const many = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    boardGames(`s${String(i).padStart(2, '0')}`, (f) => moved(f, 0.5 - i / 1000)),
  ).flat();

describe('rank', () => {
  const rankOf = (list: Change[], columns: (typeof APPS)[keyof typeof APPS]) =>
    Object.fromEntries(lines(list, columns).map((l) => [l.label, rank(l)]));

  it("puts a new shot that is dark or a phone's first, then other new shots, then the rest", () => {
    expect(rankOf(boardGames('scores', added), APPS.BoardGames)).toEqual({
      'scores-dark, desktop': 0,
      'scores-light, phone': 0,
      'scores-light, desktop': 1,
    });
    expect(rankOf([added('dark-queue.png'), added('light-queue.png')], APPS.sift)).toEqual({
      'queue, dark': 0,
      'queue, light': 1,
    });
    expect(rankOf([added('m-mobile-linux.png'), added('m-desktop-linux.png')], APPS.fog)).toEqual({
      'm, mobile': 0,
      'm, desktop': 1,
    });
    expect(rankOf([added('odd.png'), moved('m-mobile-linux.png', 0.1)], APPS.fog)).toEqual({
      'odd.png': 1,
      'm, mobile': 2,
    });
  });

  it('reads whole words only', () => {
    expect(rankOf([added('v/darkroom-visual-webkit-linux.png')], APPS.BoardGames)).toEqual({
      'darkroom, desktop': 1,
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

  it('gives the new shots their pictures first, dark and phone before light desktop', () => {
    const rows = lines([...many(20), ...boardGames('zz-new', added)], APPS.BoardGames);
    expect(allPictures(rows).length).toBeGreaterThan(UPLOAD_LIMIT);
    const picked = pick(rows).map(keyOf);
    expect(picked).toHaveLength(UPLOAD_LIMIT);
    expect(picked.slice(0, 4)).toEqual([
      'after:v/zz-new-dark-visual-webkit-linux.png',
      'after:v/zz-new-light-visual-phone-webkit-linux.png',
      'after:v/zz-new-light-visual-webkit-linux.png',
      'after:v/s00-dark-visual-webkit-linux.png',
    ]);
    // Then today's order: the moved rows' afters, largest first, until the limit.
    const moved = rows.filter((r) => r.change.kind === 'changed').slice(0, 47);
    expect(picked.slice(3)).toEqual(moved.map((r) => `after:${r.change.file}`));
  });

  it('names the screens none of whose rows has a picture', () => {
    const rows = lines(many(20), APPS.BoardGames);
    // 60 rows, an after each first: the last 10 rows go without, and
    // s16-light keeps its desktop row's.
    const left = leftOut(rows, pick(rows));
    expect(left).toEqual([
      's17-dark',
      's17-light',
      's18-dark',
      's18-light',
      's19-dark',
      's19-light',
    ]);
  });

  it('keeps every row of a screen that has a picture in any of them', () => {
    const rows = lines(many(20), APPS.BoardGames);
    const picked = pick(rows);
    // The last picture picked is s16-light's desktop after; its phone row has none.
    expect(picked.at(-1)).toEqual({ file: 'v/s16-light-visual-webkit-linux.png', side: 'after' });
    expect(leftOut(rows, picked)).not.toContain('s16-light');
    expect(leftOut(rows, picked.slice(0, -1))).toContain('s16-light');
  });
});

describe('renderTable, over the limit', () => {
  const rows = lines([...many(20), ...boardGames('zz-new', added)], APPS.BoardGames);
  const picked = pick(rows);
  const links = new Map(picked.map((p) => [keyOf(p), `https://u/${keyOf(p)}`]));
  const left = leftOut(rows, picked);
  const needed = allPictures(rows).length;
  const md = renderTable({ rows, links, base: BASE, repo: REPO, minor: 0.001, left, needed });

  it('names the screens left out and says why, under the summary', () => {
    expect(md).toContain('Visual changes: 42 screens changed');
    expect(md).toContain(
      `**${left.length} screens left out:** these changes need ${needed} pictures and GitHub attaches 50 a run, so new screens come first, dark and phone ones before the rest, then the largest changes. No picture: `,
    );
    expect(md.indexOf('screens left out')).toBeLessThan(md.indexOf('| Screen |'));
  });

  it("takes a left-out screen's rows out of the tables, and keeps the others", () => {
    expect(md).not.toContain('<b>s19-dark, desktop</b>');
    expect(md).toContain('s19-dark (desktop)');
    expect(md).toContain('<b>zz-new-dark, desktop</b>');
    expect(md).toContain('<b>s00-light, phone</b>');
    expect(md).toMatch(
      /<b>s15-light, phone<\/b>[^\n]*\| not shown \(too many pictures\) \| not shown/,
    );
  });

  it('says 1 screen, and names 20 at most, then how many more', () => {
    const one = renderTable({
      rows,
      links,
      base: BASE,
      repo: REPO,
      minor: 0.001,
      left: ['s19-dark'],
      needed: 60,
    });
    expect(one).toContain('**1 screen left out:**');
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
    expect(text).toContain(', and 180 more.');
    // The sentence stays short however many screens are left out.
    const sentence = text.split('\n').find((l) => l.includes('left out')) ?? '';
    expect(sentence.length).toBeLessThan(1000);
    expect(text.match(/ \((desktop|desktop, phone)\)/g)).toHaveLength(20);
  });

  it('escapes the names it lists', () => {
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
    expect(text).toContain('No picture: a&#124;b &#64;x.');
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
    expect(text).toContain('The most is 0.08%');
    expect(text).toContain('<!-- describe-part:fold:open -->');
  });
});

describe('a result that fits, in each app', () => {
  /** A few shots in an app's columns: moved, new, gone and a minor one. */
  const result = (columns: (typeof APPS)[keyof typeof APPS]) => {
    const file = (column: number, state: string) =>
      `v/${columns[column].file[0].replace('{state}', state)}`;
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

  it("writes BoardGames' table as before ci#209", () => {
    expect(render(result(APPS.BoardGames))).toMatchInlineSnapshot(`
      "<!-- describe-part:head -->
      Visual changes: 5 screens changed · compared with main at [\`0123456\`](https://github.com/jbhirsh/app/commit/0123456789abcdef0123456789abcdef01234567)

      The most is 0.04%, about 129 pixels of a 402×800 screen. Largest first. The outline shows where on the screen.

      <!-- describe-part:header:big -->
      | Screen | Before | After | Diff |
      |---|---|---|---|

      <!-- describe-part:big:about -->
      | <b>about, desktop</b><br><sub>resized</sub> | <img src="https://u/before:v/about-visual-webkit-linux.png" alt="about, desktop, before" width="300"> | <img src="https://u/after:v/about-visual-webkit-linux.png" alt="about, desktop, after" width="300"> | <img src="https://u/diff:v/about-visual-webkit-linux.png" alt="about, desktop, diff" width="300"> |

      <!-- describe-part:big:rules -->
      | <b>rules, desktop</b><br><sub>removed</sub> | <img src="https://u/before:v/rules-visual-webkit-linux.png" alt="rules, desktop, before" width="300"> | removed | – |

      <!-- describe-part:big:scores-dark -->
      | <b>scores-dark, desktop</b><br><sub>new</sub> | new | <img src="https://u/after:v/scores-dark-visual-webkit-linux.png" alt="scores-dark, desktop, after" width="300"> | – |
      | <b>scores-dark, phone</b><br><sub>new</sub> | new | <img src="https://u/after:v/scores-dark-visual-phone-webkit-linux.png" alt="scores-dark, phone, after" width="300"> | – |

      <!-- describe-part:big:home -->
      | <b>home, phone</b><br><sub>20%</sub> | <img src="https://u/before:v/home-visual-phone-webkit-linux.png" alt="home, phone, before" width="300"> | <img src="https://u/after:v/home-visual-phone-webkit-linux.png" alt="home, phone, after" width="300"> | <img src="https://u/diff:v/home-visual-phone-webkit-linux.png" alt="home, phone, diff" width="300"> |
      | <b>home, desktop</b><br><sub>10%</sub> | <img src="https://u/before:v/home-visual-webkit-linux.png" alt="home, desktop, before" width="300"> | <img src="https://u/after:v/home-visual-webkit-linux.png" alt="home, desktop, after" width="300"> | <img src="https://u/diff:v/home-visual-webkit-linux.png" alt="home, desktop, diff" width="300"> |

      <!-- describe-part:header:minor -->
      | Screen | Where | Zoom: before, after, diff |
      |---|---|---|

      <!-- describe-part:minor:menu -->
      | <b>menu, phone</b><br><sub>0.04%</sub> | <img src="https://u/where:v/menu-visual-phone-webkit-linux.png" alt="menu, phone, where" width="160"> | <img src="https://u/zoom:v/menu-visual-phone-webkit-linux.png" alt="menu, phone, zoom" width="660"> |

      <!-- describe-part:fold:closed -->
      Minor edge differences (under 0.1%)"
    `);
  });

  it("writes sift's table as before ci#209", () => {
    expect(render(result(APPS.sift))).toMatchInlineSnapshot(`
      "<!-- describe-part:head -->
      Visual changes: 5 screens changed · compared with main at [\`0123456\`](https://github.com/jbhirsh/app/commit/0123456789abcdef0123456789abcdef01234567)

      The most is 0.04%, about 129 pixels of a 402×800 screen. Largest first. The outline shows where on the screen.

      <!-- describe-part:header:big -->
      | Screen | Before | After | Diff |
      |---|---|---|---|

      <!-- describe-part:big:about -->
      | <b>about, dark</b><br><sub>resized</sub> | <img src="https://u/before:v/dark-about.png" alt="about, dark, before" width="220"> | <img src="https://u/after:v/dark-about.png" alt="about, dark, after" width="220"> | <img src="https://u/diff:v/dark-about.png" alt="about, dark, diff" width="220"> |

      <!-- describe-part:big:rules -->
      | <b>rules, dark</b><br><sub>removed</sub> | <img src="https://u/before:v/dark-rules.png" alt="rules, dark, before" width="220"> | removed | – |

      <!-- describe-part:big:scores-dark -->
      | <b>scores-dark, dark</b><br><sub>new</sub> | new | <img src="https://u/after:v/dark-scores-dark.png" alt="scores-dark, dark, after" width="220"> | – |
      | <b>scores-dark, light</b><br><sub>new</sub> | new | <img src="https://u/after:v/light-scores-dark.png" alt="scores-dark, light, after" width="220"> | – |

      <!-- describe-part:big:home -->
      | <b>home, light</b><br><sub>20%</sub> | <img src="https://u/before:v/light-home.png" alt="home, light, before" width="220"> | <img src="https://u/after:v/light-home.png" alt="home, light, after" width="220"> | <img src="https://u/diff:v/light-home.png" alt="home, light, diff" width="220"> |
      | <b>home, dark</b><br><sub>10%</sub> | <img src="https://u/before:v/dark-home.png" alt="home, dark, before" width="220"> | <img src="https://u/after:v/dark-home.png" alt="home, dark, after" width="220"> | <img src="https://u/diff:v/dark-home.png" alt="home, dark, diff" width="220"> |

      <!-- describe-part:header:minor -->
      | Screen | Where | Zoom: before, after, diff |
      |---|---|---|

      <!-- describe-part:minor:menu -->
      | <b>menu, light</b><br><sub>0.04%</sub> | <img src="https://u/where:v/light-menu.png" alt="menu, light, where" width="160"> | <img src="https://u/zoom:v/light-menu.png" alt="menu, light, zoom" width="660"> |

      <!-- describe-part:fold:closed -->
      Minor edge differences (under 0.1%)"
    `);
  });

  it("writes fog-and-frontier's table as before ci#209", () => {
    expect(render(result(APPS.fog))).toMatchInlineSnapshot(`
      "<!-- describe-part:head -->
      Visual changes: 5 screens changed · compared with main at [\`0123456\`](https://github.com/jbhirsh/app/commit/0123456789abcdef0123456789abcdef01234567)

      The most is 0.04%, about 129 pixels of a 402×800 screen. Largest first. The outline shows where on the screen.

      <!-- describe-part:header:big -->
      | Screen | Before | After | Diff |
      |---|---|---|---|

      <!-- describe-part:big:about -->
      | <b>about, desktop</b><br><sub>resized</sub> | <img src="https://u/before:v/about-desktop-linux.png" alt="about, desktop, before" width="300"> | <img src="https://u/after:v/about-desktop-linux.png" alt="about, desktop, after" width="300"> | <img src="https://u/diff:v/about-desktop-linux.png" alt="about, desktop, diff" width="300"> |

      <!-- describe-part:big:rules -->
      | <b>rules, desktop</b><br><sub>removed</sub> | <img src="https://u/before:v/rules-desktop-linux.png" alt="rules, desktop, before" width="300"> | removed | – |

      <!-- describe-part:big:scores-dark -->
      | <b>scores-dark, desktop</b><br><sub>new</sub> | new | <img src="https://u/after:v/scores-dark-desktop-linux.png" alt="scores-dark, desktop, after" width="300"> | – |
      | <b>scores-dark, mobile</b><br><sub>new</sub> | new | <img src="https://u/after:v/scores-dark-mobile-linux.png" alt="scores-dark, mobile, after" width="200"> | – |

      <!-- describe-part:big:home -->
      | <b>home, mobile</b><br><sub>20%</sub> | <img src="https://u/before:v/home-mobile-linux.png" alt="home, mobile, before" width="200"> | <img src="https://u/after:v/home-mobile-linux.png" alt="home, mobile, after" width="200"> | <img src="https://u/diff:v/home-mobile-linux.png" alt="home, mobile, diff" width="200"> |
      | <b>home, desktop</b><br><sub>10%</sub> | <img src="https://u/before:v/home-desktop-linux.png" alt="home, desktop, before" width="300"> | <img src="https://u/after:v/home-desktop-linux.png" alt="home, desktop, after" width="300"> | <img src="https://u/diff:v/home-desktop-linux.png" alt="home, desktop, diff" width="300"> |

      <!-- describe-part:header:minor -->
      | Screen | Where | Zoom: before, after, diff |
      |---|---|---|

      <!-- describe-part:minor:menu -->
      | <b>menu, mobile</b><br><sub>0.04%</sub> | <img src="https://u/where:v/menu-mobile-linux.png" alt="menu, mobile, where" width="160"> | <img src="https://u/zoom:v/menu-mobile-linux.png" alt="menu, mobile, zoom" width="660"> |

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
