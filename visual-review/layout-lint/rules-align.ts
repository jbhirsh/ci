// Rows and columns: alignment, sizes, edges, text sizes and tap areas.

import type { Box, Finding, Item, Screen } from './types.ts';
import {
  CENTRE_LIMIT,
  MAX_TEXT_SIZES,
  PHONE_MAX,
  SIZE_LIMIT,
  TAP_MIN,
  centreY,
  inSentence,
  make,
  num,
  ratio,
  say,
} from './rules-shared.ts';
import { must } from '../../lib/must.ts';

/** How close side-by-side controls sit to count as one row of buttons. */
const BESIDE_GAP = 24;

/** How far apart the left edges of one column's items may be (a shifted item is still in its column). */
const COLUMN_SLACK = 12;

/** The pieces that hold more than a label, such as a card with a picture or several lines. They aren't buttons. */
function holdersOf(screen: Screen): Set<string | undefined> {
  const words = new Map<string | undefined, number>();
  for (const i of screen.items) if (i.kind === 'text') words.set(i.container, (words.get(i.container) ?? 0) + 1);
  return new Set([
    ...screen.items
      .filter((i) => i.container !== i.id && (i.kind === 'image' || i.kind === 'control' || i.kind === 'box'))
      .map((i) => i.container),
    ...[...words].filter(([, n]) => n > 1).map(([id]) => id),
  ]);
}

/** Whether `b` stands close after `a` on the same line, neither a field. */
function besides(a: Item, b: Item): boolean {
  const gap = b.box.x - (a.box.x + a.box.w);
  const overlap = Math.min(a.box.y + a.box.h, b.box.y + b.box.h) - Math.max(a.box.y, b.box.y);
  const sameRow = overlap >= Math.min(a.box.h, b.box.h) / 2;
  // a field (an input, a textarea) is not a button: a button is not held to its height
  return gap >= 0 && gap <= BESIDE_GAP && sameRow && !a.field && !b.field;
}

/** How two buttons beside each other differ in height, text size or weight. */
function unlike(a: Item, b: Item): Finding[] {
  const out: Finding[] = [];
  if ((a.group === undefined || a.group !== b.group) && Math.abs(a.box.h - b.box.h) > SIZE_LIMIT) {
    out.push(
      make(
        b,
        'same-size',
        `${b.label} is ${ratio(b.box.h, a.box.h, 'taller', 'shorter')} than ${a.label} beside it`,
        `height ${num(b.box.h)}px against ${num(a.box.h)}px (limit ${SIZE_LIMIT}px)`,
        a,
      ),
    );
  }
  return [...out, ...unlikeText(a, b)];
}

/** How their text differs. An icon button beside a text button shares its height, but has no text to compare. */
function unlikeText(a: Item, b: Item): Finding[] {
  if (!a.font || !b.font) return [];
  if (Math.abs(a.font.size - b.font.size) > 0.5) {
    const message = `${b.label} has ${ratio(b.font.size, a.font.size, 'bigger', 'smaller')} text than ${a.label} beside it`;
    return [make(b, 'same-size', message, `text ${num(b.font.size)}px against ${num(a.font.size)}px`, a)];
  }
  // the chosen one of a set is bolder by design: only pieces alike in chosenness share a weight
  if (Math.abs(a.font.weight - b.font.weight) < 100 || !a.current !== !b.current) return [];
  const message = `${b.label} is ${b.font.weight > a.font.weight ? 'bolder' : 'lighter'} than ${a.label} beside it`;
  return [make(b, 'same-size', message, `weight ${b.font.weight} against ${a.font.weight}`, a)];
}

/**
 * Side-by-side buttons in a row (Reset, Done) are one family whatever their classes: same height,
 * text size and weight. Different kinds (icon and text buttons) aren't compared.
 */
export function buttonsBeside(screen: Screen): Finding[] {
  const out: Finding[] = [];
  const holders = holdersOf(screen);
  const controls = screen.items.filter((i) => i.kind === 'control');
  for (const all of groups(controls, (i) => i.stack, 1)) {
    const row = [...all].sort((a, b) => a.box.x - b.box.x);
    for (let i = 1; i < row.length; i++) {
      const a = must(row[i - 1]);
      const b = must(row[i]);
      if (besides(a, b) && !holders.has(a.id) && !holders.has(b.id)) out.push(...unlike(a, b));
    }
  }
  return out;
}

