// The table `Visual changes` writes into a PR's or mockup issue's description (ci#64, ci#87): one block per screen,
// largest change first. Pure: changes and links in, Markdown out.
//
// describe/ places it in `describe:visual-review` markers, or per screen in authors' slots (ci#80).

import path from 'node:path';
import { isScreenState, partMarker } from '../describe/describe.ts';
import { pairBaselines } from '../lib/baselines.ts';
import { WHERE_WIDTH, zoomWidth } from './zoom.ts';
import type { Change } from './compare.ts';
import type { Page } from './record.ts';
import type { Column } from '../lib/baselines.ts';
import type { Look } from './zoom.ts';
import { must } from '../lib/must.ts';

/**
 * Text as HTML, safe in a table cell. A `|` would end the cell. GitHub reads Markdown inside HTML,
 * so code, emphasis, links and escapes become entities, as does `@` (no mentions).
 */
function html(text: string) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\|/g, '&#124;')
    .replace(/[@`*_[\]\\~]/g, (c) => `&#${c.charCodeAt(0)};`)
    .replace(/[\r\n]/g, ' ');
}

/** Where the before-and-after page's link goes, filled in once the page is uploaded (before-after/publish.ts). */
export const PAGE_MARK = '<!-- visual-review:page -->';

/** `2027-03-22` as a person reads it: `Mar 22`. */
export function dayOf(iso: string) {
  return new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/** The line linking the before-and-after page. */
export function pageLine(repo: string, page: Page) {
  return `**[Every screen, before and after](https://github.com/${repo}/actions/runs/${page.run}/artifacts/${page.artifact})** (works until ${dayOf(page.until)}).`;
}

/** What the mark becomes when there is no page: the run's screenshots, when not all are shown. */
export function noPageLine({ over, runUrl }: { over: boolean; runUrl: string }) {
  return over ? `[Full set of screenshots](${runUrl}).` : '';
}

/**
 * The most pictures one result uploads. attach.ts (ci#144) uploads them, as gh attaches 50 files a
 * command; pick() chooses (ci#209, ci#225).
 */
export const UPLOAD_LIMIT = 50;
/** The most screens the left-out sentence names before it counts the rest. */
const NAMED = 20;
/** A picture's width when its column sets none, in pixels. */
export const DEFAULT_WIDTH = 300;

/** The most a picture may be tall once shown, in pixels. */
const MAX_SHOWN_HEIGHT = 560;
/** The fewest pixels wide a picture is shown, however tall the screen is. */
const MIN_SHOWN_WIDTH = 200;
/** The fewest for a desktop-wide shot, whose text is small to begin with. */
const MIN_WIDE_SHOWN_WIDTH = 300;
/** The width a screen at least this wide (a desktop's) is shown at, so its text still reads. */
const WIDE_SHOWN_WIDTH = 420;
/** A real screenshot at least this many pixels wide is a desktop's. */
const WIDE_FROM = 768;

/**
 * A row's picture width: its column's, widened for desktops to stay readable, narrowed for MAX_SHOWN_HEIGHT, never
 * below MIN_ widths. Extra-tall pages exceed that. Unknown (removed) sizes keep column width.
 */
export function shownWidth(row: Line) {
  const size = row.change.size;
  if (!size || size.width <= 0 || size.height <= 0) return row.width;
  const width = size.width >= WIDE_FROM ? Math.max(row.width, WIDE_SHOWN_WIDTH) : row.width;
  const capped = Math.floor((MAX_SHOWN_HEIGHT * size.width) / size.height);
  const least = size.width >= WIDE_FROM ? MIN_WIDE_SHOWN_WIDTH : MIN_SHOWN_WIDTH;
  return Math.max(Math.min(width, capped), least);
}

/** A picture to upload: which side of which shot. */
export type Picture = { file: string; side: 'before' | 'after' | 'diff' | 'where' | 'zoom' };

/**
 * One row: its label, and the change it shows. A paired row also has its screen's state and its
 * column's name; a shot no column takes has neither.
 */
export type Line = { label: string; width: number; state?: string; size?: string; change: Change };

/**
 * How far a change goes, for putting the largest first: a new, gone or
 * resized shot is the whole screen.
 */
const weight = (c: Change) => (c.kind !== 'changed' || c.resized ? 2 : (c.ratio ?? 0));

/**
 * Whether a row is a minor one: its change has a look (compare.ts).
 */
export const isMinor = (row: Line) => row.change.look !== undefined;

/**
 * The changes as rows, in the table's order. Screens in the app's `columns` pair by
 * lib/baselines.ts's rules; unmatched shots are their own rows.
 */
export function lines(changes: readonly Change[], columns: readonly Column[]): Line[] {
  const byFile = new Map(changes.map((c) => [c.file, c]));
  const { rows, unpaired } = pairBaselines(
    changes.map((c) => ({
      before: c.kind === 'added' ? null : c.file,
      after: c.kind === 'removed' ? null : c.file,
      status: c.kind,
      folder: path.posix.dirname(c.file),
    })),
    columns,
  );
  const out: Line[] = [];
  for (const row of rows) {
    for (const column of columns) {
      const cell = row.cells[column.label];
      if (!cell) continue;
      const change = byFile.get((cell.after ?? cell.before) as string) as Change;
      out.push({
        label: `${row.state}, ${column.label.toLowerCase()}`,
        width: column.width ?? DEFAULT_WIDTH,
        state: row.state,
        size: column.label.toLowerCase(),
        change,
      });
    }
  }
  for (const cell of unpaired) {
    const file = (cell.after ?? cell.before) as string;
    out.push({
      label: file,
      width: DEFAULT_WIDTH,
      change: byFile.get(file) as Change,
    });
  }
  return out.sort(
    (a, b) => weight(b.change) - weight(a.change) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0),
  );
}

/** What a row shows: its theme and its size. */
export type View = { dark: boolean; size: 'phone' | 'desktop' | 'other' };

/** Text as lowercase whole words, so `darkroom` isn't `dark`. */
const wordsOf = (text = ''): string[] => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];

