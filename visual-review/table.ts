// The table `Visual changes` writes into a PR's or a mockup issue's
// description (ci#64, ci#87): one block per screen, largest change first. Pure: the comparison's changes and the attachment links come in,
// Markdown goes out. describe/ puts it between the `describe:visual-review`
// markers, or, a screen at a time, in the slots an author put under the
// changes that made them (ci#80).
//
// A change is big when at least `minor` of the screen's pixels differ (0.1%),
// or the shot is new, gone or resized; otherwise it's minor, and shows where
// it is and a zoom of it (zoom.ts) instead of a screen that looks the same.
// A screen is its name once, on a line above its table (ci#225): the table is
// `Before | After | Diff` for a big row, `Where | Zoom` for a minor one, one row
// a view, with no column for the screen or the size; a new screen's views are
// just its pictures side by side, with nothing to compare them with. Up front are the screen's
// dark phone and dark desktop rows (frontOf says which); every other view folds
// into one `<details>` under it. A screen whose rows, folded ones too, are all
// minor goes in the section's fold of minor edge differences.
//
// The section is parts (describe/describe.ts says how they're written): the
// summary line (`head`), one part a screen, whole (`big:<state>` or
// `minor:<state>`, the state without its `-dark` or `-light`; no state, for a shot no
// column takes, named by its path or a state a slot can't name), and the
// fold's label with whether it starts open (`fold:open` when every change is
// minor, `fold:closed` otherwise). Older sections had the tables' header rows
// as parts (`header:big`, `header:minor`) and joined the rows of many screens
// into one table; describe still reads them.
//
// A row is a screen in one of the app's `columns` (phone and desktop, light
// and dark), paired by lib/baselines.ts's rules. A shot no column takes gets
// a row of its own, named by its path.
//
// The pictures are GitHub attachments, uploaded into the description by
// the attach job (attach.ts, ci#144), which swaps each picture's local path
// in the table for its link; at most UPLOAD_LIMIT go up per result: gh attaches at most 50 files a
// command. pick() decides which, when they don't all fit (ci#209, ci#225):
// whole rows (after or zoom, before, diff), a new phone shot up front first,
// then the other new shots up front, the changed ones up front, then the
// folded views, new before changed (rank), the largest screen first and its phone before its
// desktop within a rank (order), until one doesn't fit. A picture
// left out says so in its cell; a screen left with none leaves the section,
// and a sentence under the summary says how many pictures are not shown and
// links the run holding the full set; each such screen says so on its own line. When they all
// fit, every picture goes up.

import path from 'node:path';
import { isScreenState, partMarker } from '../describe/describe.ts';
import { pairBaselines } from '../lib/baselines.ts';
import { WHERE_WIDTH, zoomWidth } from './zoom.ts';
import type { Change } from './compare.ts';
import type { Page } from './record.ts';
import type { Column } from '../lib/baselines.ts';
import type { Look } from './zoom.ts';

/**
 * Text as HTML, safe in a table cell: a `|` would end the cell, and GitHub
 * still reads Markdown inside HTML, so its marks (code, emphasis, links,
 * escapes) are entities too, and an `@` can't mention anyone.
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

/** The most pictures one result uploads. */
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
 * The width a row's pictures are shown at: its column's, unless that would show a tall screen
 * over MAX_SHOWN_HEIGHT or a desktop too small to read, never narrower than the MIN_ widths: a
 * very tall page shows taller than the cap rather than as an unreadable strip. A row whose shot size is unknown (a removed
 * one) keeps its column's width.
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
 * The changes as rows, in the table's order.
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
 * A row's view, read from the app's own names (ci#209, ci#225): BoardGames'
 * dark shots are states ending `-dark`, sift's a `Dark` column; a phone's
 * column has the word phone or mobile, a desktop's desktop, wide or laptop;
 * any other size (a tablet) is `other`.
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
 * A row's screen: its state without a trailing `-dark` or `-light` (ci#239: the light shot
 * folds under its dark screen), or its path for a shot no column takes.
 */
export const screenOf = (row: Line) => (row.state ?? row.label).replace(/-(dark|light)$/i, '');

/** The rows by screen, in the order the screens first appear. */
const byScreen = (rows: readonly Line[]) => {
  const screens = new Map<string, Line[]>();
  for (const row of rows) screens.set(screenOf(row), [...(screens.get(screenOf(row)) ?? []), row]);
  return screens;
};

/**
 * The rows shown up front (ci#225), the rest folding into "Other views": a
 * screen's dark phone and dark desktop rows, or its dark rows of any size; a
 * screen with none, its phone and desktop rows; a screen with neither, every row, so no screen is
 * hidden entirely. A shot no column takes is a screen of its own and is
 * never folded.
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
 * Whether a shot is the crawl's own (`coverage.spec.ts`, visual-coverage): it takes each state in each
 * project the state exists in, and the visual coverage check already fails a state it offers and does not
 * shoot, so a state only the desktop has (a chat panel the phone opens as a dialog) has no phone shot to miss.
 */
function crawled(row: Line): boolean {
  return /(^|\/)coverage\.spec\.ts-snapshots\//.test(row.change.file);
}

