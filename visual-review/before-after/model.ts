// The before-and-after page's content: changed, new and removed screens by page. Views are phone or
// desktop, dark or light, with pictures and differences.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { screenOf, view } from '../table.ts';
import { changedBoxes } from './regions.ts';
import { shotFacts } from './shots.ts';
import type { Box } from './regions.ts';
import type { ShotFacts } from './shots.ts';
import type { Line, View } from '../table.ts';
import type { Image, Pixels } from '../../lib/pixels.ts';

export type Shown = { src: string; w: number; h: number };

type ScreenView = {
  size: View['size'];
  dark: boolean;
  before?: Shown;
  after?: Shown;
  boxes: Box[];
  /** the labelled parts of the screen that a change touches */
  changed: string[];
};

export type Screen = {
  name: string;
  popup?: string;
  /** a GIF's card (gifs.ts), and whether its one picture holds before and after */
  motion?: true;
  both?: true;
  views: ScreenView[];
};

export type PageGroup = { name: string; screens: Screen[] };

/** Turns a screenshot's pixels into the picture the page holds, as a data URI. */
export type Encode = (image: Image) => Promise<string>;

function title(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Whether a screen's state is the crawl's, which spells out its route's pattern. */
function isCrawled(screen: string) {
  return /(^|\/)route[-_]/.test(screen);
}

/**
 * A screen's page and name from its state: `poll-add` is Poll's Add. A crawled `route-…` state goes
 * on its path's page. It is named for what opened it (`Card deck golf, Start`), never for its
 * pattern file.
 */
export function nameOf(screen: string, facts?: ShotFacts): { page: string; name: string } {
  const plain = screen
    .replace(/\.png$/i, '')
    .split('/')
    .at(-1) as string;
  const parts = plain.split(/[-_]/).filter(Boolean);
  if (parts[0] === 'route' && facts?.path) {
    const at = facts.path.split('/').filter(Boolean);
    const page = title((at[0] ?? 'home').replace(/[-_]/g, ' '));
    const opened = facts.opened.map((step) => title(step.replace(/[-_/]/g, ' ')));
    // nothing opened: the route's own words (`/poll/new`), and the page's name for a bare route
    const own = at[0]?.split(/[-_]/).length ?? 0;
    const words = parts.slice(1 + own).filter((word) => word !== 'param' && word !== 'id');
    return { page, name: opened.join(', ') || title(words.join(' ')) || page };
  }
  const [first, ...rest] = parts;
  return { page: title(first ?? plain), name: title(rest.join(' ') || (first ?? plain)) };
}

/**
 * Tells apart same-named screens of one page, such as a list and detail. Each gets its path without
 * ids, then a number.
 */
function tellApart(screens: readonly (Screen & { path?: string })[]) {
  const shared = () => screens.filter((s) => screens.some((o) => o !== s && o.name === s.name));
  for (const s of shared()) {
    if (s.path) s.name = `${s.name} (${s.path.replace(/\/(\d+|[0-9a-f]{8,})(?=\/|$)/gi, '/id')})`;
  }
  const seen = new Map<string, number>();
  for (const s of shared()) {
    const n = (seen.get(s.name) ?? 0) + 1;
    seen.set(s.name, n);
    if (n > 1) s.name = `${s.name} ${n}`;
  }
  for (const s of screens) delete s.path;
}

/**
 * Each screen's PR-description name, by screenOf. Crawled screens are named as on the page, others
 * by state words. A one-step crawled name takes its page's (`Poll, New`).
 *
 * @param rows table rows
 * @param roots both shot trees, with coverage sidecars
 */
export function screenTitles(rows: readonly Line[], roots: readonly string[]): Map<string, string> {
  const facts = new Map(roots.flatMap((root) => [...shotFacts(root)]));
  const screens = new Map<string, Screen & { path?: string }>();
  for (const row of rows) {
    // a shot no column takes is named by its file, which says where it is
    if (row.state === undefined) continue;
    const screen = screenOf(row);
    const known = facts.get(row.change.file);
    const crawled = known?.path !== undefined && isCrawled(screen);
    // the first view with a crawled name keeps it, as on the page
    if (screens.get(screen)?.path !== undefined) continue;
    let name = title((screen.split('/').at(-1) as string).replace(/[-_]+/g, ' ').trim());
    if (crawled) {
      const made = nameOf(screen, known);
      const alone = !made.name.includes(', ') && made.page !== 'Home' && made.name !== made.page;
      name = alone ? `${made.page}, ${made.name}` : made.name;
    }
    screens.set(screen, { name: name || screen, views: [], ...(crawled ? { path: known.path } : {}) });
  }
  // numbered in the screens' own order, as the page numbers them, not the table's largest first
  const sorted = [...screens].sort(([a], [b]) => a.localeCompare(b));
  tellApart(sorted.map(([, s]) => s));
  return new Map(sorted.map(([screen, { name }]) => [screen, name]));
}

/** The parts a change touches, the smallest holding each place first, each named once. */
export function partsChanged(boxes: readonly Box[], facts: ShotFacts | undefined, width: number): string[] {
  if (!facts?.parts.length) return [];
  const scale = facts.width ? width / facts.width : 1;
  const names = new Set<string>();
  for (const box of boxes) {
    const [cx, cy] = [(box.x + box.w / 2) / scale, (box.y + box.h / 2) / scale];
    const holding = facts.parts
      .filter((p) => cx >= p.x && cx <= p.x + p.w && cy >= p.y && cy <= p.y + p.h)
      .sort((a, b) => a.w * a.h - b.w * b.h);
    if (holding[0]) names.add(holding[0].name);
  }
  return [...names];
}

type Reading = {
  before: string;
  after: string;
  pixels: Pick<Pixels, 'read' | 'match'>;
  encode: Encode;
  facts: ReturnType<typeof shotFacts>;
};

/** The screen a row is a view of, made if this is its first. Two folders can hold the same state. */
function entryFor(screens: Map<string, Screen>, row: Line, known: ShotFacts | undefined) {
  const screen = screenOf(row);
  const { name } = nameOf(screen, known);
  const { size, dark } = view(row);
  // lib/baselines.ts pairs by folder, so both are shown
  const taken = screens.get(screen)?.views.some((v) => v.size === size && v.dark === dark);
  const folder = path.posix.basename(path.posix.dirname(row.change.file));
  const key = taken ? `${screen} ${path.posix.dirname(row.change.file)}` : screen;
  const entry = screens.get(key) ?? { name: taken ? `${name} (${folder})` : name, views: [] };
  screens.set(key, entry);
  // a crawled screen's name already says what was opened
  const crawled = known?.path !== undefined && isCrawled(screen);
  if (crawled) Object.assign(entry, { path: known.path });
  if (known?.popups.length && !crawled) entry.popup = known.popups.join(', ');
  return { entry, size, dark };
}

/** Reads one row's pictures and adds the view of them to its screen. */
async function addView(pages: Map<string, Map<string, Screen>>, row: Line, reading: Reading) {
  const { before, after, pixels, encode, facts } = reading;
  const { change } = row;
  const image = (root: string) => pixels.read(readFileSync(path.join(root, change.file)));
  const old = change.kind === 'added' ? undefined : image(before);
  const now = change.kind === 'removed' ? undefined : image(after);
  const shown = async (img: Image): Promise<Shown> => ({ src: await encode(img), w: img.width, h: img.height });
  const known = facts.get(change.file);
  const { page } = nameOf(screenOf(row), known);
  const boxes = old && now ? changedBoxes(old, now, pixels) : [];
  const screens = pages.get(page) ?? new Map<string, Screen>();
  pages.set(page, screens);
  const { entry, size, dark } = entryFor(screens, row, known);
  entry.views.push({
    size,
    dark,
    ...(old ? { before: await shown(old) } : {}),
    ...(now ? { after: await shown(now) } : {}),
    boxes,
    // outlines, and so names, only where there is a picture after
    changed: partsChanged(boxes, known, now?.width ?? 0),
  });
}

/**
 * The changes' rows as pages of screens, pages and screens in name order.
 *
 * @param options `before`, `after`: the two shot trees
 */
export async function model({
  rows,
  before,
  after,
  pixels,
  encode,
}: {
  rows: readonly Line[];
  before: string;
  after: string;
  pixels: Pick<Pixels, 'read' | 'match'>;
  encode: Encode;
}): Promise<PageGroup[]> {
  const facts = new Map([...shotFacts(before), ...shotFacts(after)]);
  const pages = new Map<string, Map<string, Screen>>();
  for (const row of rows) await addView(pages, row, { before, after, pixels, encode, facts });
  const byName = <T>(a: [string, T], b: [string, T]) => a[0].localeCompare(b[0]);
  return [...pages].sort(byName).map(([name, screens]) => {
    const sorted = [...screens].sort(byName).map(([, s]) => s);
    tellApart(sorted);
    return { name, screens: sorted };
  });
}
