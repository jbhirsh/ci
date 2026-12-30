// The pictures and the table a review hands to the attach job.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { assetLink } from './record.ts';
import { UPLOAD_LIMIT, isMinor, keyOf, renderTable, screenOf, summary } from './table.ts';
import { crop, enlarge, outlined, sideBySide } from './zoom.ts';
import { MAX_CHARS } from '../lib/comment.ts';
import type { Line, Picture } from './table.ts';
import type { Change } from './compare.ts';
import type { Image } from '../lib/pixels.ts';
import type { Look } from './zoom.ts';
import { must } from '../lib/must.ts';
import type { Io } from './review-types.ts';

/**
 * How many screens `all` has that `shown` doesn't.
 */
const dropped = (all: readonly Line[], shown: readonly Line[]) => {
  const count = (rows: readonly Line[]) => new Set(rows.map(screenOf)).size;
  return count(all) - count(shown);
};

/**
 * What decides layout besides pictures: the minor share and minor changes. Over the upload limit,
 * also picked pictures, lest the record's links land on others.
 */
export const layoutOf = (rows: readonly Line[], minor: number, pictures: readonly Picture[], needed: number) => {
  const over = needed > UPLOAD_LIMIT;
  return createHash('sha256')
    .update(
      `${minor}\n${rows.map((r) => `${r.change.file} ${isMinor(r) ? 'minor' : 'big'}`).join('\n')}${
        over ? `\npicked\n${pictures.map(keyOf).join('\n')}` : ''
      }`,
    )
    .digest('hex')
    .slice(0, 8);
};

/**
 * The section's local path for a picture, which the attach job swaps for
 * its link once it has uploaded it.
 */
export function pictureFile(i: number) {
  return `${String(i + 1).padStart(2, '0')}.png`;
}

/** An attachment's id, as long as GitHub's are (a UUID). */
export const SAMPLE_ID = '00000000-0000-0000-0000-000000000000';

/**
 * How much a `count`-picture section grows after upload: each `./01.png` becomes a link, the record
 * gains ids and commas.
 */
export function growth(section: string, count: number) {
  const files = new Set(Array.from({ length: count }, (_, i) => pictureFile(i)));
  let n = count * (SAMPLE_ID.length + 1);
  for (const [, local, file] of section.matchAll(/"(\.\/(\d+\.png))"/g)) {
    if (files.has(must(file))) n += assetLink(SAMPLE_ID).length - must(local).length;
  }
  return n;
}

/**
 * The pictures' bytes, in pick's order.
 */
export function pictureBytes(
  io: Io,
  { pictures, changes, before, after }: { pictures: Picture[]; changes: Change[]; before: string; after: string },
) {
  const byFile = new Map(changes.map((c) => [c.file, c]));
  /** A shot's pixels. */
  const image = (root: string, file: string) => io.pixels.read(readFileSync(path.join(root, file)));
  const png = (img: Image) => io.pixels.write(img);
  /**
   * The bytes of one picture: a shot as it is, pixelmatch's diff, or a
   * picture made from them (zoom.ts).
   */
  const bytes = (p: Picture, change: Change) => {
    const look = change.look;
    if (p.side === 'diff') return change.diff as Buffer;
    if (p.side === 'before' || p.side === 'after') {
      return readFileSync(path.join(p.side === 'before' ? before : after, p.file));
    }
    const l = look as Look;
    if (p.side === 'where') return png(outlined(image(after, p.file), l.places));
    // One picture of three patches side by side: the changed place in main's shot, the PR's,
    // pixelmatch's diff, equally enlarged.
    const patch = (img: Image) => enlarge(crop(img, l.zoom), l.scale);
    return png(
      sideBySide([
        patch(image(before, p.file)),
        patch(image(after, p.file)),
        patch(io.pixels.read(change.diff as Buffer)),
      ]),
    );
  };
  return pictures.map((p, i) => ({
    name: pictureFile(i),
    bytes: bytes(p, byFile.get(p.file) as Change),
  }));
}

/**
 * The finished section for `links`, by keyOf. GitHub caps descriptions at 65,536 characters. So tables over
 * MAX_CHARS less 20,000 and `slack` drop smallest screens, saying how many. `left` screens aren't dropped
 * twice.
 *
 * @param io
 * @param input slack: growth from links
 */
export function render(
  io: Io,
  {
    rows,
    links,
    base,
    onto,
    minor,
    slack,
    left,
    needed,
    run,
    page,
    names,
  }: {
    rows: Line[];
    links: Map<string, string>;
    base: string;
    onto: string;
    minor: number;
    slack: (section: string) => number;
    left: readonly string[];
    needed: number;
    /** the screenshot run, which holds every picture */
    run: number;
    /** whether to leave room for the before-and-after page's link */
    page: boolean;
    /** each screen's name for a reader, by screenOf */
    names: ReadonlyMap<string, string>;
  },
) {
  const screen = screenOf;
  let shown = rows;
  let section: string;
  for (;;) {
    section =
      shown.length === 0
        ? summary({ count: 0, base, onto, repo: io.repo })
        : renderTable({
            rows: shown,
            links,
            base,
            onto,
            repo: io.repo,
            minor,
            omitted: dropped(rows, shown),
            left,
            needed,
            runUrl: `https://github.com/${io.repo}/actions/runs/${run}`,
            page,
            names,
          });
    const droppable = shown.filter((r) => !left.includes(screen(r)));
    if (section.length + slack(section) <= MAX_CHARS - 20_000 || droppable.length <= 1) break;
    const last = screen(must(droppable[droppable.length - 1]));
    shown = shown.filter((r) => screen(r) !== last);
  }
  return section;
}
