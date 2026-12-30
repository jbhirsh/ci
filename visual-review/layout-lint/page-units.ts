// The page's units: a screen's findings grouped, named and folded into cards.

import type { Row } from './report.ts';
import type { Box } from './types.ts';
import { CHECK_OF } from './rules.ts';
import type { Check } from './rules.ts';
import type { Namer, Side } from './names.ts';
import { must } from '../../lib/must.ts';
import { plain, failsOf, failedText } from './page-failed.ts';
import type { UnitPart, UnitItem, Fail } from './page-failed.ts';

export type Unit = {
  title: string;
  note?: string;
  items: UnitItem[];
  /** what was checked inside it, and how many of those checks passed */
  checks?: Check[];
  passed?: number;
  /** how many checks ran inside it, and how many of those it differs on */
  total?: number;
  failed?: number;
  /** how deep the group sits inside other groups of the screen, from 0 (set with the screen's DOM) */
  depth?: number;
  /** the title of the group this one sits inside, when it sits inside one */
  parent?: string;
  /** a layout slip (one piece breaking a rule), not a mock difference: listed apart from the parts */
  slip?: boolean;
};

export const OUTCOME = {
  'rule-bug': 'An existing rule should have flagged it',
  'new-rule': 'A new rule could catch it',
  'no-rule': 'Cannot be a rule',
} as const;

const TITLE = {
  missing: 'Missing from the build',
  extra: 'Not in the mock',
  differs: 'Differs from the mock',
  slip: 'Slip in the layout',
} as const;

export function esc(s: string) {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );
}

/**
 * A group's first names, at most two, plus the count of others ("Quick, 30 min and 4 others"), so
 * titles fit two phone lines. Two long names cut to one.
 */
export function listNames(all: readonly string[]): string {
  const uniq = [...new Set(all)];
  const keep = uniq.slice(0, 2).join(', ').length <= 60 ? 2 : 1;
  const rest = uniq.length - keep;
  const head = uniq.slice(0, keep).join(', ');
  return rest > 0 ? `${head} and ${rest} ${rest === 1 ? 'other' : 'others'}` : head;
}

function names(g: Row[]) {
  return listNames(g.map((r) => plain(r.name ?? r.title)));
}

/** A row with no lines of its own is one line: what it is, and how far off. */
function wholePart(r: Row, title = r.title): UnitPart {
  return {
    dir: 'box',
    label: r.name ? TITLE[r.kind as keyof typeof TITLE] : title,
    ...(r.name ? {} : { whole: true }),
    amount: r.measured ?? r.detail,
    key: '',
    check: CHECK_OF[r.rule ?? ''] ?? 'Matches the mock',
    ...(r.contrast ? { contrast: r.contrast } : {}),
  };
}

/** Which picture a row's boxes and item are from: missing pieces and "In the mock" slips are the mock's. */
function sideOf(r: Row): Side {
  return r.kind === 'missing' || r.title.startsWith('In the mock: ') ? 'mock' : 'build';
}

/**
 * A slip names its piece as people do: quoted label "Filters✕" is "Filters", "▲" is "sort arrow in
 * Name", "an icon" is "the icon in Sort A→Z".
 */
function sentence(title: string, piece: string | undefined): string {
  // drawn marks (a close mark, a chevron) are no part of a name in a sentence
  title = title.replace(/"([^"]*)"/g, (m, x: string) => {
    const t = x.replace(/[›‹▲▼▴▾✕✖✓⌄⌃▸◂]/g, '').trim();
    return t ? `"${t}"` : m;
  });
  if (!piece) return title;
  const lead = /^(In the mock: )?(?:"[^"]*"|an icon|a box in "[^"]*"|the icon in "[^"]*")(?= )/s.exec(title);
  if (!lead) return title;
  const name =
    piece.startsWith('icon in ') && /^(In the mock: )?(an icon|the icon in )/.test(title) ? `the ${piece}` : piece;
  return `${lead[1] ?? ''}${name}${title.slice(lead[0].length)}`;
}

/** What a group of similar pieces is called when there is no screen to name the place from. */
function groupTitle(g: Row[], root?: Box): string {
  const where = must(g[0])
    .area?.filter((a) => g.every((r) => r.area?.includes(a)))
    .at(-1);
  if (root && g.every((r) => r.buildAt && r.buildAt.y - root.y < 32)) return 'Panel header';
  return where ? `${where}: ${names(g)}` : names(g);
}