/**
 * A row's view from app names (ci#209, ci#225): a `-dark` state (BoardGames) or `Dark` column
 * (sift). Columns saying phone/mobile or desktop/wide/laptop give size; else `other` (tablets).
 */
export function view(row: Line): View {
  const state = wordsOf(row.state);
  const size = wordsOf(row.size);
  const has = (words: string[], ...names: string[]) => names.some((n) => words.includes(n));
  // The state may say `dark`; only the column says a size, so a state called `mobile-nav` isn't a phone's.
  return {
    dark: has(size, 'dark') || has(state, 'dark'),
    size: has(size, 'phone', 'mobile') ? 'phone' : has(size, 'desktop', 'wide', 'laptop') ? 'desktop' : 'other',
  };
}

/** The order a screen's views show in. */
const ORDER: View['size'][] = ['phone', 'desktop', 'other'];

/**
 * A row's screen: state without trailing `-dark` or `-light` (ci#239, light folds under dark), or
 * uncolumned shots' path.
 */
export const screenOf = (row: Line) => (row.state ?? row.label).replace(/-(dark|light)$/i, '');

/** The rows by screen, in the order the screens first appear. */
const byScreen = (rows: readonly Line[]) => {
  const screens = new Map<string, Line[]>();
  for (const row of rows) screens.set(screenOf(row), [...(screens.get(screenOf(row)) ?? []), row]);
  return screens;
};

/**
 * Up-front rows (ci#225), others folding into "Other views": dark phone and desktop, or any dark
 * size. Without those, phone and desktop; without either, all rows. Uncolumned shots never fold.
 */
export function frontOf(rows: readonly Line[]): Set<Line> {
  const screens = byScreen(rows);
  const front = new Set<Line>();
  for (const group of screens.values()) {
    const seen = group.map((row) => ({ row, ...view(row) }));
    let chosen = seen.filter((v) => v.dark && v.size !== 'other');
    // sift's columns are themes, not sizes: its dark shot is up front whole.
    if (chosen.length === 0) chosen = seen.filter((v) => v.dark);
    if (chosen.length === 0) chosen = seen.filter((v) => v.size !== 'other');
    if (chosen.length === 0) chosen = seen;
    for (const { row } of chosen) front.add(row);
  }
  return front;
}

/**
 * Whether a shot is the crawl's (`coverage.spec.ts`). It shoots each state where it exists, and the coverage
 * check fails unshot states. So desktop-only states have no missing phone shot.
 */