/** How far from the middle a row may sit and still count as centred in its box (px). */
const CENTRED_ROW = 2;

/** Where a row sits in the smallest painted box round it that is wider than the row itself. */
function placeOf(screen: Screen, row: Item[]) {
  const left = must(row[0]).box.x;
  const right = must(row[row.length - 1]).box.x + must(row[row.length - 1]).box.w;
  const top = Math.min(...row.map((i) => i.box.y));
  const bottom = Math.max(...row.map((i) => i.box.y + i.box.h));
  let box: Item | undefined;
  for (const c of screen.items) {
    if (c.kind !== 'box' || c.box.w <= right - left + 8) continue;
    const b = c.box;
    if (b.x > left + 1 || b.x + b.w < right - 1 || b.y > top + 1 || b.y + b.h < bottom - 1) continue;
    if (!box || b.w * b.h < box.box.w * box.box.h) box = c;
  }
  if (!box) return undefined;
  const before = left - box.box.x;
  const after = box.box.x + box.box.w - right;
  const where = Math.abs(before - after) <= 2 * CENTRED_ROW ? 'centred' : before < after ? 'left' : 'right';
  return { where, before, after };
}

/** The rows of one name that sit unlike most of them. */
function oddlyPlaced(screen: Screen, name: string, same: Item[][]): Finding[] {
  const out: Finding[] = [];
  const placed = same.flatMap((r) => {
    const at = placeOf(screen, r);
    return at ? [{ row: r, at }] : [];
  });
  const tally = new Map<string, number>();
  for (const p of placed) tally.set(p.at.where, (tally.get(p.at.where) ?? 0) + 1);
  if (tally.size < 2) return [];
  // the way most of them sit is the way they should; a tie goes to the first one
  const usual = must([...tally.entries()].sort((a, b) => b[1] - a[1])[0])[0];
  const labels = name.split('|').join(' and ');
  for (const p of placed) {
    if (p.at.where === usual) continue;
    out.push(
      make(
        must(p.row[0]),
        'placed-alike',
        `${labels} sit at the ${p.at.where === 'centred' ? 'middle' : p.at.where} here, but ${usual === 'centred' ? 'in the middle' : `at the ${usual}`} of their box in the other ${tally.get(usual)} place${tally.get(usual) === 1 ? '' : 's'}`,
        `gap ${num(p.at.before)}px before and ${num(p.at.after)}px after the row, ${p.at.where}`,
      ),
    );
  }
  return out;
}

/**
 * The same row of named buttons must align alike everywhere: all centered, left or right. A row is
 * two or more `data-lint-key` controls on a line; same names make same rows. The box is the nearest
 * wider painted ancestor.
 */