/** A one-piece card takes the namer's title (a chip with its row's heading); a several-piece card, its place. */
function cardTitle(g: Row[], place: string | undefined, namer: Namer | undefined): string | undefined {
  const r = must(g[0]);
  // components the page marks are named by their path, a piece or one of several alike
  if (namer?.marked) return place;
  return g.length === 1 && place && namer && r.item ? namer.title(r.item, sideOf(r)) : place;
}

/**
 * Same-kind rows in one place (holding control, else heading above, else screen part) form one
 * group. The place names the card; pieces fill its picker. Rows with no screen piece stay put.
 */
function byPlace(groups: Row[][], namer: Namer): { rows: Row[]; place?: string }[] {
  const out: { rows: Row[]; place?: string }[] = [];
  const at = new Map<string, { rows: Row[]; place?: string }>();
  for (const g of groups)
    for (const r of g) {
      if (!r.item) {
        out.push({ rows: [r] });
        continue;
      }
      // what no marked component holds is not what is under review (a hero banner above a filter bar)
      if (namer.outside(r.item, sideOf(r))) continue;
      const place = namer.place(r.item, sideOf(r));
      const key = `${r.kind}|${place}`;
      const known = at.get(key);
      if (known) known.rows.push(r);
      else {
        const u = { rows: [r], place };
        at.set(key, u);
        out.push(u);
      }
    }
  return out;
}

/**
 * The rows to fix, as opening groups: same-kind rows sharing a place, in first-appearance order.
 */
export function unitsOf(
  stateName: string,
  rows: readonly Row[],
  checksIn?: (box: Box, item?: string) => Check[],
  containerOf?: (item: string) => string | undefined,
  namer?: Namer,
): Unit[] {
  const fix = rows
    .filter((r) => r.mark === 'fix' && r.kind !== 'matched')
    .map((r) =>
      namer && r.kind === 'slip' && r.item ? { ...r, title: sentence(r.title, namer.piece(r.item, sideOf(r))) } : r,
    );
  const groups: Row[][] = [];
  const byGroup = new Map<string, Row[]>();
  for (const r of fix) {
    // a row with no group number, and a slip, is a group of its own
    const id = r.group === undefined || r.kind === 'slip' ? `alone.${groups.length}` : `${r.kind}.${r.group}`;
    const known = byGroup.get(id);
    if (known) known.push(r);
    else {
      const g = [r];
      groups.push(g);
      byGroup.set(id, g);
    }
  }
  const pieceOf = (r: Row): string => {
    const more = /^(\d+) more the icon$/.exec(r.name ?? '');
    if (more) return `${more[1]} more icons`;
    if (!namer || !r.item || /^\d+ more /.test(r.name ?? '')) return plain(r.name ?? r.title);
    const many = /^(\d+) of (\d+) the icon$/.exec(r.name ?? '');
    if (many) return `${many[1]} of ${many[2]} icons`;
    // a piece of main that the mock lacks is on neither picture: the finding's own name says it
    const piece = namer.piece(r.item, sideOf(r));
    return piece === r.item && r.name ? plain(r.name) : piece;
  };
  const rootBox = fix.find((r) => r.name === 'The whole component')?.buildAt;
  const placed: { rows: Row[]; place?: string }[] = namer
    ? byPlace(alike(groups), namer)
    : alike(groups).map((rows) => ({ rows }));
  const units = placed.map(({ rows: g, place }): Unit => {
    const kind = must(g[0]).kind as keyof typeof TITLE;
    const items = g.map((r): UnitItem => {
      const key = `${stateName}.${r.n}`;
      const parts: UnitPart[] = r.parts
        ? r.parts.map((p, i) => ({
            ...p,
            check: p.check ?? 'Matches the mock',
            key: `${key}.${i}`,
          }))
        : [{ ...wholePart(r), key }];
      const own = r.buildAt && checksIn ? checksIn(r.buildAt, r.item) : undefined;
      const name = pieceOf(r);
      return {
        name,
        ...(r.item ? { id: r.item } : {}),
        ...(r.look?.kind ? { kind: r.look.kind } : {}),
        mock: r.mockAt,
        build: r.buildAt,
        above: r.above,
        parts,
        ...(own ? ownChecks(own, failsOf([{ name, parts }])) : {}),
      };
    });
    const slip = kind === 'slip';
    const unit: Unit = {
      title:
        cardTitle(g, place, namer) ??
        (slip ? must(g[0]).title : g.length > 1 ? groupTitle(g, rootBox) : must(items[0]).name),
      ...(slip ? { slip: true } : {}),
      ...(slip && !place ? {} : { note: TITLE[kind] }),
      items,
    };
    return withChecks(g, unit, checksIn);
  });
  const titled = distinctTitles(units);
  // components the page marks are named by their path, so geometry has no nesting to add
  return containerOf && !namer?.marked ? nested(titled, containerOf) : titled;
}

