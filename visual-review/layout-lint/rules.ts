// The layout lint's rules (ci#250): pure functions from a measured screen to findings. Each
// finding is about one item, says what is off in a plain sentence (ratios and "a little", never a
// pixel width: the owner asked), and keeps the numbers apart in `measured`. An item the author
// marked `data-lint-ok="rule: reason"` still gets its finding, as `deliberate` with that reason,
// so the owner sees every exception. Limits: centring 0.5px, every other measure 1px.

import type { Box, Finding, Item, Ok, Rule, Screen } from './types.ts';

export const CENTRE_LIMIT = 0.5;
export const SIZE_LIMIT = 1;
/** The widest screen held to the phone's thumb limit. */
const PHONE_MAX = 520;
export const TAP_MIN = 44;
/** The most distinct text sizes a screen may use (title, body, subtext and two more). */
export const MAX_TEXT_SIZES = 5;
/** At exactly the most, a note: the phone may read calmer with one fewer (the owner, fog-and-frontier#397). */
export const PHONE_TEXT_SIZES = MAX_TEXT_SIZES - 1;

const num = (n: number) => +n.toFixed(2);
const centreX = (b: Box) => b.x + b.w / 2;
const centreY = (b: Box) => b.y + b.h / 2;

/** "about 2 times narrower", "slightly lower": how two measures compare, in words. */
export function ratio(a: number, b: number, more: string, less: string): string {
  const word = a > b ? more : less;
  const small = Math.min(a, b);
  // nothing to divide by: "8 million times smaller" says less than "far smaller"
  if (small <= 0.5) return `far ${word}`;
  const k = Math.max(a, b) / small;
  if (k < 1.1) return `slightly ${word}`;
  if (k < 1.2) return `a bit ${word}`;
  if (k < 1.4) return `a quarter ${word}`;
  return `about ${Math.round(k * 10) / 10} times ${word}`;
}

const say = (dist: number, up: string, down: string) =>
  `${Math.abs(dist) < 2 ? 'a little' : Math.abs(dist) < 6 ? 'some way' : 'far'} ${dist < 0 ? up : down}`;

function make(item: Item, rule: Rule, title: string, measured: string, other?: Item): Finding {
  const ok: Ok | undefined = item.ok?.find((o) => o.rule === rule);
  return {
    rule,
    severity: ok ? 'deliberate' : 'fix',
    item: item.id,
    other: other?.id,
    title,
    measured,
    reason: ok?.reason,
  };
}

/** An icon, number or label whose ink is not in the middle of its whole container. */
export function centred(screen: Screen): Finding[] {
  const byId = new Map(screen.items.map((i) => [i.id, i]));
  const out: Finding[] = [];
  for (const it of screen.items) {
    const c = it.container ? byId.get(it.container) : undefined;
    if (!it.ink || !c) continue;
    const dx = it.centres?.x ? centreX(it.ink) - centreX(c.box) : 0;
    const dy = it.centres?.y ? centreY(it.ink) - centreY(c.box) : 0;
    if (Math.abs(dx) <= CENTRE_LIMIT && Math.abs(dy) <= CENTRE_LIMIT) continue;
    const parts = [
      Math.abs(dy) > CENTRE_LIMIT ? say(dy, 'too high', 'too low') : '',
      Math.abs(dx) > CENTRE_LIMIT ? say(dx, 'too far left', 'too far right') : '',
    ].filter(Boolean);
    // the box it is centred in can carry the mark too: an icon off the middle of a
    // button is the button's to explain, and an icon component may pass no attributes
    const marked = { ...it, ok: [...(it.ok ?? []), ...(c.ok ?? [])] };
    out.push(
      make(
        marked,
        'centred',
        c.id === it.id
          ? `${it.label} sits ${parts.join(' and ')} in its box`
          : `${it.label} sits ${parts.join(' and ')} in ${c.label}`,
        `ink centre is ${num(dx)}px across and ${num(dy)}px down from the middle of ${c.label} (limit ${CENTRE_LIMIT}px)`,
      ),
    );
  }
  return out;
}

/** Items that share a container and a row: their ink should share one middle line. */
export function aligned(screen: Screen): Finding[] {
  const out: Finding[] = [];
  const byContainer = new Map<string, Item[]>();
  for (const it of screen.items) {
    if (!it.ink || !it.container || !it.centres?.y) continue;
    byContainer.set(it.container, [...(byContainer.get(it.container) ?? []), it]);
  }
  for (const items of byContainer.values()) {
    if (items.length < 2) continue;
    const mid = items.map((i) => centreY(i.ink as Box)).sort((a, b) => a - b)[
      Math.floor(items.length / 2)
    ];
    for (const it of items) {
      const dy = centreY(it.ink as Box) - mid;
      // only items in the same row: their ink spans overlap in height
      const sameRow = items.every(
        (o) => Math.abs(centreY(o.ink as Box) - mid) < (o.ink as Box).h || o === it,
      );
      if (!sameRow || Math.abs(dy) <= CENTRE_LIMIT) continue;
      out.push(
        make(
          it,
          'aligned',
          `${it.label} is ${say(dy, 'higher', 'lower')} than the others beside it`,
          `ink centre is ${num(dy)}px from the row's middle line (limit ${CENTRE_LIMIT}px)`,
        ),
      );
    }
  }
  return out;
}