function crawled(row: Line): boolean {
  return /(^|\/)coverage\.spec\.ts-snapshots\//.test(row.change.file);
}

/**
 * New screens with a desktop shot and no phone one, when columns have both (ci#257). The owner
 * checks phones first, so refuse. Theme columns (sift) miss none. Crawled shots are excluded.
 */
export function phoneless(rows: readonly Line[], columns: readonly Column[]): string[] {
  const sizes = columns.map((c) => wordsOf(c.label));
  const named = (...names: string[]) => sizes.some((w) => names.some((n) => w.includes(n)));
  if (!named('phone', 'mobile') || !named('desktop', 'wide', 'laptop')) return [];
  const missing: string[] = [];
  for (const [screen, group] of byScreen(rows)) {
    const added = group
      .filter((row) => row.change.kind === 'added' && !crawled(row))
      .map((row) => ({ row, ...view(row) }));
    if (added.some((v) => v.size === 'desktop') && !added.some((v) => v.size === 'phone')) missing.push(screen);
  }
  return missing;
}

/**
 * A row's place when not all pictures fit. 0: new up-front phone. 1: other new up front. 2: changed
 * up front. 3: new folded. 4: rest.
 */
export function rank(row: Line, front: ReadonlySet<Line>) {
  const added = row.change.kind === 'added';
  if (front.has(row)) {
    const { dark, size } = view(row);
    // sift's dark column has no size: its new dark shot comes first, as before ci#225.
    return added ? (size === 'phone' || (dark && size === 'other') ? 0 : 1) : 2;
  }
  return added ? 3 : 4;
}

/**
 * Every picture by importance: one per row (big: after; minor: zoom, or diff if large), then rest,
 * then diffs.
 */
export function allPictures(rows: readonly Line[]): Picture[] {
  const tiers: Picture[][] = [[], [], []];
  const add = (tier: number, file: string, side: Picture['side']) => must(tiers[tier]).push({ file, side });
  for (const row of rows) {
    const c = row.change;
    const { look } = c;
    if (look) {
      if (look.large) {
        add(0, c.file, 'diff');
        add(1, c.file, 'where');
      } else {
        add(0, c.file, 'zoom');
        add(1, c.file, 'where');
      }
      continue;
    }
    if (c.kind !== 'removed') add(0, c.file, 'after');
    if (c.kind !== 'added') add(1, c.file, 'before');
    if (c.diff) add(2, c.file, 'diff');
  }
  return tiers.flat();
}

/**
 * Sort when pictures don't all fit: rank, then largest screen (by heaviest row), then phone before
 * desktop. A screen's rows stay together, so cuts never leave desktop without phone. Ties keep
 * `lines` order.
 */
function order(rows: readonly Line[], front: ReadonlySet<Line>) {
  const heaviest = new Map<string, number>();
  for (const row of rows) heaviest.set(screenOf(row), Math.max(heaviest.get(screenOf(row)) ?? 0, weight(row.change)));
  return (a: Line, b: Line) =>
    rank(a, front) - rank(b, front) ||
    (heaviest.get(screenOf(b)) as number) - (heaviest.get(screenOf(a)) as number) ||
    (screenOf(a) < screenOf(b) ? -1 : screenOf(a) > screenOf(b) ? 1 : 0) ||
    ORDER.indexOf(view(a).size) - ORDER.indexOf(view(b).size);
}

/**
 * The pictures to upload, at most `limit`: allPictures' order if all fit. Else whole rows (after or
 * zoom, before, diff) by order(), until one doesn't fit, keeping what fits of it.
 */
export function pick(rows: readonly Line[], limit: number = UPLOAD_LIMIT): Picture[] {
  const all = allPictures(rows);
  if (all.length <= limit) return all;
  const front = frontOf(rows);
  const out: Picture[] = [];
  for (const row of [...rows].sort(order(rows, front))) {
    const own = allPictures([row]);
    if (out.length + own.length > limit) {
      out.push(...own.slice(0, limit - out.length));
      break;
    }
    out.push(...own);
  }
  return out;
}

/**
 * The screens none of whose rows has a picture in `pictures`, in the rows'
 * order.
 */
export function leftOut(rows: readonly Line[], pictures: readonly Picture[]): string[] {
  const shown = new Set(pictures.map((p) => p.file));
  const screens = [...new Set(rows.map(screenOf))];
  return screens.filter((screen) => rows.every((r) => screenOf(r) !== screen || !shown.has(r.change.file)));
}