/** The names of a group's pieces for a title: two at most, then how many others (see `listNames`). */
function firstNames(items: readonly UnitItem[]) {
  return listNames(items.map((i) => i.name));
}

/**
 * Same-named pieces in a group are told apart by position: the preceding piece ("Strategy (below
 * Classic)", "Any length (right of Players)"). The first is "top" or "left". If two still match,
 * use ranks ("1 of 3").
 */
const KIND_WORD: Record<string, string> = {
  control: 'button',
  text: 'text',
  icon: 'icon',
  image: 'picture',
  box: 'box',
};

function distinctItems(items: UnitItem[]): UnitItem[] {
  const at = (i: UnitItem) => i.build ?? i.mock;
  const named = items.map((it, _, all) => {
    const same = all.filter((o) => o.name === it.name);
    if (same.length < 2) return { it, word: undefined as string | undefined };
    const spread = (f: (b: Box) => number) => {
      const v = same.map((i) => f(at(i) as Box));
      return Math.max(...v) - Math.min(...v);
    };
    const wide = same.every((i) => at(i)) && spread((x) => x.x) >= spread((x) => x.y);
    const pos = (i: UnitItem) => {
      const b = at(i);
      return b ? (wide ? b.x : b.y) : 0;
    };
    const rank = same.toSorted((a, b) => pos(a) - pos(b)).indexOf(it);
    // the nearest piece with another name that stands before it
    const before = all
      .filter((o) => o.name !== it.name && at(o) && at(it) && pos(o) < pos(it))
      .sort((a, b) => pos(b) - pos(a))[0];
    // pieces with the same words but different kinds (button and text) are told apart by kind
    const kinds = new Set(same.map((o) => o.kind));
    if (kinds.size === same.length && same.every((o) => o.kind))
      return { it, word: KIND_WORD[it.kind as string] ?? it.kind };
    const word = !at(it)
      ? `${rank + 1} of ${same.length}`
      : before
        ? `${wide ? 'right of' : 'below'} ${before.name}`
        : wide
          ? 'left'
          : 'top';
    return { it, word };
  });
  const out = named.map(({ it, word }) => (word ? { ...it, name: `${it.name} (${word})` } : it));
  // two still alike (no piece of another name tells them apart): numbered in reading order
  return out.map((it, i, all) => {
    const same = all.filter((o) => o.name === it.name);
    if (same.length < 2) return it;
    const base = must(items[i]).name;
    return { ...it, name: `${base} (${same.indexOf(it) + 1} of ${same.length})` };
  });
}

/**
 * Distinct titles: a bare place ("Top of the screen") adds its contents; still-shared titles add
 * kind and first pieces.
 */
function distinctTitles(units: Unit[]): Unit[] {
  const placeOnly = /^(Top|Middle|Bottom) of the screen$|^The screen$/;
  const out = units.map((u) => ({
    ...u,
    items: distinctItems(u.items),
    title: placeOnly.test(u.title) ? `${u.title}: ${firstNames(u.items)}` : u.title,
  }));
  const count = (t: string) => out.filter((u) => u.title === t).length;
  // two groups with one title say what is in them, unless the title already does
  const second = out.map((u, i) => {
    const first = must(must(units[i]).items[0]).name;
    return count(u.title) > 1 && !u.title.toLowerCase().includes(first.toLowerCase())
      ? { ...u, title: `${u.title} (${firstNames(must(units[i]).items)})` }
      : u;
  });
  // what is still alike is numbered: the status (missing, slip) is the card's own line, never part of its name
  const seen = new Map<string, number>();
  return second.map((u) => {
    const same = second.filter((o) => o.title === u.title).length;
    if (same < 2) return u;
    const n = (seen.get(u.title) ?? 0) + 1;
    seen.set(u.title, n);
    return { ...u, title: `${u.title} (${n} of ${same})` };
  });
}