export function placedAlike(screen: Screen): Finding[] {
  const rows = new Map<string, Item[][]>();
  const named = screen.items.filter((i) => i.kind === 'control' && i.explicit && i.key);
  for (const row of groups(named, (i) => i.stack, 2)) {
    const sorted = [...row].sort((a, b) => a.box.x - b.box.x);
    const name = sorted.map((i) => (i.key as string).replace(/#\d+$/, '')).join('|');
    rows.set(name, [...(rows.get(name) ?? []), sorted]);
  }
  return [...rows].flatMap(([name, same]) => oddlyPlaced(screen, name, same));
}

const span = (i: Item) => i.ink as Box;
const overlapY = (a: Box, b: Box) => Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);

/** Rows: an item joins the first row it shares at least half its height with. */
function inRows(items: Item[]): Item[][] {
  const rows: Item[][] = [];
  for (const it of [...items].sort((a, b) => span(a).y - span(b).y)) {
    const row = rows.find((r) => r.some((o) => overlapY(span(o), span(it)) >= Math.min(span(o).h, span(it).h) / 2));
    if (row) row.push(it);
    else rows.push([it]);
  }
  return rows;
}

/** The row's items whose ink middle sits off the line of the others. */
function offLine(row: Item[]): Finding[] {
  const tall = Math.max(...row.map((i) => span(i).h));
  const main = row.filter((i) => span(i).h * 2 >= tall);
  const mid = must(main.map((i) => centreY(span(i))).sort((a, b) => a - b)[Math.floor(main.length / 2)]);
  return main.flatMap((it) => {
    const dy = centreY(span(it)) - mid;
    if (Math.abs(dy) <= CENTRE_LIMIT) return [];
    const message = `${it.label} is ${say(dy, 'higher', 'lower')} than the others beside it`;
    const detail = `ink centre is ${num(dy)}px from the row's middle line (limit ${CENTRE_LIMIT}px)`;
    return [make(it, 'aligned', message, detail)];
  });
}

/**
 * Items sharing a container and row share an ink middle line. A row is items whose ink overlaps in
 * height. Marks under half the tallest ink (dots, dashes) are exempt.
 */
export function aligned(screen: Screen): Finding[] {
  // under a bar only where the page is scrolled to: its ink is partly the bar's
  const inked = screen.items.filter((i) => i.ink && i.centres?.y && !i.cutByScroll && !i.underBar);
  return groups(inked, (i) => i.container, 1)
    .flatMap(inRows)
    .flatMap(offLine);
}

export const groups = (items: Item[], key: (i: Item) => string | undefined, min = 3) => {
  const m = new Map<string, Item[]>();
  for (const it of items) {
    const k = key(it);
    if (k) m.set(k, [...(m.get(k) ?? []), it]);
  }
  return [...m.values()].filter((g) => g.length >= min);
};

/** The most common value, counting values within `tol` as one. */
export function usual(values: number[], tol: number): number {
  let best = values[0] ?? Number.NaN;
  let bestN = 0;
  for (const v of values) {
    const n = values.filter((w) => Math.abs(w - v) <= tol).length;
    if (n > bestN) [best, bestN] = [v, n];
  }
  return best;
}

/**
 * Icons are compared only when together: a leading icon and a far-end chevron do different jobs.
 */
const ICON_NEAR = 24;

/** A box thinner than this (px) is a line or bar, not a piece held to its neighbours' size. */
const THIN = 8;

function groupsApart(all: Item[][]): Item[][] {
  const out: Item[][] = [];
  for (const g of all) {
    if (must(g[0]).kind !== 'icon') {
      out.push(g);
      continue;
    }
    const sorted = [...g].sort((a, b) => a.box.x - b.box.x || a.box.y - b.box.y);
    let run: Item[] = [];
    for (const it of sorted) {
      const last = run[run.length - 1];
      const sameRow = !!last && Math.min(last.box.y + last.box.h, it.box.y + it.box.h) > Math.max(last.box.y, it.box.y);
      const near =
        !!last &&
        (sameRow
          ? it.box.x - (last.box.x + last.box.w) <= ICON_NEAR
          : it.box.y - (last.box.y + last.box.h) <= ICON_NEAR);
      if (run.length && !near) {
        out.push(run);
        run = [];
      }
      run.push(it);
    }
    out.push(run);
  }
  return out;
}

/** Words wrapping to more lines make their control taller: only equal line counts share a height. */
function byLineCount(items: Item[], dim: 'w' | 'h'): Iterable<Item[]> {
  const counted = new Map<number, Item[]>();
  for (const i of items) {
    // and a box for several lines of typing is held only to the others like it
    const n = dim === 'h' ? (i.multiline ? 0 : (i.lines ?? 1)) : 1;
    counted.set(n, [...(counted.get(n) ?? []), i]);
  }
  return counted.values();
}

/** Same-kind items should be one width and one height, with exceptions marked. */
export function sameSize(screen: Screen): Finding[] {
  const out: Finding[] = [];
  // a thin bar or rule (line, progress track, skeleton) is as long as drawn, not as neighbors
  const drawn = screen.items.filter((i) => !(i.kind === 'box' && Math.min(i.box.w, i.box.h) < THIN));
  const pictures = new Set(screen.items.filter((i) => i.kind === 'image' && i.container).map((i) => i.container));
  for (const all of groupsApart(groups(drawn, (i) => i.group, 2))) {
    // a pill is as wide as its words; a picture or cover as its shape. Only their heights are held
    const wide = all.filter((i) => !i.hugs && i.kind !== 'image' && !pictures.has(i.id));
    for (const g of byLineCount(wide, 'w')) sameSizeOf(g, 'w', out);
    for (const g of byLineCount(all, 'h')) sameSizeOf(g, 'h', out);
  }
  return out;
}

/** An item's size to compare. A key's is over the squares it spans: a keypad's wide 0 is three. */
const sizeOf = (it: Item, dim: 'w' | 'h'): number => (it.square ?? it.box)[dim];

/** One family of items, one dimension: the odd one out, or how two of a kind differ. */
function sameSizeOf(g: Item[], dim: 'w' | 'h', out: Finding[]): void {
  const word: [string, string] = dim === 'w' ? ['wider', 'narrower'] : ['taller', 'shorter'];
  const noun = dim === 'w' ? 'width' : 'height';
  if (g.length === 2) {
    // two of a kind can't name an odd one out, so the second says how it differs from the first
    const [a, b] = g;
    if (Math.abs(sizeOf(must(a), dim) - sizeOf(must(b), dim)) > SIZE_LIMIT) {
      out.push(
        make(
          must(b),
          'same-size',
          `${must(b).label} is ${ratio(sizeOf(must(b), dim), sizeOf(must(a), dim), word[0], word[1])} than ${must(a).label} beside it`,
          `${noun} ${num(sizeOf(must(b), dim))}px against ${num(sizeOf(must(a), dim))}px (limit ${SIZE_LIMIT}px)`,
          a,
        ),
      );
    }
    return;
  }
  const u = usual(
    g.map((i) => sizeOf(i, dim)),
    SIZE_LIMIT,
  );
  for (const it of g) {
    const v = sizeOf(it, dim);
    if (Math.abs(v - u) <= SIZE_LIMIT) continue;
    out.push(
      make(
        it,
        'same-size',
        `${it.label} is ${ratio(v, u, word[0], word[1])} than the others like it`,
        `${noun} ${num(v)}px, the rest ${num(u)}px (limit ${SIZE_LIMIT}px)`,
      ),
    );
  }
}

/** Siblings in a stack share a left edge, and the gaps between them match. */
export function sameEdges(screen: Screen): Finding[] {
  const out: Finding[] = [];
  // a grid (two-column chips) is judged by column: left edges within COLUMN_SLACK are one column
  const columns = (g: Item[]): Item[][] => {
    const sorted = [...g].sort((a, b) => a.box.x - b.box.x);
    const cols: Item[][] = [];
    for (const it of sorted) {
      const last = cols[cols.length - 1];
      if (last && it.box.x - must(last[0]).box.x <= COLUMN_SLACK) last.push(it);
      else cols.push([it]);
    }
    return cols;
  };
  // one above another: no item starts above the foot of the one before it
  const below = (g: Item[]) => {
    const tops = [...g].sort((a, b) => a.box.y - b.box.y);
    return !tops.some((it, i) => i > 0 && it.box.y < must(tops[i - 1]).box.y + must(tops[i - 1]).box.h - 1);
  };
  // a stack is one above another: items side by side (a row of buttons) have no shared left edge
  const stacks = groups(screen.items, (i) => i.stack).flatMap((g) =>
    below(g)
      ? [g]
      : // only a grid of one width has columns: wrapped chips of different widths are a flow, with no shared edge
        g.every((i) => Math.abs(i.box.w - must(g[0]).box.w) <= SIZE_LIMIT)
        ? columns(g).filter((c) => c.length >= 3 && below(c))
        : [],
  );
  for (const g of stacks) {
    const left = usual(
      g.map((i) => i.box.x),
      SIZE_LIMIT,
    );
    // a stack may align middle or right (centered buttons): only a stack aligned no way has an odd
    // one out
    const lined = (edge: (i: Item) => number) => {
      const at = usual(g.map(edge), SIZE_LIMIT);
      return g.every((i) => Math.abs(edge(i) - at) <= SIZE_LIMIT);
    };
    const otherWay = lined((i) => i.box.x + i.box.w / 2) || lined((i) => i.box.x + i.box.w);
    for (const it of g) {
      const d = it.box.x - left;
      if (!otherWay && Math.abs(d) > SIZE_LIMIT) {
        out.push(
          make(
            it,
            'same-edges',
            `${it.label} starts ${say(d, 'further left', 'further right')} than the others in its stack`,
            `left edge ${num(it.box.x)}px, the rest ${num(left)}px (limit ${SIZE_LIMIT}px)`,
          ),
        );
      }
    }
    const sorted = [...g].sort((a, b) => a.box.y - b.box.y);
    // a gap with words or a picture between the two is not a gap between neighbours
    const between = (a: Item, b: Item) =>
      screen.items.some(
        (o) =>
          !g.includes(o) &&
          o.kind !== 'box' &&
          o.box.w > 1 &&
          o.box.h > 1 &&
          o.box.y >= a.box.y + a.box.h - 1 &&
          o.box.y + o.box.h <= b.box.y + 1 &&
          o.box.x < Math.max(a.box.x + a.box.w, b.box.x + b.box.w) &&
          o.box.x + o.box.w > Math.min(a.box.x, b.box.x),
      );
    const gaps = sorted.slice(1).map((it, i) => it.box.y - (must(sorted[i]).box.y + must(sorted[i]).box.h));
    const plain = gaps.map((v, i) => !between(must(sorted[i]), must(sorted[i + 1])));
    const gap = usual(
      gaps.filter((_, i) => plain[i]),
      SIZE_LIMIT,
    );
    gaps.forEach((v, i) => {
      if (!plain[i] || Math.abs(v - gap) <= SIZE_LIMIT) return;
      out.push(
        make(
          must(sorted[i + 1]),
          'same-gaps',
          `The space above ${must(sorted[i + 1]).label} is ${ratio(v, gap, 'bigger', 'smaller')} than between the others`,
          `gap ${num(v)}px, the rest ${num(gap)}px (limit ${SIZE_LIMIT}px)`,
        ),
      );
    });
  }
  return out;
}

/** Text sizes: at most five on the screen, and the build's own set, so none is odd. */
export function textSizes(screen: Screen, scale?: readonly number[]): Finding[] {
  const out: Finding[] = [];
  const text = screen.items.filter((i) => i.font);
  const sizes = [...new Set(text.map((i) => (i.font as { size: number }).size))].sort((a, b) => b - a);
  if (sizes.length > MAX_TEXT_SIZES) {
    const count = (s: number) => text.filter((i) => i.font?.size === s).length;
    const rare = [...sizes].sort((a, b) => count(a) - count(b))[0];
    const it = text.find((i) => i.font?.size === rare) as Item;
    out.push(
      make(
        it,
        'text-sizes',
        `The screen uses ${sizes.length} text sizes, and ${it.label} is the odd one out`,
        `sizes ${sizes.join(', ')}px (at most ${MAX_TEXT_SIZES})`,
      ),
    );
  }
  if (sizes.length === MAX_TEXT_SIZES) {
    const it = must(text[0]);
    out.push({
      rule: 'text-sizes',
      severity: 'warning',
      item: it.id,
      title: `The screen uses ${sizes.length} text sizes, the most allowed`,
      measured: `sizes ${sizes.join(', ')}px: on a phone, 4 reads more cleanly`,
    });
  }
  if (scale) {
    for (const it of text) {
      const s = (it.font as { size: number }).size;
      if (!scale.some((n) => Math.abs(n - s) < 0.05)) {
        out.push(
          make(
            it,
            'text-sizes',
            `${it.label} is in a text size the scale doesn't have`,
            `${s}px, the scale is ${scale.join(', ')}px`,
          ),
        );
      }
    }
  }
  return out;
}

/**
 * A thumb control needs a tap area at least 44px each way. Inline sentence links or buttons are
 * WCAG 2.5.8's exception: growing them would push words apart.
 */
export function tapArea(screen: Screen): Finding[] {
  const out: Finding[] = [];
  // the 44px thumb limit is the phone's: a wider screen is used with a pointer (the app's `sm:` from 521px)
  if ((screen.viewport ?? screen.width) > PHONE_MAX) return out;
  const wordsOf = inSentence(screen);
  for (const it of screen.items) {
    if (it.kind !== 'control' || it.untappable || wordsOf(it)) continue;
    const t = it.tap ?? it.box;
    if (t.w >= TAP_MIN - 0.5 && t.h >= TAP_MIN - 0.5) continue;
    out.push(
      make(
        it,
        'tap-area',
        `${it.label} is too small to tap easily`,
        `tap area ${num(t.w)} by ${num(t.h)}px (at least ${TAP_MIN})`,
      ),
    );
  }
  return out;
}