/**
 * A picture's key in the uploaded links.
 */
export const keyOf = (p: Picture) => `${p.side}:${p.file}`;

/**
 * A share of the screen as a short label: `6.6%`, `0.07%`, `<0.01%`.
 */
export function share(ratio: number) {
  const pct = ratio * 100;
  if (pct >= 10) return `${Math.round(pct)}%`;
  if (pct >= 1) return `${pct.toFixed(1)}%`;
  if (pct >= 0.01) return `${pct.toFixed(2)}%`;
  return '<0.01%';
}

/**
 * The summary line above a table: how many screens, and what they were
 * compared with, the base commit linked.
 */
export function summary({
  count,
  base,
  repo,
  onto = 'main',
  allMinor = false,
  kinds,
}: {
  count: number;
  base: string;
  repo: string;
  /** what the base commit is of: main, or the branch a stacked PR sits on */
  onto?: string;
  allMinor?: boolean;
  kinds?: { added: number; modified: number; removed: number };
}) {
  // How many are new, modified and gone, when any isn't just modified (ci#225).
  const split = kinds
    ? [`${kinds.added} new`, `${kinds.modified} modified`, `${kinds.removed} removed`].filter(
        (_, i) => must([kinds.added, kinds.modified, kinds.removed][i]) > 0,
      )
    : [];
  const what =
    count === 0
      ? 'none'
      : `${count} screen${count === 1 ? '' : 's'} changed${split.length > 0 && !(kinds && kinds.modified === count) ? ` (${split.join(', ')})` : ''}${allMinor ? ', all minor edge differences' : ''}`;
  return `Visual changes: ${what} · compared with ${onto} at [\`${base.slice(0, 7)}\`](https://github.com/${repo}/commit/${base})`;
}

/**
 * The two tables' header rows. The screen's name is a line above its table, so no column holds it.
 * Screens show their name once above tables (ci#225); new views sit side by side; all-minor screens
 * fold.
 */
const HEADERS = {
  big: ['| Before | After | Diff |', '|---|---|---|'],
  minor: ['| Where | Zoom: before, after, diff |', '|---|---|'],
};

/**
 * The summary line for omitted pictures (ci#209, ci#225): the count, the keeping order and the full
 * run's link. The first NAMED fully omitted screens get lines; `unlisted` more are counted.
 */
function leftSentence(left: number, unlisted: number, needed: number, runUrl: string | undefined, page: boolean) {
  const hidden = Math.max(needed - UPLOAD_LIMIT, 0);
  const lead =
    hidden > 0
      ? `**${hidden} picture${hidden === 1 ? '' : 's'} not shown.** GitHub attaches ${UPLOAD_LIMIT} a run, so new screens come first, dark phone then dark desktop, then the largest changes.`
      : `**${left} screen${left === 1 ? '' : 's'} not shown.**`;
  const full = runUrl ? ` [Full set of screenshots](${runUrl}).` : '';
  const link = page ? ` ${PAGE_MARK}` : full;
  const more = unlisted > 0 ? ` ${unlisted} more screen${unlisted === 1 ? '' : 's'} with no picture not listed.` : '';
  return `${lead}${link}${more}`;
}

type Draw = { links: Map<string, string>; names?: ReadonlyMap<string, string>; front: Set<Line> };

function picture({ links }: Draw, row: Line, side: Picture['side'], width: number) {
  const url = links.get(keyOf({ file: row.change.file, side }));
  if (!url) return 'not shown (too many pictures)';
  return `<img src="${html(url)}" alt="${html(`${row.label}, ${side}`)}" width="${width}">`;
}

/** What a view is, said under its screen's name: new, removed, resized or how much changed. */
function how(row: Line) {
  const c = row.change;
  if (c.kind === 'added') return 'new';
  if (c.kind === 'removed') return 'removed';
  return c.resized ? 'resized' : share(c.ratio ?? 0);
}

function bigRow(draw: Draw, row: Line) {
  const c = row.change;
  const width = shownWidth(row);
  const before = picture(draw, row, 'before', width);
  const after = c.kind === 'removed' ? 'removed' : picture(draw, row, 'after', width);
  const diff = c.kind === 'changed' && c.diff ? picture(draw, row, 'diff', width) : '–';
  return `| ${before} | ${after} | ${diff} |`;
}