const groups = (items: Item[], key: (i: Item) => string | undefined, min = 3) => {
  const m = new Map<string, Item[]>();
  for (const it of items) {
    const k = key(it);
    if (k) m.set(k, [...(m.get(k) ?? []), it]);
  }
  return [...m.values()].filter((g) => g.length >= min);
};

/** The most common value, counting values within `tol` as one. */
function usual(values: number[], tol: number): number {
  let best = values[0];
  let bestN = 0;
  for (const v of values) {
    const n = values.filter((w) => Math.abs(w - v) <= tol).length;
    if (n > bestN) [best, bestN] = [v, n];
  }
  return best;
}

/** Same-kind items should be one width and one height, with exceptions marked. */
export function sameSize(screen: Screen): Finding[] {
  const out: Finding[] = [];
  for (const all of groups(screen.items, (i) => i.group, 2)) {
    for (const dim of ['w', 'h'] as const) {
      // a pill is as wide as its words: only the height of those is held to its neighbours
      const g = dim === 'w' ? all.filter((i) => !i.hugs) : all;
      if (g.length < 2) continue;
      const word = dim === 'w' ? ['wider', 'narrower'] : ['taller', 'shorter'];
      const noun = dim === 'w' ? 'width' : 'height';
      if (g.length === 2) {
        // two of a kind can't name an odd one out, so the second says how it differs from the first
        const [a, b] = g;
        if (Math.abs(a.box[dim] - b.box[dim]) > SIZE_LIMIT) {
          out.push(
            make(
              b,
              'same-size',
              `${b.label} is ${ratio(b.box[dim], a.box[dim], word[0], word[1])} than ${a.label} beside it`,
              `${noun} ${num(b.box[dim])}px against ${num(a.box[dim])}px (limit ${SIZE_LIMIT}px)`,
              a,
            ),
          );
        }
        continue;
      }
      const u = usual(
        g.map((i) => i.box[dim]),
        SIZE_LIMIT,
      );
      for (const it of g) {
        const v = it.box[dim];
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
  }
  return out;
}

/** Siblings in a stack share a left edge, and the gaps between them match. */
export function sameEdges(screen: Screen): Finding[] {
  const out: Finding[] = [];
  for (const g of groups(screen.items, (i) => i.stack)) {
    // a stack is one above another: items side by side (a row of buttons) have no shared left edge
    const tops = [...g].sort((a, b) => a.box.y - b.box.y);
    if (tops.some((it, i) => i > 0 && it.box.y < tops[i - 1].box.y + tops[i - 1].box.h - 1))
      continue;
    const left = usual(
      g.map((i) => i.box.x),
      SIZE_LIMIT,
    );
    for (const it of g) {
      const d = it.box.x - left;
      if (Math.abs(d) > SIZE_LIMIT) {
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
    const gaps = sorted.slice(1).map((it, i) => it.box.y - (sorted[i].box.y + sorted[i].box.h));
    const gap = usual(gaps, SIZE_LIMIT);
    gaps.forEach((v, i) => {
      if (Math.abs(v - gap) <= SIZE_LIMIT) return;
      out.push(
        make(
          sorted[i + 1],
          'same-gaps',
          `The space above ${sorted[i + 1].label} is ${ratio(v, gap, 'bigger', 'smaller')} than between the others`,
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
  const sizes = [...new Set(text.map((i) => (i.font as { size: number }).size))].sort(
    (a, b) => b - a,
  );
  if (sizes.length === MAX_TEXT_SIZES) {
    const it = text.find((i) => i.font?.size === sizes[sizes.length - 1]) as Item;
    out.push({
      rule: 'text-sizes',
      severity: 'note',
      item: it.id,
      title: `The screen uses ${MAX_TEXT_SIZES} text sizes, the most allowed: the phone may read calmer with ${PHONE_TEXT_SIZES}`,
      measured: `sizes ${sizes.join(', ')}px (at most ${MAX_TEXT_SIZES})`,
    });
  }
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

/** A control a thumb has to hit answers a tap over at least 44px each way. */
export function tapArea(screen: Screen): Finding[] {
  const out: Finding[] = [];
  // the 44px thumb limit is the phone's: a wider screen is used with a pointer (the app's `sm:` from 521px)
  if (screen.width > PHONE_MAX) return out;
  for (const it of screen.items) {
    if (it.kind !== 'control') continue;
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

/** Nothing passes the screen's edge. */
export function onScreen(screen: Screen): Finding[] {
  const out: Finding[] = [];
  for (const it of screen.items) {
    if (it.scrolls) continue;
    const over = Math.max(-it.box.x, it.box.x + it.box.w - screen.width);
    if (over <= 0.5) continue;
    out.push(
      make(
        it,
        'on-screen',
        `${it.label} runs off the edge of the screen`,
        `${num(over)}px past the ${screen.width}px screen`,
      ),
    );
  }
  return out;
}

/**
 * Every rule that needs only one screen, run on the build or on the mock (the owner wants a
 * mock's own centring, sizes and edges held too, so a slip is fixed before it is built).
 */
export function lint(
  screen: Screen,
  scale?: readonly number[],
  side: 'mock' | 'build' = 'build',
): Finding[] {
  const found = [
    ...centred(screen),
    ...aligned(screen),
    ...sameSize(screen),
    ...sameEdges(screen),
    ...textSizes(screen, scale),
    ...tapArea(screen),
    ...onScreen(screen),
  ];
  return side === 'mock' ? found.map((f) => ({ ...f, side })) : found;
}

/**
 * The build against the mock: the same item (same `key`) has to be in the same place, size and
 * text size. A taller thing above moves what is below it, so an item's place is judged by the
 * gap to the nearest item wholly above it (as the mock has that gap), never by the items beside it
 * or the ones that contain it: only a change beyond what the one above explains counts.
 */
export function matchesMock(mock: Screen, build: Screen): Finding[] {
  const out: Finding[] = [];
  const theirs = new Map(mock.items.filter((i) => i.key).map((i) => [i.key as string, i]));
  const pairs = build.items
    .filter((i) => i.key && theirs.has(i.key))
    .map((it) => ({ it, m: theirs.get(it.key as string) as Item }))
    .sort((a, b) => a.it.box.y - b.it.box.y);
  for (const { it, m } of pairs) {
    const above = pairs
      .filter(
        (p) =>
          p.it !== it &&
          p.it.box.y + p.it.box.h <= it.box.y + SIZE_LIMIT &&
          p.m.box.y + p.m.box.h <= m.box.y + SIZE_LIMIT,
      )
      .sort((a, b) => b.it.box.y + b.it.box.h - (a.it.box.y + a.it.box.h))[0];
    const dy = above
      ? it.box.y - (above.it.box.y + above.it.box.h) - (m.box.y - (above.m.box.y + above.m.box.h))
      : it.box.y - m.box.y;
    const dx = it.box.x - m.box.x;
    const dw = it.box.w - m.box.w;
    const dh = it.box.h - m.box.h;
    const about = (title: string, measured: string) =>
      out.push(make(it, 'matches-mock', title, measured, m));
    if (Math.abs(dy) > SIZE_LIMIT) {
      about(
        `${it.label} sits ${say(dy, 'higher', 'lower')} than in the mock`,
        `${num(dy)}px from the mock's place${above ? ` below ${above.it.label}` : ''} (limit ${SIZE_LIMIT}px)`,
      );
    }
    if (Math.abs(dx) > SIZE_LIMIT) {
      about(
        `${it.label} sits ${say(dx, 'further left', 'further right')} than in the mock`,
        `${num(dx)}px across from the mock's place`,
      );
    }
    if (Math.abs(dw) > SIZE_LIMIT) {
      about(
        `${it.label} is ${ratio(it.box.w, m.box.w, 'wider', 'narrower')} than in the mock`,
        `width ${num(it.box.w)}px, mock ${num(m.box.w)}px`,
      );
    }
    if (Math.abs(dh) > SIZE_LIMIT) {
      about(
        `${it.label} is ${ratio(it.box.h, m.box.h, 'taller', 'shorter')} than in the mock`,
        `height ${num(it.box.h)}px, mock ${num(m.box.h)}px`,
      );
    }
    if (it.font && m.font && it.font.size !== m.font.size) {
      about(
        `The text of ${it.label} is ${ratio(it.font.size, m.font.size, 'bigger', 'smaller')} than in the mock`,
        `${it.font.size}px, mock ${m.font.size}px`,
      );
    }
  }
  return out;
}

/** How many individual checks `lint` ran on a screen, so a list can say how many passed. */
export function checkCount(screen: Screen): number {
  const grouped = (key: (i: Item) => string | undefined) =>
    groups(screen.items, key).reduce((n, g) => n + g.length, 0);
  return (
    screen.items.filter((i) => i.ink && i.centres && i.container).length +
    grouped((i) => i.group) * 2 +
    grouped((i) => i.stack) * 2 +
    screen.items.filter((i) => i.font).length +
    screen.items.filter((i) => i.kind === 'control').length +
    screen.items.length
  );
}

/**
 * Every finding for a measured build (and its mock), derived from the screens: severity comes only
 * from the `data-lint-ok` marks the items carry, so a result file can't talk a finding away.
 */
export function findingsOf(build: Screen, mock?: Screen, scale?: readonly number[]): Finding[] {
  return [
    ...lint(build, scale),
    ...(mock ? [...lint(mock, scale, 'mock'), ...matchesMock(mock, build)] : []),
  ];
}