/**
 * The new screens shot on a desktop and not on a phone, by name, when the app's columns have both
 * (ci#257): its phone is the first thing the owner looks at, so a screen without one is a hole the
 * check refuses rather than a table the owner reads without it. An app whose columns name no phone
 * (sift's are themes) has none to miss. The crawl's shots are left out (crawled).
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
 * A row's place when the pictures don't all fit: 0, a new shot up front
 * that is a phone's; 1, any other new shot up front; 2, a changed shot up
 * front; 3, a new shot in the fold; 4, the rest.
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
 * Every picture the rows have, in the order that matters: one a row (a big
 * row's after, a minor row's zoom, or its diff when the change is too large
 * to zoom), then the rest of each row, then the diffs.
 */
export function allPictures(rows: readonly Line[]): Picture[] {
  const tiers: Picture[][] = [[], [], []];
  const add = (tier: number, file: string, side: Picture['side']) => tiers[tier].push({ file, side });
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
 * How rows sort when the pictures don't all fit: by rank, then the largest screen first (a
 * screen weighs as much as its heaviest row), then a screen's phone before its desktop. A
 * screen's rows stay together, so a limit that falls inside one cuts its last view, never
 * leaves a screen with a desktop picture and no phone one. Rows the order can't tell apart
 * keep the order `lines` gave them.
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
 * The pictures to upload, at most `limit`: allPictures' order when they all
 * fit; otherwise whole rows (after or zoom, before, diff) in order()'s order,
 * until one doesn't fit, which keeps as many of its pictures as do.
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
        (_, i) => [kinds.added, kinds.modified, kinds.removed][i] > 0,
      )
    : [];
  const what =
    count === 0
      ? 'none'
      : `${count} screen${count === 1 ? '' : 's'} changed${split.length > 0 && !(kinds && kinds.modified === count) ? ` (${split.join(', ')})` : ''}${allMinor ? ', all minor edge differences' : ''}`;
  return `Visual changes: ${what} · compared with ${onto} at [\`${base.slice(0, 7)}\`](https://github.com/${repo}/commit/${base})`;
}

/** The two tables' header rows. The screen's name is a line above its table, so no column holds it. */
const HEADERS = {
  big: ['| Before | After | Diff |', '|---|---|---|'],
  minor: ['| Where | Zoom: before, after, diff |', '|---|---|'],
};

