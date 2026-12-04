// Writes the mock-vs-build review page (ci#250) for the owner to go through and finish with Done.
// For each state the page shows the whole screen of the mock and the build (what page-client.ts
// draws), then the differences in groups that open: a group is the items that share a small place
// on the screen, and holds a picker, one line for each way an item differs, and "Match mock" and
// "Accept build" for a line, a group, a state and the whole page. The look is The Game Room's:
// Apple-like, the same colour tokens, light and dark. Pure: it returns the HTML, and the CLI
// writes it beside the pictures. The owner's rules for it are in the tests.

import type { RoundNote } from './gate.ts';
import type { Row } from './report.ts';
import type { Box, Dir, Finding } from './types.ts';
import { CHECK_OF } from './rules.ts';
import type { Check } from './rules.ts';
import { CLIENT } from './page-client.ts';
import { withRegions } from './regions.ts';
import type { Namer, Side } from './names.ts';

export type PageState = {
  name: string;
  /** the picture's file name beside the page, and its size in CSS pixels; `picture` is its real size when it is shorter than the screen (its top was cropped off) */
  mock?: {
    file: string;
    width: number;
    height: number;
    picture?: { width: number; height: number };
  };
  build: {
    file: string;
    width: number;
    height: number;
    picture?: { width: number; height: number };
  };
  rows: Row[];
  /** the feedback round this state is in, from 1 */
  round?: number;
  /** why the mock was not measured, when it was not */
  notChecked?: string;
  /** what was checked on the whole screen, kind by kind */
  checks?: Check[];
  /** what was checked inside one component of the build */
  checksIn?: (box: Box, item?: string) => Check[];
  /** iOS or desktop; when not given it is read from the name's prefix (phone-, desk-) */
  platform?: Platform;
  /** the regions of the feature on each picture, from `data-lint-feature` or the manifest's `feature` selectors */
  features?: { mock?: { name: string; box: Box }[]; build?: { name: string; box: Box }[] };
  /** the build item that holds an item in the page (the DOM's nesting), for the outline of parts */
  containerOf?: (item: string) => string | undefined;
  /** names for the pieces and the places they sit in, read from the two screens */
  namer?: Namer;
  /** the boxes of the words, controls and icons on each picture, so a crop is never cut through one */
  pieces?: { mock?: Box[]; build?: Box[] };
};

export type Platform = 'ios' | 'desktop';

export type PageInput = {
  title: string;
  states: PageState[];
  lintOutput: string;
  /** the generator's page id: the marker the publish hook looks for */
  page?: string;
  /** the finished rounds, with what each comment said about the rules */
  rounds?: RoundNote[];
  /** when the page was made (ISO), for its "snapshot from" line; now when not given */
  at?: string;
};

/** One line of a group: a way an item differs (or a whole finding), and the key the owner's choice is kept under. */
export type UnitPart = {
  dir: Dir | 'box';
  label: string;
  amount: string;
  key: string;
  /** the check this is a failure of */
  check: string;
  /** for a contrast finding: the colours the picker offers from */
  contrast?: Finding['contrast'];
  /** the label is a whole sentence about one piece (a slip), so it is not put after the piece's name */
  whole?: boolean;
};
export type UnitItem = {
  name: string;
  /** the build item this is, which the outline of parts reads the nesting from */
  id?: string;
  /** what the piece is (a button, its text, an icon), which tells apart pieces that say the same words */
  kind?: string;
  mock?: Box;
  build?: Box;
  above?: { mock?: Box; build?: Box };
  parts: UnitPart[];
  /** the checks that ran on this piece alone, and how many passed */
  checks?: Check[];
  passed?: number;
};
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
  /** a slip in the layout (a rule broken by one piece), not a difference from the mock: listed apart from the parts */
  slip?: boolean;
};

const OUTCOME = {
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

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );

/** A name as a person says it: the lint keeps the quotes around a label. */
const plain = (s: string) =>
  s
    .replace(/^the icon in "(.*)"$/s, '$1 icon')
    .replace(/^an icon$/, 'icon')
    .replace(/^"(.*)"$/s, '$1');

/**
 * The first names of a group, as words: at most two, then how many others there are ("Quick, 30 min
 * and 4 others"), so a title fits two lines of a phone. Two long names are cut to one.
 */
export function listNames(all: readonly string[]): string {
  const uniq = [...new Set(all)];
  if (uniq.length <= 2 && uniq.join(', ').length <= 60) return uniq.join(', ');
  const keep = uniq.slice(0, 2).join(', ').length <= 60 ? 2 : 1;
  const rest = uniq.length - keep;
  const head = uniq.slice(0, keep).join(', ');
  return rest > 0 ? `${head} and ${rest} ${rest === 1 ? 'other' : 'others'}` : head;
}
const names = (g: Row[]) => listNames(g.map((r) => plain(r.name ?? r.title)));

/** A row that has no lines of its own is one line: what it is, and how far off it is. */
const wholePart = (r: Row, title = r.title): UnitPart => ({
  dir: 'box',
  label: r.name ? TITLE[r.kind as keyof typeof TITLE] : title,
  ...(r.name ? {} : { whole: true }),
  amount: r.measured ?? r.detail,
  key: '',
  check: CHECK_OF[r.rule ?? ''] ?? 'Matches the mock',
  ...(r.contrast ? { contrast: r.contrast } : {}),
});

/** Which picture a row's boxes and item are from: a missing piece and a slip "In the mock" are the mock's. */
const sideOf = (r: Row): Side =>
  r.kind === 'missing' || r.title.startsWith('In the mock: ') ? 'mock' : 'build';

/**
 * A slip names its piece the way a person does: the lint's quoted label ("Filters✕", "▲") is the
 * piece's name ("Filters", "sort arrow in Name"), and "an icon" is "the icon in Sort A→Z".
 */