const ownChecks = (own: readonly Check[], fails: readonly Fail[]) => {
  const checks = passing(own, fails);
  return { checks, passed: passingSum(checks) };
};

/**
 * Orders groups after their container, with depths. A group nests when an item of it is held by
 * another group's item (an icon in a button). The nearest is parent; loops are cut where they
 * close.
 */
export function nested(units: Unit[], containerOf: (item: string) => string | undefined): Unit[] {
  const ownerOf = new Map<string, number>();
  units.forEach((u, i) => u.items.forEach((it) => it.id && ownerOf.set(it.id, i)));
  const parent = units.map((u, i) => {
    let best: { at: number; unit: number } | undefined;
    for (const it of u.items) {
      const seen = new Set<string>();
      let up = it.id ? containerOf(it.id) : undefined;
      for (let d = 1; up && !seen.has(up); d++) {
        seen.add(up);
        const o = ownerOf.get(up);
        if (o !== undefined && o !== i && (!best || d < best.at)) best = { at: d, unit: o };
        up = containerOf(up);
      }
    }
    return best?.unit ?? -1;
  });
  // a loop (a group holding items at two levels) is cut at the group that closes it
  parent.forEach((_, i) => {
    const seen = new Set<number>();
    for (let p = parent[i]; must(p) >= 0; p = parent[must(p)]) {
      if (seen.has(must(p))) {
        parent[i] = -1;
        break;
      }
      seen.add(must(p));
    }
  });
  const order: number[] = [];
  const walk = (i: number) => {
    order.push(i);
    parent.forEach((p, j) => p === i && walk(j));
  };
  parent.forEach((p, i) => p < 0 && walk(i));
  const depth = (i: number): number => (must(parent[i]) < 0 ? 0 : 1 + depth(must(parent[i])));
  return order.map((i) => ({
    ...must(units[i]),
    depth: depth(i),
    ...(must(parent[i]) >= 0 ? { parent: must(units[must(parent[i])]).title } : {}),
  }));
}

/** Which of "Matches the mock"'s four steps (place, size, text, look) a difference is a failure of. */
const MOCK_STEP: Record<string, number> = {
  higher: 0,
  lower: 0,
  left: 0,
  right: 0,
  box: 0,
  wider: 1,
  narrower: 1,
  taller: 1,
  shorter: 1,
  bigger: 2,
  smaller: 2,
  bolder: 2,
  lighter: 2,
  font: 2,
  spacing: 2,
};

/**
 * Each check: its passed count (summed by the headline) and rules in order with failing pieces. A
 * check's last rule passes or fails; earlier ones find pieces. "Matches the mock" files differences
 * by kind (place, size, text, look).
 */
type Passed = Check & {
  pass: number;
  failed: string[];
  failedText: string;
  rules: { text: string; failedText?: string }[];
};

export function passing(checks: readonly Check[], fails: readonly Fail[]): Passed[] {
  return checks.map((c) => {
    const failed = fails.filter((f) => f.part.check === c.label);
    const rules = c.steps.map((text, i) => {
      const own = failed.filter((f) =>
        c.label === 'Matches the mock'
          ? Math.min(MOCK_STEP[f.part.dir] ?? c.steps.length - 1, c.steps.length - 1) === i
          : i === c.steps.length - 1,
      );
      return own.length ? { text, failedText: failedText(own) } : { text };
    });
    return {
      ...c,
      pass: Math.max(0, c.n - failed.length),
      failed: failed.map((f) => f.part.label),
      failedText: failedText(failed),
      rules,
    };
  });
}

// declared functions, not arrows: an arrow's mutant is made once at load, unreachable by tests
function failingSum(checks: readonly Passed[]): number {
  return checks.reduce((n, c) => n + c.failed.length, 0);
}

/** Where the checks stand, with no count of how often they ran: all pass, or how many differences are left. */
export function headline(checks: readonly Passed[]): string {
  return failingSum(checks) ? `Checks: ${failingSum(checks)} to decide` : 'Checks: all pass';
}

function passingSum(checks: readonly Passed[]): number {
  return checks.reduce((n, c) => n + c.pass, 0);
}

function within(a: number, b: number) {
  return Math.abs(a - b) <= 3;
}

