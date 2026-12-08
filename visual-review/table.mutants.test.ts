import { describe, expect, it } from 'vitest';
import { frontOf, phoneless, renderTable, share } from './table.ts';
import type { Change } from './compare.ts';
import type { Look } from './zoom.ts';
import type { Line } from './table.ts';

const REPO = 'jbhirsh/app';
const BASE = '0123456789abcdef0123456789abcdef01234567';
const DIFF = Buffer.from('d');
const LOOK: Look = {
  places: [{ x: 10, y: 10, w: 20, h: 12 }],
  zoom: { x: 2, y: 2, w: 36, h: 30 },
  scale: 6,
  large: false,
  width: 402,
  height: 800,
};

/** A row of a paired screen. */
const row = (state: string, size: string, change: Partial<Change> = {}): Line => ({
  label: `${state}, ${size}`,
  width: 300,
  state,
  size,
  change: {
    file: `${state}-${size}.png`,
    kind: 'changed',
    ratio: 0.1,
    diff: DIFF,
    after: 'x',
    ...change,
  },
});
const added = { kind: 'added', diff: undefined } as const;
const minor = { ratio: 0.0004, look: LOOK } as const;
/** Links for these sides of a row's file. */
const linked = (rows: Line[], sides: string[] = ['before', 'after', 'diff', 'where', 'zoom']) =>
  new Map(
    rows.flatMap((r) =>
      sides.map((s) => [`${s}:${r.change.file}`, `https://u/${s}/${r.change.file}`]),
    ),
  );
const render = (rows: Line[], more: Partial<Parameters<typeof renderTable>[0]> = {}) =>
  renderTable({ rows, links: linked(rows), base: BASE, repo: REPO, minor: 0.001, ...more });

describe('share', () => {
  it('keeps the precision at each boundary', () => {
    expect([0.1, 0.01, 0.0001, 0.00009].map(share)).toEqual(['10%', '1.0%', '0.01%', '<0.01%']);
  });
});

describe('phoneless', () => {
  const col = (label: string) => ({ label, file: [`{state}-${label}.png`] });
  it('has none to miss where the columns name no phone, or no desktop', () => {
    const rows = [row('a', 'desktop', added)];
    expect(phoneless(rows, [col('Desktop'), col('Tablet')])).toEqual([]);
    expect(phoneless(rows, [col('Phone'), col('Tablet')])).toEqual([]);
    expect(phoneless(rows, [col('Phone'), col('Desktop')])).toEqual(['a']);
  });

  it('counts only a desktop view as the one that lacks a phone', () => {
    const rows = [row('a', 'tablet', added)];
    expect(phoneless(rows, [col('Phone'), col('Desktop'), col('Tablet')])).toEqual([]);
  });
});

describe('frontOf', () => {
  it('puts a dark view of a known size before a dark one of any size, and a size before an unknown one', () => {
    const darkPhone = row('a-dark', 'phone');
    const darkTablet = row('a-dark', 'tablet');
    expect([...frontOf([darkPhone, darkTablet])]).toEqual([darkPhone]);
    const lightPhone = row('b-light', 'phone');
    const lightTablet = row('b-light', 'tablet');
    expect([...frontOf([lightPhone, lightTablet])]).toEqual([lightPhone]);
    expect([...frontOf([lightTablet])]).toEqual([lightTablet]);
  });
});