function minorRow(draw: Draw, row: Line) {
  const look = row.change.look as Look;
  const where = picture(draw, row, 'where', Math.min(WHERE_WIDTH, look.width));
  const zoom = look.large ? picture(draw, row, 'diff', shownWidth(row)) : picture(draw, row, 'zoom', zoomWidth(look));
  return `| ${where} | ${zoom} |`;
}

const hasPicture = ({ links }: Draw, r: Line) =>
  (['before', 'after', 'diff', 'where', 'zoom'] as const).some((side) =>
    links.has(keyOf({ file: r.change.file, side })),
  );

/**
 * A view as a reader names it: `dark phone`, `light desktop`. An uncolumned shot is one-view, so never listed
 * among several.
 */
const viewName = (row: Line) => {
  const v = view(row);
  return `${v.dark ? 'dark' : 'light'}${v.size === 'other' ? '' : ` ${v.size}`}`;
};

/**
 * New views in one row, top-aligned cells: inline pictures share a baseline, leaving short
 * desktop shots hanging below tall phones'.
 */
const sideBySide = (pictures: readonly string[]) =>
  pictures.length < 2
    ? pictures.join('')
    : `<table><tr>${pictures.map((p) => `<td valign="top">${p}</td>`).join('')}</tr></table>`;

/** One kind's table, big or minor, or nothing. */
function tableOf(draw: Draw, rest: readonly Line[], kind: 'big' | 'minor') {
  const ofKind = rest.filter((r) => isMinor(r) === (kind === 'minor'));
  if (ofKind.length === 0) return '';
  const row = kind === 'big' ? bigRow : minorRow;
  return [...HEADERS[kind], ...ofKind.map((r) => row(draw, r))].join('\n');
}

/**
 * Some rows, as read: new views side by side (nothing to compare), then tables of big and minor
 * changes.
 */