/**
 * The summary line for pictures that don't all fit (ci#209, ci#225): how many
 * are not shown, the order they were kept in and a link to the run with the
 * full set. Each screen says for itself what of it is not shown; the first
 * NAMED with no picture at all keep a line of their own, and `unlisted` more
 * are only counted.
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

/**
 * The section's Markdown: the summary, then each screen as a part of its own.
 *
 * A screen is its name on a line, a table of the rows shown up front (its
 * dark phone and dark desktop, frontOf), a second table for its minor rows,
 * and the other views folded under it in a `<details>`; the part is a big one
 * when any of its rows is (a folded one too), else a minor one. describe puts a screen's part in
 * the slot named for its state, with or without `-dark` or `-light`.
 *
 * @param input `links`: each uploaded picture's attachment URL, by keyOf;
 *   `minor`: the share that makes a change minor, for the fold's label;
 *   `omitted`: how many more screens changed that `rows` leaves out to fit
 *   (review.ts); `left`: the screens of `rows` with no picture (leftOut),
 *   which keep a line saying so (the first NAMED), and `needed`: how many pictures all the rows
 *   have, for the sentence that says how many are not shown; `runUrl`: the
 *   run holding every screenshot, which that sentence links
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
  const picture = (row: Line, side: Picture['side'], width: number) => {
    const url = links.get(keyOf({ file: row.change.file, side }));
    if (!url) return 'not shown (too many pictures)';
    return `<img src="${html(url)}" alt="${html(`${row.label}, ${side}`)}" width="${width}">`;
  };
  const how = (row: Line) => {
    const c = row.change;
    return c.kind === 'added' ? 'new' : c.kind === 'removed' ? 'removed' : c.resized ? 'resized' : share(c.ratio ?? 0);
  };
  const bigRow = (row: Line) => {
    const c = row.change;
    const width = shownWidth(row);
    const before = picture(row, 'before', width);
    const after = c.kind === 'removed' ? 'removed' : picture(row, 'after', width);
    const diff = c.kind === 'changed' && c.diff ? picture(row, 'diff', width) : '–';
    return `| ${before} | ${after} | ${diff} |`;
  };
  const minorRow = (row: Line) => {
    const look = row.change.look as Look;
    const where = picture(row, 'where', Math.min(WHERE_WIDTH, look.width));
    const zoom = look.large ? picture(row, 'diff', shownWidth(row)) : picture(row, 'zoom', zoomWidth(look));
    return `| ${where} | ${zoom} |`;
  };
  const hasPicture = (r: Line) =>
    (['before', 'after', 'diff', 'where', 'zoom'] as const).some((side) =>
      links.has(keyOf({ file: r.change.file, side })),
    );
  /**
   * Some rows, as a reader takes them in: new views side by side in one line
   * (there is nothing to compare them with), then a table of the big changes
   * and one of the minor ones.
   */
  /** A view as a reader names it: `dark phone`, `light desktop`. (A shot no column takes is a screen of one view, so it is never named in a list of several.) */
  const viewName = (row: Line) => {
    const v = view(row);
    return `${v.dark ? 'dark' : 'light'}${v.size === 'other' ? '' : ` ${v.size}`}`;
  };
  /**
   * New views in one row, each in a cell of its own aligned to the top: inline pictures sit on
   * one baseline, which leaves a short desktop shot hanging at the bottom of a tall phone's.
   */
  const sideBySide = (pictures: readonly string[]) =>
    pictures.length < 2
      ? pictures.join('')
      : `<table><tr>${pictures.map((p) => `<td valign="top">${p}</td>`).join('')}</tr></table>`;
  const tablesOf = (all: readonly Line[]) => {
    // A view with no picture at all is no row: one line says how many were left out.
    const group = all.filter(hasPicture);
    const missing = all.length - group.length;
    const fresh = group.filter((r) => r.change.kind === 'added');
    const rest = group.filter((r) => r.change.kind !== 'added');
    return [
      sideBySide(fresh.map((r) => picture(r, 'after', shownWidth(r)))),
      ...(['big', 'minor'] as const).map((kind) => {
        const ofKind = rest.filter((r) => isMinor(r) === (kind === 'minor'));
        return ofKind.length === 0
          ? ''
          : [...HEADERS[kind], ...ofKind.map(kind === 'big' ? bigRow : minorRow)].join('\n');
      }),
      missing > 0
        ? `Not shown, too many pictures: ${all
            .filter((r) => !hasPicture(r))
            .map(viewName)
            .join(', ')}.`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  };

  const count = new Set(rows.map(screenOf)).size;
  const allMinor = rows.every(isMinor);
  const unlisted = left.slice(NAMED);
  const shown = rows.filter((r) => !unlisted.includes(screenOf(r)));
  const front = frontOf(shown);
  // Each screen is new, gone or modified by what its views did; omitted screens' kinds aren't known.
  const kinds = { added: 0, modified: 0, removed: 0 };
  for (const group of byScreen(rows).values()) {
    if (group.every((r) => r.change.kind === 'added')) kinds.added++;
    else if (group.every((r) => r.change.kind === 'removed')) kinds.removed++;
    else kinds.modified++;
  }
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
  const screens = byScreen(shown);
  /** A screen's rows phone first, then desktop, then any other size, each as lines has them. */
  const bySize = (group: readonly Line[]) =>
    [...group].sort((a, b) => ORDER.indexOf(view(a).size) - ORDER.indexOf(view(b).size));
  const block = (screen: string, group: Line[]) => {
    // a name comes from the app's own page: a word joiner keeps `#12` or an address in it
    // from becoming a link, which could close an issue
    const name = names?.get(screen)?.replace(/#|www(?=\.)/gi, '$&\u2060') ?? screen;
    const up = bySize(group.filter((r) => front.has(r)));
    const folded = bySize(group.filter((r) => !front.has(r)));
    // One number when the views agree; otherwise each is named, so a reader knows which is which.
    const hows = up.map(how);
    const says =
      new Set(hows).size <= 1
        ? (hows[0] ?? '')
        : up
            .map((r, i) => {
              const size = view(r).size;
              return size === 'other' ? hows[i] : `${size} ${hows[i]}`;
            })
            .join(', ');
    // A screen with no picture at all is its name and one line, with no fold.
    if (!group.some(hasPicture)) {
      return {
        kind: group.every(isMinor) ? 'minor' : 'big',
        text: `<b>${html(name)}</b> · ${says}\n\nNot shown, too many pictures.`,
      };
    }
    const parts = [`<b>${html(name)}</b> · ${says}`, tablesOf(up)];
    if (folded.length > 0 && !folded.some(hasPicture)) {
      // Nothing to open: say so in place of an empty fold.
      parts.push(tablesOf(folded));
    } else if (folded.length > 0) {
      parts.push(`<details><summary>Other views (${folded.length})</summary>\n\n${tablesOf(folded)}\n\n</details>`);
    }
    // A big change in a folded view keeps the screen out of the minor fold.
    return { kind: group.every(isMinor) ? 'minor' : 'big', text: parts.join('\n\n') };
  };
  let minorMade = false;
  for (const kind of ['big', 'minor'] as const) {
    for (const [name, group] of screens) {
      const made = block(name, group);
      if (made.kind !== kind) continue;
      if (kind === 'minor') minorMade = true;
      const state = group[0].state;
      out.push('', partMarker(state !== undefined && isScreenState(name) ? `${kind}:${name}` : kind), made.text);
    }
  }
  // The fold's label only when some screen goes in it: with none there is nothing to say.
  if (minorMade) {
    const pct = `${Number((minor * 100).toPrecision(2))}%`;
    out.push('', partMarker(allMinor ? 'fold:open' : 'fold:closed'), `Minor edge differences (under ${pct})`);
  }
  return out.join('\n');
}