function sentence(title: string, piece: string | undefined): string {
  // drawn marks (a close mark, a chevron) are no part of a name in a sentence
  title = title.replace(/"([^"]*)"/g, (m, x: string) => {
    const t = x.replace(/[›‹▲▼▴▾✕✖✓⌄⌃▸◂]/g, '').trim();
    return t ? `"${t}"` : m;
  });
  if (!piece) return title;
  const lead =
    /^(In the mock: )?(?:"[^"]*"|an icon|a box in "[^"]*"|the icon in "[^"]*")(?= )/s.exec(title);
  if (!lead) return title;
  const name =
    piece.startsWith('icon in ') && /^(In the mock: )?(an icon|the icon in )/.test(title)
      ? `the ${piece}`
      : piece;
  return `${lead[1] ?? ''}${name}${title.slice(lead[0].length)}`;
}

/** What a group of similar pieces is called when there is no screen to name the place from. */
function groupTitle(g: Row[], root?: Box): string {
  const shared = (g[0].area ?? []).filter((a) => g.every((r) => r.area?.includes(a)));
  const where = shared.at(-1);
  if (root && g.every((r) => r.buildAt && r.buildAt.y - root.y < 32)) return 'Panel header';
  return where ? `${where}: ${names(g)}` : names(g);
}

/** A card of one piece is named as the namer titles it (a chip with its row's heading); a card of several by its place. */
function cardTitle(
  g: Row[],
  place: string | undefined,
  namer: Namer | undefined,
): string | undefined {
  const r = g[0];
  // components the page marks are named by their path, a piece or one of several alike
  if (namer?.marked) return place;
  return g.length === 1 && place && namer && r.item ? namer.title(r.item, sideOf(r)) : place;
}

/**
 * Rows of one kind that sit in one place (the control that holds them, else the heading above them,
 * else the part of the screen) are one group: the place names the card, the pieces are its picker.
 * A row with no piece of the screen behind it stays in the group it was in.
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
 * The rows to fix, as groups that open: rows of one kind that share a place sit in one group, in
 * the order the first of them appears.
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
      namer && r.kind === 'slip' && r.item
        ? { ...r, title: sentence(r.title, namer.piece(r.item, sideOf(r))) }
        : r,
    );
  const groups: Row[][] = [];
  const byGroup = new Map<string, Row[]>();
  for (const r of fix) {
    const id = r.group === undefined || r.kind === 'slip' ? undefined : `${r.kind}.${r.group}`;
    const known = id === undefined ? undefined : byGroup.get(id);
    if (known) known.push(r);
    else {
      const g = [r];
      groups.push(g);
      if (id !== undefined) byGroup.set(id, g);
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
    const kind = g[0].kind as keyof typeof TITLE;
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
        (slip ? g[0].title : g.length > 1 ? groupTitle(g, rootBox) : items[0].name),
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
const firstNames = (items: readonly UnitItem[]) => listNames(items.map((i) => i.name));

/**
 * Pieces of one group that share a name are told apart by where they stand: the piece before them
 * in reading order says it ("Strategy (below Classic)", "Any length (right of Players)"); the first
 * of them is the one at the "top" or "left" of the group. When that still leaves two alike, the
 * rank words ("1 of 3") are used.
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
    const rank = [...same].sort((a, b) => pos(a) - pos(b)).indexOf(it);
    // the nearest piece with another name that stands before it
    const before = all
      .filter((o) => o.name !== it.name && at(o) && at(it) && pos(o) < pos(it))
      .sort((a, b) => pos(b) - pos(a))[0];
    // pieces that say the same words but are not the same kind of thing (a button and its text) are told apart by that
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
    const base = items[i].name;
    return { ...it, name: `${base} (${same.indexOf(it) + 1} of ${same.length})` };
  });
}

/**
 * Titles a person can tell apart: a bare place ("Top of the screen") says what is in it, and two
 * groups that still share a title say their kind and their first pieces.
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
    const first = units[i].items[0]?.name ?? '';
    return count(u.title) > 1 && !u.title.toLowerCase().includes(first.toLowerCase())
      ? { ...u, title: `${u.title} (${firstNames(units[i].items)})` }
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
 * Orders groups so each follows the group it sits inside, and says how deep each is: a group sits
 * inside another when one of its items is held, in the page, by an item of the other (a button's
 * icon inside the button). The nearest such group is its parent; a loop is cut where it closes.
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
    const seen = new Set([i]);
    for (let p = parent[i]; p >= 0; p = parent[p]) {
      if (seen.has(p)) {
        parent[i] = -1;
        break;
      }
      seen.add(p);
    }
  });
  const order: number[] = [];
  const walk = (i: number) => {
    order.push(i);
    parent.forEach((p, j) => p === i && walk(j));
  };
  parent.forEach((p, i) => p < 0 && walk(i));
  const depth = (i: number): number => (parent[i] < 0 ? 0 : 1 + depth(parent[i]));
  return order.map((i) => ({
    ...units[i],
    depth: depth(i),
    ...(parent[i] >= 0 ? { parent: units[parent[i]].title } : {}),
  }));
}

/** One failure under a check: the line it is, the piece it is about, and the group the piece sits in. */
type Fail = { part: UnitPart; piece: string; where?: string };
const failsOf = (items: readonly UnitItem[], where?: string): Fail[] =>
  items.flatMap((i) => i.parts.map((part) => ({ part, piece: i.name, where })));

/**
 * What failed, in words, as short lines the page lays out as a list (never one long run of
 * sentences). A kind with one piece is one line: "Missing from the build: Save (Toolbar)". A kind
 * with more is a header ("Missing from the build (6)") and under it each place once, as "@ Toolbar",
 * then a line for each piece, "- Save". Differences ("3 differences") are grouped the same way, and
 * each piece with several of them is "> Players" over a line for each ("- sits 340px lower than in
 * the mock"). A line that is the same in the mock and the build is said once, "(in the mock and the
 * build)". Every name is listed, never "and N more": the page folds a list of more than eight (see
 * `LIST_FOLD`).
 */
