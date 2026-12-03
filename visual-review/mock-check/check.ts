// The rules a mock-vs-build pair has to pass before its page goes to the owner
// (ci#243), given what align.ts measured and the checklists written for it. Each
// failure says what to fix, since an agent reads it and acts on it.
//
// A checklist is one entry for each element of the mock, with its box on the screen
// (`y`, `h` in pixels), whether it matches, and for a deviation (the build differs on
// purpose) or an extra (the build has it, the mock doesn't) the reason. The author
// writes one; the independent reviewer writes another from the two images, and
// `crossCheck` holds the two to each other, so an element the author never noticed
// still shows.

import { BAND, share } from './align.ts';
import type { Aligned } from './align.ts';

/** The biggest height gap, in pixels, between a mock and its build. No deviation waives it. */
export const MAX_GAP = 8;
/** The share of a box or band's pixels that may differ before it counts as different. */
const DIFFERS = 0.002;
/** The most of the screen that deviations and extras may cover. */
const MAX_DEVIATING = 0.15;

export type Entry = {
  name: string;
  y: number;
  h: number;
  status: 'match' | 'deviation' | 'extra';
  reason?: string;
};

const isEntry = (e: unknown): e is Entry => {
  const x = e as Partial<Entry> | null;
  return (
    typeof x === 'object' &&
    x !== null &&
    typeof x.name === 'string' &&
    typeof x.y === 'number' &&
    typeof x.h === 'number' &&
    (x.status === 'match' || x.status === 'deviation' || x.status === 'extra') &&
    (x.reason === undefined || typeof x.reason === 'string')
  );
};

/**
 * Reads a checklist file's JSON, which an agent wrote, naming what is wrong with it.
 *
 * @param value parsed JSON
 */
export function entriesOf(value: unknown, what: string): Entry[] {
  if (!Array.isArray(value)) throw new Error(`${what}: expected a list of elements`);
  return value.map((e, i) => {
    if (!isEntry(e)) {
      throw new Error(
        `${what}: element ${i + 1} needs name, y, h, and status (match, deviation or extra)`,
      );
    }
    return e;
  });
}

/** How much of the screen (0 to 1) the deviating and extra boxes cover, overlaps counted once. */
function deviating(entries: readonly Entry[], height: number) {
  const covered = new Set<number>();
  for (const e of entries) {
    if (e.status === 'match') continue;
    for (let r = Math.max(0, Math.floor(e.y)); r < Math.min(height, Math.ceil(e.y + e.h)); r++) {
      covered.add(r);
    }
  }
  return covered.size / height;
}

/**
 * What stops one pair.
 *
 * @param aligned what align.ts measured
 * @param entries the author's checklist
 * @returns each failure as a line, none when it passes
 */
export function failures(aligned: Aligned, entries: readonly Entry[]) {
  const out: string[] = [];
  const { rows, width, height } = aligned;
  const gap = Math.abs(aligned.mockHeight - aligned.buildHeight);
  if (gap > MAX_GAP) {
    out.push(
      `height differs: mock ${aligned.mockHeight}px, build ${aligned.buildHeight}px (${gap}px apart, over ${MAX_GAP}px). A deviation can't waive this: redraw the mock at the real screen's height, or fix the build.`,
    );
  }
  if (entries.length === 0) out.push('the checklist is empty: list every element of the mock');
  for (const e of entries) {
    if (!(e.h > 0) || e.y < 0 || e.y + e.h > height) {
      out.push(`"${e.name}": its box (y ${e.y}, h ${e.h}) is outside the ${height}px screen`);
      continue;
    }
    if (e.status !== 'match' && !e.reason?.trim()) {
      out.push(`"${e.name}" is a ${e.status} with no reason: say why the build differs`);
    }
    if (e.status === 'match' && share(rows, width, e.y, e.h) > DIFFERS) {
      out.push(
        `"${e.name}" is marked match but differs from the mock at y ${e.y}-${e.y + e.h}: fix the build, or mark it a deviation with a reason`,
      );
    }
  }
  // A row that differs has to sit inside some element's box: a 1px box doesn't explain its band.
  const covered = new Set<number>();
  for (const e of entries) {
    for (let r = Math.max(0, Math.floor(e.y)); r < Math.min(height, Math.ceil(e.y + e.h)); r++) {
      covered.add(r);
    }
  }
  for (let top = 0; top < height; top += BAND) {
    const bottom = Math.min(height, top + BAND);
    let loose = 0;
    for (let r = top; r < bottom; r++) if (!covered.has(r)) loose += rows[r];
    if (loose / ((bottom - top) * width) > DIFFERS) {
      out.push(
        `unexplained difference at y ${top}-${bottom}: no element of the checklist covers it`,
      );
    }
  }
  const part = deviating(entries, height);
  if (part > MAX_DEVIATING) {
    out.push(
      `deviations and extras cover ${Math.round(part * 100)}% of the screen (the most is ${MAX_DEVIATING * 100}%): build the screen as the mock shows it`,
    );
  }
  return out;
}

/** Whether boxes `a` and `b` overlap by at least half of the smaller one. */
const overlaps = (a: Entry, b: Entry) => {
  const common = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return common > 0 && common >= Math.min(a.h, b.h) / 2;
};

/**
 * Holds the author's checklist and the reviewer's to each other: every element one lists has an
 * element of the other's at the same place.
 */
export function crossCheck(author: readonly Entry[], reviewer: readonly Entry[]) {
  const out: string[] = [];
  for (const r of reviewer) {
    if (!author.some((a) => overlaps(a, r))) {
      out.push(
        `the reviewer lists "${r.name}" at y ${r.y}-${r.y + r.h}, which the author's checklist lacks`,
      );
    }
  }
  for (const a of author) {
    if (!reviewer.some((r) => overlaps(a, r))) {
      out.push(
        `the author lists "${a.name}" at y ${a.y}-${a.y + a.h}, which the reviewer's checklist lacks`,
      );
    }
  }
  return out;
}