function centreIn(inner: Box, outer: Box) {
  return (
    inner.x + inner.w / 2 >= outer.x &&
    inner.x + inner.w / 2 <= outer.x + outer.w &&
    inner.y + inner.h / 2 >= outer.y &&
    inner.y + inner.h / 2 <= outer.y + outer.h
  );
}

/**
 * One component's pieces share one picker card, however rows split. Same-size pieces of one kind
 * (chip rows) join, and a piece's slip joins its row.
 */
function alike(groups: Row[][]): Row[][] {
  const out: Row[][] = [];
  for (const g of groups) {
    const box = must(g[0]).buildAt;
    const mate =
      must(g[0]).kind === 'slip' || !box
        ? undefined
        : out.find((o) => {
            const b = must(o[0]).buildAt;
            return must(o[0]).kind === must(g[0]).kind && b && within(b.w, box.w) && within(b.h, box.h);
          });
    if (mate) mate.push(...g);
    else out.push([...g]);
  }
  const slips = out.filter((g) => must(g[0]).kind === 'slip');
  const kept = out.filter((g) => must(g[0]).kind !== 'slip');
  const lone: Row[][] = [];
  // a slip is measured on the build, or mock for a mock slip. Its piece is the same-picture row box
  // holding it
  const joins = (extra: Row, host: Row) => {
    host.parts = [
      ...(host.parts ?? [wholePart(host)]),
      {
        dir: 'box',
        label: plain(extra.title),
        whole: true,
        amount: extra.measured ?? extra.detail,
        check: CHECK_OF[extra.rule ?? ''] ?? 'Alignment',
        ...(extra.contrast ? { contrast: extra.contrast } : {}),
      },
    ] as Row['parts'];
  };
  for (const s of slips) {
    const onMock = !must(s[0]).buildAt;
    const sb = boxOn(must(s[0]), onMock);
    const home = kept
      .flat()
      .filter((r) => {
        const rb = boxOn(r, onMock);
        return sb && rb && r.kind !== 'missing' && r.kind !== 'extra' && centreIn(sb, rb);
      })
      .sort((a, b) => area(boxOn(a, onMock)) - area(boxOn(b, onMock)))[0];
    if (home) joins(must(s[0]), home);
    else lone.push(s);
  }
  return foldIcons([...kept, ...lone]);
}

function boxOn(r: Row, onMock: boolean) {
  return onMock ? r.mockAt : r.buildAt;
}

function area(b?: Box) {
  return b ? b.w * b.h : 0;
}

/**
 * A missing or extra icon inside a carded piece is a line on that card, never its own. So the piece
 * shows once a state.
 */
function foldIcons(groups: Row[][]): Row[][] {
  const rows = groups.flat();
  const isIcon = (r: Row) => (r.kind === 'missing' || r.kind === 'extra') && /\bicon\b/.test(r.name ?? r.title);
  const gone = new Set<Row>();
  for (const icon of rows.filter(isIcon)) {
    const onMock = icon.kind === 'missing';
    const ib = boxOn(icon, onMock);
    const host = rows
      .filter((r) => {
        const rb = boxOn(r, onMock);
        return !isIcon(r) && ib && rb && area(rb) > area(ib) && centreIn(ib, rb);
      })
      .sort((a, b) => area(boxOn(a, onMock)) - area(boxOn(b, onMock)))[0];
    if (!host) continue;
    host.parts = [
      ...(host.parts ?? [wholePart(host)]),
      {
        dir: 'box',
        label: icon.kind === 'missing' ? 'Its icon is missing from the build' : 'Its icon is not in the mock',
        whole: true,
        amount: icon.measured ?? icon.detail,
        check: CHECK_OF[icon.rule ?? ''] ?? 'Matches the mock',
      },
    ] as Row['parts'];
    gone.add(icon);
  }
  return groups.map((g) => g.filter((r) => !gone.has(r))).filter((g) => g.length > 0);
}

/** A group's own checks: what ran inside the place it covers, less what failed there. */
function withChecks(g: Row[], u: Unit, checksIn?: (box: Box, item?: string) => Check[]): Unit {
  const boxes = g.flatMap((r) => (r.buildAt ? [r.buildAt] : []));
  if (!checksIn || boxes.length === 0) return u;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const checks = passing(
    checksIn({
      x,
      y,
      w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
      h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
    }),
    failsOf(u.items, u.title),
  );
  return { ...u, checks, passed: passingSum(checks) };
}