describe('renderTable: what it counts and says', () => {
  it('says a screen or a picture, in the singular and the plural', () => {
    const rows = [row('a', 'phone')];
    const names = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`);
    expect(render(rows, { left: ['s0'] })).toContain('**1 screen not shown.**');
    expect(render(rows, { left: names(2) })).toContain('**2 screens not shown.**');
    expect(render(rows, { needed: 51 })).toContain('**1 picture not shown.**');
    expect(render(rows, { needed: 52 })).toContain('**2 pictures not shown.**');
    expect(render(rows, { left: names(21) })).toContain(
      '**21 screens not shown.** 1 more screen with no picture not listed.',
    );
    expect(render(rows, { left: names(22) })).toContain(
      ' 2 more screens with no picture not listed.',
    );
    expect(render(rows, { left: names(20) })).not.toContain('more screen');
  });

  it('says nothing was left out when nothing was, up to the limit exactly', () => {
    const rows = [row('a', 'phone')];
    expect(render(rows)).not.toContain('not shown');
    expect(render(rows, { needed: 50 })).not.toContain('not shown');
    expect(render(rows, { needed: 51 })).toContain('not shown');
  });

  it("splits the summary by what each screen's views did, a screen with any other view being modified", () => {
    const rows = [
      row('a-dark', 'phone', added),
      row('a-dark', 'desktop'),
      row('b-dark', 'phone', added),
      row('c-dark', 'phone', { kind: 'removed', diff: undefined }),
      row('d-dark', 'phone', { kind: 'removed', diff: undefined }),
      row('d-dark', 'desktop'),
    ];
    expect(render(rows)).toContain('4 screens changed (1 new, 2 modified, 1 removed)');
  });

  it("gives no split once screens are omitted, whose kinds aren't known", () => {
    const rows = [row('a-dark', 'phone', added)];
    expect(render(rows)).toContain('1 screen changed (1 new)');
    const md = render(rows, { omitted: 2 });
    expect(md).toContain('3 screens changed ·');
    expect(md).not.toContain('(1 new)');
  });

  it('shows no diff for a gone shot or a change with none', () => {
    const gone = row('a', 'phone', { kind: 'removed', diff: DIFF });
    expect(render([gone])).toMatch(/\| <img [^\n]*\| removed \| – \|/);
    const bare = row('b', 'phone', { diff: undefined });
    expect(render([bare])).toMatch(/\| <img [^\n]*\| <img [^\n]*\| – \|/);
    const full = row('c', 'phone');
    expect(render([full])).not.toMatch(/\| – \|/);
  });

  it('names the views a screen has no picture for, and nothing else', () => {
    const phone = row('a', 'phone');
    const desktop = row('a', 'desktop');
    const dark = row('a-dark', 'tablet');
    const md = render([phone, desktop], { links: linked([phone]) });
    expect(md).toContain('Not shown, too many pictures: light desktop.');
    const tablet = render([row('t-dark', 'phone'), dark], {
      links: linked([row('t-dark', 'phone')]),
    });
    expect(tablet).not.toContain('light dark');
  });

  it('names a view of a size no column says by its theme alone', () => {
    const phone = row('a', 'phone');
    const tablet = row('a', 'tablet');
    const darkTablet = row('a', 'dark tablet');
    const md = render([phone, tablet], { links: linked([phone]) });
    expect(md).toContain('Not shown, too many pictures: light.');
    expect(render([phone, darkTablet], { links: linked([phone]) })).toContain(
      'Not shown, too many pictures: dark.',
    );
  });

  it("names each view's share when they differ, and a size no column says plainly", () => {
    const a = row('x', 'dark a', { ratio: 0.05 });
    const b = row('x', 'dark b', { ratio: 0.2 });
    expect(render([a, b])).toContain('<b>x</b> · 5.0%, 20%');
    const phone = row('y-dark', 'phone', { ratio: 0.05 });
    const desktop = row('y-dark', 'desktop', { ratio: 0.2 });
    expect(render([phone, desktop])).toContain('<b>y</b> · phone 5.0%, desktop 20%');
  });

  it('folds the other views when any has a picture, and says so when none does', () => {
    const dark = row('a-dark', 'phone');
    const lightPhone = row('a-light', 'phone');
    const lightDesktop = row('a-light', 'desktop');
    const one = render([dark, lightPhone, lightDesktop], {
      links: linked([dark, lightPhone]),
    });
    expect(one).toContain('<details><summary>Other views (2)</summary>');
    const none = render([dark, lightPhone, lightDesktop], { links: linked([dark]) });
    expect(none).not.toContain('<details>');
    expect(none).toContain('Not shown, too many pictures: light phone, light desktop.');
  });

  it('calls a screen big when any of its views is, and keeps it out of the minor fold', () => {
    const small = row('a-dark', 'phone', minor);
    const big = row('a-light', 'phone');
    const md = render([small, big]);
    expect(md).toMatch(/<!-- describe-part:big:a -->/);
    expect(md).not.toContain('Minor edge differences');
    const only = render([small]);
    expect(only).toMatch(/<!-- describe-part:minor:a -->/);
    expect(only).toContain('<!-- describe-part:fold:open -->');
    expect(render([small, row('b-dark', 'phone')])).toContain('<!-- describe-part:fold:closed -->');
  });

  it('calls a screen with no picture at all big when any view is', () => {
    const small = row('a-dark', 'phone', minor);
    const big = row('a-light', 'phone');
    const md = render([small, big], { links: new Map() });
    expect(md).toMatch(
      /<!-- describe-part:big:a -->\n<b>a<\/b> · [^\n]*\n\nNot shown, too many pictures\./,
    );
  });

  it('adds no left-out sentence when told of none', () => {
    expect(render([row('a', 'phone')])).not.toMatch(/not shown\.\*\*/);
  });
});