function tablesOf(draw: Draw, all: readonly Line[]) {
  // A view with no picture at all is no row: one line says how many were left out.
  const group = all.filter((r) => hasPicture(draw, r));
  const missing = all.length - group.length;
  const fresh = group.filter((r) => r.change.kind === 'added');
  const rest = group.filter((r) => r.change.kind !== 'added');
  return [
    sideBySide(fresh.map((r) => picture(draw, r, 'after', shownWidth(r)))),
    ...(['big', 'minor'] as const).map((kind) => tableOf(draw, rest, kind)),
    missing > 0
      ? `Not shown, too many pictures: ${all
          .filter((r) => !hasPicture(draw, r))
          .map(viewName)
          .join(', ')}.`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** A screen's rows phone first, then desktop, then any other size, each as lines has them. */
const bySize = (group: readonly Line[]) =>
  [...group].sort((a, b) => ORDER.indexOf(view(a).size) - ORDER.indexOf(view(b).size));

/** How much each of a screen's front views changed: one number when the views agree, else each named. */
function saysOf(up: readonly Line[]) {
  const hows = up.map(how);
  if (new Set(hows).size <= 1) return hows[0] ?? '';
  return up
    .map((r, i) => {
      const size = view(r).size;
      return size === 'other' ? hows[i] : `${size} ${hows[i]}`;
    })
    .join(', ');
}

/** One screen's block of the description, and whether it goes in the minor fold. */
function block(draw: Draw, screen: string, group: Line[]) {
  // a name comes from the app's page: a word joiner stops `#12` or an address linking and closing
  // an issue
  const name = draw.names?.get(screen)?.replace(/#|www(?=\.)/gi, '$&\u2060') ?? screen;
  const up = bySize(group.filter((r) => draw.front.has(r)));
  const folded = bySize(group.filter((r) => !draw.front.has(r)));
  const says = saysOf(up);
  // A big change in a folded view keeps the screen out of the minor fold.
  const kind = group.every(isMinor) ? ('minor' as const) : ('big' as const);
  // A screen with no picture at all is its name and one line, with no fold.
  if (!group.some((r) => hasPicture(draw, r))) {
    return { kind, text: `<b>${html(name)}</b> · ${says}\n\nNot shown, too many pictures.` };
  }
  const parts = [`<b>${html(name)}</b> · ${says}`, tablesOf(draw, up)];
  if (folded.length > 0 && !folded.some((r) => hasPicture(draw, r))) {
    // Nothing to open: say so in place of an empty fold.
    parts.push(tablesOf(draw, folded));
  } else if (folded.length > 0) {
    parts.push(`<details><summary>Other views (${folded.length})</summary>\n\n${tablesOf(draw, folded)}\n\n</details>`);
  }
  return { kind, text: parts.join('\n\n') };
}

/** Every screen's block, big ones first, each behind its part marker. */
function screenParts(draw: Draw, screens: ReturnType<typeof byScreen>) {
  const made = [...screens].map(([name, group]) => ({ name, group, ...block(draw, name, group) }));
  const inOrder = [...made.filter((m) => m.kind === 'big'), ...made.filter((m) => m.kind === 'minor')];
  const parts = inOrder.flatMap(({ name, group, kind, text }) => {
    const state = must(group[0]).state;
    return ['', partMarker(state !== undefined && isScreenState(name) ? `${kind}:${name}` : kind), text];
  });
  return { parts, minorMade: made.some((m) => m.kind === 'minor') };
}

/** How many screens are new, gone or modified by their views; omitted screens' kinds aren't known. */
function kindsOf(rows: readonly Line[]) {
  // Parts (describe/describe.ts): `head`, `big:<state>`, `minor:<state>`, `fold:open`,
  // `fold:closed`. Uncolumned or unnameable ones are plain `big`/`minor`. Any big row makes a big
  // part.
  const kinds = { added: 0, modified: 0, removed: 0 };
  for (const group of byScreen(rows).values()) {
    if (group.every((r) => r.change.kind === 'added')) kinds.added++;
    else if (group.every((r) => r.change.kind === 'removed')) kinds.removed++;
    else kinds.modified++;
  }
  return kinds;
}

/**
 * The section's Markdown: summary, then screens: name, up-front table (frontOf), minor table,
 * others in `<details>`.
 *
 * @param input `links` by keyOf. `minor`: minor share for fold label. `omitted`: cut to fit.
 *   `left`: picture-less screens (leftOut). `needed`: all rows' pictures. `runUrl`: all shots.
 */
export function renderTable({
  rows,
  links,
  base,
  repo,
  onto,
  minor,
  omitted = 0,
  left = [],
  needed = 0,
  runUrl,
  page = false,
  names,
}: {
  rows: Line[];
  links: Map<string, string>;
  base: string;
  repo: string;
  onto?: string;
  minor: number;
  omitted?: number;
  left?: readonly string[];
  needed?: number;
  runUrl?: string;
  /** whether a before-and-after page is to be linked: PAGE_MARK goes where its line does */
  page?: boolean;
  /** each screen's name for a reader, by screenOf; one not in it shows as its state */
  names?: ReadonlyMap<string, string>;
}) {
  const draw: Draw = { links, names, front: new Set() };
  const count = new Set(rows.map(screenOf)).size;
  const allMinor = rows.every(isMinor);
  const unlisted = left.slice(NAMED);
  const shown = rows.filter((r) => !unlisted.includes(screenOf(r)));
  const front = frontOf(shown);
  const kinds = kindsOf(rows);
  const out = [
    partMarker('head'),
    summary({
      count: count + omitted,
      base,
      repo,
      onto,
      allMinor,
      kinds: omitted === 0 ? kinds : undefined,
    }),
  ];
  if (left.length > 0 || needed > UPLOAD_LIMIT) {
    out.push('', leftSentence(left.length, unlisted.length, needed, runUrl, page));
  } else if (page) {
    out.push('', PAGE_MARK);
  }
  if (omitted > 0) {
    out.push('', `${omitted} more screen${omitted === 1 ? '' : 's'} changed, not shown.`);
  }
  draw.front = front;
  const { parts, minorMade } = screenParts(draw, byScreen(shown));
  out.push(...parts);
  // The fold's label only when some screen goes in it: with none there is nothing to say.
  if (minorMade) {
    const pct = `${Number((minor * 100).toPrecision(2))}%`;
    out.push('', partMarker(allMinor ? 'fold:open' : 'fold:closed'), `Minor edge differences (under ${pct})`);
  }
  return out.join('\n');
}