export const LIST_FOLD = 8;
const MOVES: Record<string, string> = {
  higher: 'higher',
  lower: 'lower',
  left: 'further left',
  right: 'further right',
};
export function failedText(fails: readonly Fail[]): string {
  const out: string[] = [];
  /** the place once above its pieces, none when the pieces are the place itself */
  const byWhere = <T extends { where?: string; piece: string }>(
    of: readonly T[],
    line: (x: T) => string[],
  ) => {
    const wheres = [...new Set(of.map((x) => x.where))];
    for (const w of wheres) {
      const here = of.filter((x) => x.where === w);
      if (w && here.some((x) => x.piece !== w)) out.push(`@ ${w}`);
      for (const x of here) out.push(...line(x));
    }
  };
  for (const [label, title] of [
    ['Missing from the build', 'Missing from the build'],
    ['Not in the mock', 'Extra in the build'],
  ]) {
    const of = fails.filter((f) => f.part.label === label);
    if (of.length === 1) {
      const f = of[0];
      out.push(`${title}: ${f.where && f.where !== f.piece ? `${f.piece} (${f.where})` : f.piece}`);
    } else if (of.length) {
      out.push(`${title} (${of.length})`);
      byWhere(of, (f) => [`- ${f.piece}`]);
    }
  }
  const rest = fails.filter(
    (f) => f.part.label !== 'Missing from the build' && f.part.label !== 'Not in the mock',
  );
  type Said = {
    where?: string;
    piece: string;
    whole: boolean;
    text: string;
    mock: boolean;
    build: boolean;
  };
  const said = new Map<string, Said>();
  for (const f of rest) {
    const move = MOVES[f.part.dir];
    const whole = !!f.part.whole;
    const plain =
      move && !whole && /^[\d.]+px$/.test(f.part.amount)
        ? `sits ${f.part.amount} ${move} than in the mock`
        : `${f.part.label}${f.part.amount ? ` (${f.part.amount})` : ''}`;
    const inMock = plain.startsWith('In the mock: ');
    const text = inMock ? plain.slice('In the mock: '.length) : plain;
    const key = `${f.where}|${whole ? '' : f.piece}|${text}`;
    const known = said.get(key);
    if (known) {
      known.mock ||= inMock;
      known.build ||= !inMock;
    } else
      said.set(key, { where: f.where, piece: f.piece, whole, text, mock: inMock, build: !inMock });
  }
  const tell = (v: Said) =>
    v.mock && v.build
      ? `${v.text} (in the mock and the build)`
      : v.mock
        ? `In the mock: ${v.text}`
        : v.text;
  const all = [...said.values()];
  if (all.length === 1) {
    const v = all[0];
    out.push(v.whole ? tell(v) : `${v.piece}: ${tell(v)}`);
  } else if (all.length) {
    out.push(`${all.length} differences`);
    byWhere(all, (v) => {
      if (v.whole) return [`- ${tell(v)}`];
      const mine = all.filter((o) => o.where === v.where && !o.whole && o.piece === v.piece);
      if (mine.length === 1) return [`- ${v.piece}: ${tell(v)}`];
      // the piece's name once, over its lines (said on its first line only)
      return mine[0] === v ? [`> ${v.piece}`, ...mine.map((m) => `- ${tell(m)}`)] : [];
    });
  }
  return out.join('\n');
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
 * Each check with its failures: how many of its checks passed (the count the headline sums), and
 * each of its rules, in order, with the pieces that failed it. A check's last rule is the one that
 * passes or fails (the earlier ones say how it finds the pieces); "Matches the mock" files a
 * difference under the rule for what differs (place, size, text, look).
 */
function passing(checks: readonly Check[], fails: readonly Fail[]): Check[] {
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
const failingSum = (checks: readonly Check[]) =>
  checks.reduce((n, c) => n + (c.failed?.length ?? 0), 0);
/** Where the checks stand, with no count of how often they ran: all pass, or how many differences are left. */
const headline = (checks: readonly Check[]) =>
  failingSum(checks) ? `Checks: ${failingSum(checks)} to decide` : 'Checks: all pass';
const passingSum = (checks: readonly Check[]) => checks.reduce((n, c) => n + (c.pass ?? 0), 0);

const within = (a: number, b: number) => Math.abs(a - b) <= 3;
const centreIn = (inner: Box, outer: Box) =>
  inner.x + inner.w / 2 >= outer.x &&
  inner.x + inner.w / 2 <= outer.x + outer.w &&
  inner.y + inner.h / 2 >= outer.y &&
  inner.y + inner.h / 2 <= outer.y + outer.h;

/**
 * Pieces of one component are one card with a picker, however the rows were split by place or by
 * what was wrong: groups of one kind whose pieces are the same size (a row of chips) join, and a
 * slip about a piece joins that piece's own row instead of standing alone.
 */
function alike(groups: Row[][]): Row[][] {
  const out: Row[][] = [];
  for (const g of groups) {
    const box = g[0].buildAt;
    const mate =
      g[0].kind === 'slip' || !box
        ? undefined
        : out.find((o) => {
            const b = o[0].buildAt;
            return o[0].kind === g[0].kind && b && within(b.w, box.w) && within(b.h, box.h);
          });
    if (mate) mate.push(...g);
    else out.push([...g]);
  }
  const slips = out.filter((g) => g[0].kind === 'slip');
  const kept = out.filter((g) => g[0].kind !== 'slip');
  const lone: Row[][] = [];
  // a slip is measured on the build, or on the mock when it is the mock that slips: its piece is
  // the row whose box on the same picture holds it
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
    const onMock = !s[0].buildAt;
    const sb = boxOn(s[0], onMock);
    const home = kept
      .flat()
      .filter((r) => {
        const rb = boxOn(r, onMock);
        return sb && rb && r.kind !== 'missing' && r.kind !== 'extra' && centreIn(sb, rb);
      })
      .sort((a, b) => area(boxOn(a, onMock)) - area(boxOn(b, onMock)))[0];
    if (home) joins(s[0], home);
    else lone.push(s);
  }
  return foldIcons([...kept, ...lone]);
}

const boxOn = (r: Row, onMock: boolean) => (onMock ? r.mockAt : r.buildAt);
const area = (b?: Box) => (b ? b.w * b.h : 0);

/**
 * An icon that is missing from the build or not in the mock, inside a piece that has a card of its
 * own, is one line of that piece's card (its box on the same picture holds it), never a card of its
 * own: the piece shows once for each state.
 */
function foldIcons(groups: Row[][]): Row[][] {
  const rows = groups.flat();
  const isIcon = (r: Row) =>
    (r.kind === 'missing' || r.kind === 'extra') && /\bicon\b/.test(r.name ?? r.title);
  const gone = new Set<Row>();
  for (const icon of rows.filter(isIcon)) {
    const onMock = icon.kind === 'missing';
    const ib = boxOn(icon, onMock);
    const host = rows
      .filter((r) => {
        const rb = boxOn(r, onMock);
        return r !== icon && !isIcon(r) && ib && rb && area(rb) > area(ib) && centreIn(ib, rb);
      })
      .sort((a, b) => area(boxOn(a, onMock)) - area(boxOn(b, onMock)))[0];
    if (!host) continue;
    host.parts = [
      ...(host.parts ?? [wholePart(host)]),
      {
        dir: 'box',
        label:
          icon.kind === 'missing'
            ? 'Its icon is missing from the build'
            : 'Its icon is not in the mock',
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

const CSS = `
:root{--bg:#fbfbfd;--bg2:#f5f5f7;--surface:#fff;--text:#1d1d1f;--text2:#6e6e73;--blue:#0066cc;--fill:#0071e3;--bd:rgba(0,0,0,.08);--sh:0 4px 16px rgba(0,0,0,.08),0 8px 24px rgba(0,0,0,.04);--ring:#ff9f0a;--ok:#1d9e4b;--oktx:#16793a;--badtx:#bd0016;--okbg:rgba(29,158,75,.12);--bad:#d70015;--badbg:rgba(215,0,21,.1);--on:#fff;--sw:rgba(128,128,128,.45)}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#000;--bg2:#2c2c2e;--surface:#1c1c1e;--text:#f5f5f7;--text2:#a1a1a6;--blue:#2997ff;--fill:#0a6fe0;--bd:rgba(255,255,255,.1);--sh:0 4px 16px rgba(0,0,0,.5);--ok:#30d158;--okbg:rgba(48,209,88,.16);--bad:#ff453a;--oktx:#30d158;--badtx:#ff6961;--badbg:rgba(255,69,58,.18);color-scheme:dark}}
:root[data-theme="dark"]{--bg:#000;--bg2:#2c2c2e;--surface:#1c1c1e;--text:#f5f5f7;--text2:#a1a1a6;--blue:#2997ff;--fill:#0a6fe0;--bd:rgba(255,255,255,.1);--sh:0 4px 16px rgba(0,0,0,.5);--ok:#30d158;--okbg:rgba(48,209,88,.16);--bad:#ff453a;--oktx:#30d158;--badtx:#ff6961;--badbg:rgba(255,69,58,.18);color-scheme:dark}
*{box-sizing:border-box}
[hidden]{display:none!important}
button,summary,h1,h2,h3,b,figcaption,.mut{text-box:trim-both cap alphabetic}
/* trimmed text has a fractional height; whole pixels keep every box below it on a whole pixel, so glyphs land where the lint measures them */
h1{min-height:19px}h2{min-height:16px}h3{min-height:14px}figcaption{min-height:10px}b{min-height:11px}
body{margin:0;background:var(--bg);color:var(--text);font:15px/22px -apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",system-ui,sans-serif;-webkit-font-smoothing:antialiased;padding-block:24px;padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px))}
main{max-width:760px;margin:0 auto}
h1{font-size:26px;line-height:32px;letter-spacing:-.02em;margin:0}h2{font-size:19px;line-height:26px;letter-spacing:-.01em;margin:0}
.hrow #platform{margin:0 0 0 auto;min-height:0}#picker{justify-content:center}.hrow{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:16px}
.top,.grp{display:flex;gap:8px}.top{justify-content:flex-end}
.mut{color:var(--text2);font-size:13px;line-height:20px;min-height:10px}
.state{margin-bottom:32px}
.card{background:var(--surface);border-radius:18px;box-shadow:var(--sh);padding:18px;margin-bottom:18px}
.hrow2{margin-bottom:8px;display:flex;align-items:stretch;gap:10px;flex-wrap:wrap;min-height:44px}.hrow2 .hd{flex:1 1 200px;width:auto}.hrow2 .grp{flex:none}.cv{position:relative;background:none;border:0;padding:0;width:28px;min-height:44px;justify-content:center;align-items:center;cursor:pointer}.hd{display:flex;align-items:center;gap:10px;width:100%;background:none;border:0;padding:0;font:inherit;color:inherit;text-align:left;cursor:pointer;min-height:44px}
.hd h3{margin:0;font-size:19px;line-height:24px;font-weight:600;letter-spacing:-.01em;flex:1}
.cv{color:var(--text2);display:inline-flex;transition:transform .25s}.card.shut .cv{transform:rotate(180deg)}.card.shut .body{display:none}.card .comp{margin:12px 0 0}.card .more{display:flex;align-items:center;gap:4px;margin:12px 0 0;min-height:44px;padding:0;background:none;border:0;color:var(--accent);font:inherit;font-weight:600;cursor:pointer}.card .more .mut{font-weight:400;color:var(--text2)}.card.shut .hrow2{margin-bottom:0}.cv::after{content:"";position:absolute;inset:-8px}
.pair{display:flex;gap:14px;justify-content:center;flex-wrap:wrap;margin:8px 0 16px}figure{margin:0;min-width:0;max-width:100%}figcaption{color:var(--text2);font-size:13px;text-align:center;margin-top:6px}
/* the picture's own pixels, with no rounding or backdrop of ours: its corners are the app's */
.crop{position:relative;display:block;max-width:100%;background-repeat:no-repeat;border-radius:0;background-color:#2c2c2e;overflow:visible}
.crop svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none}
.segw{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-start;gap:10px 16px;min-height:36px;margin:0 0 14px}
.segw .grp{flex:none}.tog{margin-top:4px}
.fa{white-space:nowrap;position:relative;font:inherit;font-size:13px;font-weight:500;display:inline-flex;align-items:center;gap:6px;min-height:30px;padding:4px 13px 4px 11px;border:0;border-radius:999px;background:var(--bg2);color:var(--text2);cursor:pointer}
.fa::after{content:"";position:absolute;inset:-7px}.seg button::after{content:"";position:absolute;inset:-4px}.fa svg{width:16px;height:16px}.fa[aria-pressed=true]{background:var(--fill);color:var(--on)}
.seg{display:inline-flex;flex-wrap:wrap;justify-content:center;background:var(--bg2);border-radius:10px;padding:3px;gap:8px}
.seg button.num{padding:5.5px 14px 6.5px}.seg button{position:relative;min-width:44px;font:inherit;font-size:13px;font-weight:500;line-height:20px;padding:6px 14px;min-height:36px;border:0;border-radius:8px;background:none;color:var(--text2);cursor:pointer}
.seg button[aria-pressed=true]{background:var(--surface);color:var(--text);box-shadow:0 1px 3px rgba(0,0,0,.14)}
.list{background:var(--bg2);border-radius:14px;overflow:hidden}
.lr{display:flex;align-items:center;gap:10px;padding:8px 12px;border-top:1px solid var(--bd);cursor:pointer;min-height:48px}.lr:first-child{border-top:0}
.di{display:inline-flex;width:28px;height:28px;border-radius:50%;background:var(--surface);align-items:center;justify-content:center;color:var(--blue);flex:none}
.tx{flex:1;min-width:0;display:flex;align-items:center;gap:10px}.lr b{font-weight:600;min-width:104px;max-width:62%}.lr .v{flex:1;color:var(--text2);min-width:0;display:block;overflow-wrap:break-word}
.pk{display:inline-flex;gap:14px;flex:none}
.ib{width:32px;height:32px;padding:0;border-radius:50%;border:0;background:var(--surface);display:inline-flex;align-items:center;justify-content:center;color:var(--text2);box-shadow:0 1px 2px rgba(0,0,0,.12);cursor:pointer;position:relative}.ib::after{content:"";position:absolute;inset:-7px}
.ib.fix[aria-pressed=true]{background:var(--fill);color:var(--on)}.ib.skip[aria-pressed=true]{background:var(--text2);color:var(--surface)}
.lr.skipped b,.lr.skipped .v{opacity:.45;text-decoration:line-through}
.sw{display:inline-block;vertical-align:-5px;width:22px;height:22px;border-radius:50%;box-shadow:inset 0 0 0 1px var(--sw);margin-right:6px}.sw+.arr,.arr{margin:0 4px}.arr.hx{margin:0 8px}
@media (max-width:700px){.hrow2{flex-wrap:wrap}.hrow2 .hd{flex:1 1 0;min-width:0}.hrow2 .cv{order:2}.hrow2 .grp{order:3;flex:1 1 100%;justify-content:flex-end}}
@media (max-width:520px){.grp{flex:1 1 100%;display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.grp .fa{justify-content:center;min-width:0}#platform .seg,#picker .seg{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);width:100%}#picker .seg.many{grid-auto-flow:row;grid-template-columns:repeat(2,minmax(0,1fr))}#platform,#picker{width:100%}.over .ovh{display:contents}.over .ovh h2{margin-bottom:8px}.over .ovh .grp{margin-bottom:12px}.pagepair .top{flex:1 1 100%}.fa{padding:4px 6px 4px 5px;gap:4px}.tx{flex-direction:column;align-items:flex-start;gap:2px}.lr b{min-width:0;max-width:none}.lr .v{flex:none;font-size:13px}.sw{width:18px;height:18px;margin-right:4px}.sw+.arr,.arr{margin:0 2px}.arr.hx{margin:0 5px}}
.over{padding:0}
.state>.over{position:sticky;top:0;z-index:20;max-height:46vh;overflow:auto;background:var(--bg);box-shadow:0 8px 12px -8px rgba(0,0,0,.25)}.over figure{display:flex;flex-direction:column-reverse;justify-content:flex-end}.over figcaption{margin:0 0 4px}
.over .pair{margin-top:0;gap:10px;flex-wrap:nowrap;align-items:flex-start;justify-content:flex-start}
.an{opacity:0}.an.go{animation:flash 2.2s ease both}
@keyframes flash{0%{opacity:0}25%{opacity:1}65%{opacity:1}100%{opacity:0}}
.an .ln{stroke:var(--ring);stroke-width:2;fill:none;stroke-linecap:round}.an .dash{stroke-dasharray:4 4}.an .hl{fill:var(--ring);fill-opacity:.38;stroke:var(--ring);stroke-width:2}
.an .tx{font:600 11px -apple-system,system-ui,sans-serif;fill:#1d1d1f}.an .pill{fill:var(--ring)}.an .dot{fill:var(--ring);stroke:#1d1d1f;stroke-width:1.5}
.loc{fill:none;stroke:var(--ring);stroke-width:2;opacity:0}.loc.go{animation:flash 2.2s ease both}
@media (prefers-reduced-motion:reduce){.an.go,.loc.go{animation:none;opacity:1}}
.zb svg{display:block}.card .pair{scroll-margin-top:12px}.zoomer{position:fixed;inset:0;z-index:100;background:rgba(0,0,0,.55);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);overflow:auto;display:flex;overscroll-behavior:contain;touch-action:pan-x pan-y pinch-zoom;-webkit-overflow-scrolling:touch;padding:64px 16px}.zin{width:max-content;margin:auto}.zin .crop{max-width:none}.zin .an{opacity:1;animation:none}.zb::after{content:"";position:absolute;inset:-6px}.zbar{position:fixed;left:50%;bottom:max(16px,env(safe-area-inset-bottom,0px));transform:translateX(-50%);display:flex;gap:12px;z-index:101}.zb{position:relative;width:32px;height:32px;padding:0;border-radius:50%;border:0;background:var(--surface);color:var(--text);display:grid;place-items:center;cursor:pointer;box-shadow:var(--sh)}.tap{cursor:zoom-in}.ask{position:fixed;left:50%;bottom:max(16px,env(safe-area-inset-bottom,0px));transform:translateX(-50%);width:min(420px,calc(100vw - 32px));z-index:90;padding:11.5px 16px 16px;border-radius:18px;background:var(--surface);box-shadow:var(--sh);border:1px solid var(--bd)}.ask p{margin:0 0 12px;font-size:14px;line-height:20px;color:var(--text)}.askrow{display:flex;gap:10px;justify-content:flex-end}.card figure{padding:22px 0}.tap:active .crop{filter:brightness(1.15)}
.ok summary{cursor:pointer;min-height:44px;display:flex;align-items:center;justify-content:space-between;gap:10px;font-weight:600;list-style:none}.ok summary::-webkit-details-marker{display:none}.ok summary::after{content:"";flex:none;width:8px;height:8px;margin-right:6px;border:solid var(--text2);border-width:0 2px 2px 0;transform:translateY(-2px) rotate(45deg);transition:transform .2s}.ok[open] summary::after{transform:translateY(2px) rotate(-135deg)}.rl{margin:0 0 12px;padding:13.5px 14px 9px;list-style:none;display:flex;flex-direction:column;gap:14px;background:var(--bg2);border-radius:12px}.ok.inner .rl{background:var(--surface);margin-bottom:0}.rh{display:flex;align-items:center;gap:10px;font-size:14px;line-height:20px;font-weight:600;color:var(--text)}.tick{display:inline-flex;width:22px;height:22px;border-radius:50%;background:var(--okbg);flex:none;position:relative}.tick::after{content:"";position:absolute;left:7px;top:5px;width:5px;height:9px;border:solid var(--ok);border-width:0 2px 2px 0;transform:rotate(45deg)}.tick.bad{background:var(--badbg)}.tick.bad::after{content:"×";border:0;transform:none;left:0;top:0;width:22px;height:22px;text-align:center;font:700 17px/20px -apple-system,system-ui,sans-serif;color:var(--bad)}.sr{margin:6px 0 0 32px;padding:0;list-style:none;display:flex;flex-direction:column;gap:6px}.sr li{display:flex;gap:8px;font-size:13px;line-height:19px;color:var(--text2)}.mk{flex:none;width:14px;font-weight:700;color:var(--oktx)}.mk.bad{color:var(--badtx)}.sr .no{display:block;margin-top:2px;color:var(--badtx)}.ok.inner{margin:14px 0 0;padding:0 14px;background:var(--bg2);box-shadow:none}
.ovh{display:flex;align-items:center;justify-content:space-between;gap:10px 12px;flex-wrap:wrap;margin:0 0 10px;min-height:36px}.ovh h2{padding-top:1px}.ovh .grp{margin-left:auto}.tree .tl{margin:0 0 12px;padding:0;list-style:none}.tree{margin:0 0 16px}.tree .tb{display:block;width:100%;min-height:44px;padding:0;border:0;background:none;font:inherit;font-size:14px;line-height:22px;color:var(--blue);text-align:left;cursor:pointer;position:relative}.treeh{margin:0 0 4px;color:var(--text2)}.trow{display:flex;flex-wrap:wrap;align-items:center;gap:12px;border-top:1px solid var(--bd);padding:4px 0}.trow:first-child{border-top:0}.trow .tb{flex:1 1 200px;width:auto;min-width:0;display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:0}.trow .tn{color:var(--blue);overflow-wrap:break-word;max-width:100%}.trow .tw{font-size:13px}.trow .grp{flex:none}.why{margin:0 0 8px}@media (max-width:520px){.trow .grp{flex:1 1 100%}.trow{padding-bottom:8px}}
.pk .sw{margin:0;width:18px;height:18px}.hexb{display:inline-block;min-height:22px;margin:0 4px;vertical-align:top;padding:1px 8px;border:0;border-radius:8px;background:var(--surface);color:var(--blue);font:inherit;font-size:13px;line-height:20px;cursor:pointer;position:relative}.hexb::after{content:"";position:absolute;inset:-10px -4px}.pick{display:flex;flex-direction:column;gap:8px}.opt{display:flex;align-items:center;gap:12px;width:100%;min-height:48px;padding:6px;border:0;border-radius:12px;background:var(--bg2);color:var(--text);font:inherit;font-size:13px;line-height:19px;text-align:left;cursor:pointer}.opt[aria-pressed=true]{box-shadow:inset 0 0 0 2px var(--fill)}.smp{flex:none;min-width:96px;max-width:140px;padding:8px 10px;border-radius:8px;font-size:14px;line-height:20px;overflow-wrap:anywhere}.oi b{display:block;font-size:13px;line-height:19px}.fw{margin:0 0 10px}.fw .mut{margin:0}.an.on{opacity:1}.nopiece{box-sizing:border-box;display:flex;align-items:center;text-align:left;padding:12px;border:1px dashed var(--text2);border-radius:10px;color:var(--text2);font-size:13px;line-height:19px;background:var(--bg2)}
.card .pair{justify-content:flex-start;flex-wrap:nowrap}.card .pair.stk{flex-direction:column;align-items:flex-start}.card .pair figure{flex:none}.card figcaption{text-align:left}.fw{margin:0 0 16px}.over .pair{margin-top:4px}.over .pair figure:first-child{margin-left:auto}.over .pair figure:last-child{margin-right:auto}
.seg.gr{display:grid;grid-auto-rows:1fr;width:100%;box-sizing:border-box}.seg.gr button{white-space:normal;min-width:0;overflow-wrap:anywhere}
.ask.inl{position:static;transform:none;left:auto;bottom:auto;width:auto;margin:8px 0;box-shadow:none;background:var(--bg2);z-index:auto}.list .ask.inl{border-radius:0;border:0;border-top:1px solid var(--bd)}.donewrap .ask.inl{margin:0 0 12px}
.grp{display:grid;grid-auto-flow:column;grid-auto-columns:1fr}.grp .fa{justify-content:center}
.fl{display:block}.fh{margin-top:6px;color:var(--text);font-weight:600}.fp{margin-top:2px;font-weight:500}.fb{padding-left:12px;text-indent:-9px}.sr .fold summary{font-weight:500;color:var(--badtx);min-height:44px;justify-content:flex-start;gap:0}.sr .fold summary::after{margin-left:8px}
@media (max-width:520px){.grp.wide{grid-auto-flow:row;grid-template-columns:1fr;row-gap:16px}}
.note,.exc,.miss,.ok{margin:8px 0;padding:10px 14px;border-radius:14px;background:var(--surface);box-shadow:var(--sh);font-size:14px;line-height:21px}
.note b{display:block;padding:0 0 6px}.exc,.miss{padding:15.6px 14px 10.5px}.exc b,.miss b{display:block;font-size:15px;line-height:22px}.exc ul,.miss ul{margin:4px 0 0;padding-left:18px}
.donewrap{margin-top:20px}.pagepair{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;margin:0 0 12px}.snap{margin:10px 0 0;text-align:right}.donebar{display:flex;align-items:center;justify-content:flex-end;gap:12px}.donebar .mut{margin-right:auto}.btn{position:relative;font:600 15px/20px -apple-system,system-ui,sans-serif;min-height:40px;padding:10px 22px;border:0;border-radius:999px;cursor:pointer;white-space:nowrap}.btn::after{content:"";position:absolute;inset:-2px}.btn.sec{background:var(--bg2);color:var(--text2);padding-top:10.5px;padding-bottom:9.5px}
button.done{background:var(--fill);color:var(--on)}
button.done:disabled{opacity:.45;cursor:default}
pre{font-size:13px;line-height:20px;white-space:pre-wrap;word-break:break-word;background:var(--bg2);border-radius:12px;padding:10px}
`;

/** The two pictures of a state cover different areas: they differ by more than 5% in width or height. */
export function areaDiffers(s: Pick<PageState, 'mock' | 'build'>): boolean {
  const m = s.mock;
  if (!m) return false;
  const off = (a: number, b: number) => Math.abs(a - b) > 0.05 * Math.max(a, b);
  return off(m.width, s.build.width) || off(m.height, s.build.height);
}

/** Wording for a piece one picture lacks when the pictures cover different areas. */
export const softer = (t: string) =>
  t
    .replaceAll('Extra in the build', 'Outside the area the mock covers')
    .replaceAll('Missing from the build', 'Outside the area the build covers')
    .replaceAll('Not in the mock', 'Outside the area the mock covers');

const sizeOf = (p: { width: number; height: number }): [number, number] => [
  Number(p.width),
  Number(p.height),
];

function extras(s: PageState): string {
  const exc = s.rows.filter((r) => r.mark === 'deliberate');
  const warn = s.rows.filter((r) => r.mark === 'warning');
  const none = s.notChecked
    ? `<div class="note" role="note"><b>Mock not checked</b>${esc(s.notChecked)}</div>`
    : '';
  // an override is allowed only when the owner has approved that one: it is called out here as a warning
  const list = exc.length
    ? `<div class="exc"><b>Lint overrides (${exc.length}): each needs the owner's approval</b><ul>${exc.map((r) => `<li>${r.n}. ${esc(r.title)}: ${esc(r.detail.replace(/^Deliberate: /, ''))}</li>`).join('')}</ul></div>`
    : '';
  const warns = warn.length
    ? `<div class="exc"><b>Warnings (${warn.length})</b><ul>${warn.map((r) => `<li>${esc(r.title)}: ${esc(r.measured ?? r.detail)}</li>`).join('')}</ul></div>`
    : '';
  // pictures of different size: each was captured over its own area, so a piece one of them has
  // and the other lacks may only be outside the other's area, and is not called missing or extra
  const m = s.mock;
  const scope =
    m && areaDiffers(s)
      ? `<div class="note" role="note"><b>The two pictures cover different areas</b>The mock picture is ${Math.round(m.width)} by ${Math.round(m.height)}px and the build's is ${Math.round(s.build.width)} by ${Math.round(s.build.height)}px. The two pictures show different areas of the screen, so pieces outside the other picture's area are not compared.</div>`
      : '';
  return none + scope + list + warns;
}

/**
 * A failure text (`failedText`) as HTML: a line for each line of the text, a heading for each place
 * ("@"), a piece ("> ") and a bullet for each difference ("- "), and a list of more than `LIST_FOLD`
 * entries folded under its header, never cut. The page's script has the same rule for the groups' own checks.
 */
export function failHtml(text: string): string {
  const row = (line: string) => {
    const mark = line.slice(0, 2);
    const cls = mark === '@ ' ? 'fl fh' : mark === '> ' ? 'fl fp' : mark === '- ' ? 'fl fb' : 'fl';
    const body =
      mark === '@ ' || mark === '> '
        ? line.slice(2)
        : mark === '- '
          ? `\u2022 ${line.slice(2)}`
          : line;
    return `<span class="${cls}">${esc(body)}</span>`;
  };
  const blocks: { head: string; n: number; rest: string[] }[] = [];
  for (const line of text.split('\n')) {
    const m = /^(.+) \((\d+)\)$/.exec(line) ?? /^((\d+) differences)$/.exec(line);
    if (m) blocks.push({ head: m[1], n: Number(m[2]), rest: [] });
    else if (blocks.length && /^[@>-] /.test(line)) blocks[blocks.length - 1].rest.push(line);
    else blocks.push({ head: line, n: 0, rest: [] });
  }
  return blocks
    .map((b) => {
      const head =
        b.rest.length || b.n
          ? b.head.endsWith('differences')
            ? b.head
            : `${b.head} (${b.n})`
          : b.head;
      if (!b.rest.length) return row(head);
      return b.n > LIST_FOLD
        ? `<span class="fl"><details class="fold"><summary>${esc(head)}</summary>${b.rest.map(row).join('')}</details></span>`
        : `${row(head)}${b.rest.map(row).join('')}`;
    })
    .join('');
}

/** The checks that ran, kind by kind, which a person opens from "N passing checks". */
function matched(s: PageState, units: readonly Unit[]): string {
  if (!s.rows.some((r) => r.mark === 'matched')) return '';
  const checks = passing(
    s.checks ?? [],
    units.flatMap((u) => failsOf(u.items, u.title)),
  );
  const list = checks
    .filter((c) => c.n > 0)
    .map((c) => {
      const rules = (c.rules ?? []).map(
        (r) =>
          `<li><span class="mk${r.failedText ? ' bad' : ''}">${r.failedText ? '×' : '✓'}</span><span>${esc(r.text)}${r.failedText ? `<span class="no">Failed: ${failHtml(r.failedText)}</span>` : ''}</span></li>`,
      );
      return `<li><div class="rh"><span class="tick${c.failed?.length ? ' bad' : ''}"></span>${esc(c.label)}</div><ul class="sr">${rules.join('')}</ul></li>`;
    })
    .join('');
  const html = `<details class="ok"><summary>${headline(checks)}, whole screen</summary>${list ? `<ul class="rl">${list}</ul>` : ''}</details>`;
  return areaDiffers(s) ? softer(html) : html;
}

function misses(rounds: readonly RoundNote[]): string {
  if (rounds.length === 0) return '';
  const body = rounds
    .map(
      (r) =>
        `<div class="miss"><b>Round ${r.n}: ${r.comments.length} comments</b><ul>${r.comments
          .map(
            (c) =>
              `<li>${esc(c.state)}: ${esc(c.text)}<br><span class="mut">${OUTCOME[c.outcome]}: ${esc(c.rule ?? c.note ?? '')}</span></li>`,
          )
          .join('')}</ul></div>`,
    )
    .join('');
  return `<section><h2>Misses, round by round</h2>${body}</section>`;
}

const PREFIX: [RegExp, Platform][] = [
  [/^(phone|ios)[-_ ]/i, 'ios'],
  [/^(desk|desktop)[-_ ]/i, 'desktop'],
];

/** iOS or desktop: what the manifest says, else the name's prefix (phone-, desk-); a name with neither has none. */
export function platformOf(s: Pick<PageState, 'name' | 'platform'>): Platform | undefined {
  return s.platform ?? PREFIX.find(([re]) => re.test(s.name))?.[1];
}

/** What a person calls a screen: its name without the platform it sits under, as a word ("phone-default" is "Default"). */
export function labelOf(s: Pick<PageState, 'name' | 'platform'>): string {
  const prefix = PREFIX.find(([re]) => re.test(s.name))?.[0];
  const bare = prefix ? s.name.replace(prefix, '') : s.name;
  const words = bare.replace(/[-_]+/g, ' ').trim() || s.name;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * States named "base--part" (and the "base" they extend) are one screen in different states: the
 * picker shows one button for the screen and a second row for its states ("Toolbar": Closed, Sort
 * open, Keywords open).
 */
export function groupOf(
  s: Pick<PageState, 'name' | 'platform'>,
  all: Pick<PageState, 'name' | 'platform'>[],
): { group?: string; sub?: string } {
  const base = s.name.split('--')[0];
  if (all.filter((o) => o.name.split('--')[0] === base).length < 2) return {};
  const part = s.name.includes('--') ? s.name.slice(base.length + 2) : '';
  const words = part.replace(/[-_]+/g, ' ').trim();
  return {
    group: labelOf({ name: base, platform: s.platform }),
    sub: words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Closed',
  };
}

/** The page's HTML. */
export function pageHtml(input: PageInput): string {
  const at = input.at ?? new Date().toISOString();
  const unitsFor = new Map(
    input.states.map((s) => [s, unitsOf(s.name, s.rows, s.checksIn, s.containerOf, s.namer)]),
  );
  const states = input.states
    .map(
      (s) =>
        `<section class="state" id="state-${esc(s.name)}"><div class="over"></div>${extras(s)}<div class="tree"></div><div class="units"></div>${matched(s, unitsFor.get(s) ?? [])}</section>`,
    )
    .join('');
  const data = JSON.stringify({
    // each crop's box is worked out here, once, not at every load of the page (regions.ts)
    states: withRegions(
      input.states.map((s) => ({
        name: s.name,
        label: labelOf(s),
        ...groupOf(s, input.states),
        features: s.features ?? {},
        pieces: s.pieces ?? {},
        platform: platformOf(s) ?? '',
        files: { mock: s.mock?.file, build: s.build.file },
        size: {
          ...(s.mock ? { mock: sizeOf(s.mock) } : {}),
          build: sizeOf(s.build),
        },
        shown: {
          ...(s.mock?.picture ? { mock: sizeOf(s.mock.picture) } : {}),
          ...(s.build.picture ? { build: sizeOf(s.build.picture) } : {}),
        },
        areas: areaDiffers(s),
        units: areaDiffers(s)
          ? JSON.parse(softer(JSON.stringify(unitsFor.get(s))))
          : unitsFor.get(s),
      })),
    ),
  }).replace(/</g, '\\u003c');
  return `<meta charset="utf-8"><title>${esc(input.title)}</title>
<meta name="claude:viewport-fit-sides" content="cover">
${input.page ? `<meta name="layout-lint-review" content="${esc(input.page)}">\n` : ''}<style>${CSS}</style>
<main>
<div class="hrow"><h1>${esc(input.title)}</h1></div>
${states}
${misses(input.rounds ?? [])}
<section class="donewrap" id="doneproper" aria-label="Done: send your decisions to the agent"><div class="pagepair"><span class="mut">Every screen on this page</span><div class="top" id="top"></div></div><div class="donebar"><span class="mut" id="donemsg"></span><button class="btn sec" id="reset" type="button">Reset</button><button class="btn done" id="done" type="button">Done, send to agent</button></div><p class="mut snap">This page is a snapshot from <time datetime="${esc(at)}">${esc(at)}</time>. Changes made since then appear after the rebuild.</p></section>
</main>
<script type="application/json" id="data">${data}</script>
<script>${CLIENT}</script>
`;
}
