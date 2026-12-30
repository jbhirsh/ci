// What is drawn over what (clipped, buried, hidden, faint, overlapping), and ticks the browser draws.

import type { Box, Finding, Item, Screen } from './types.ts';
import { make, num, within } from './rules-shared.ts';
import { must } from '../../lib/must.ts';

/** An `rgb(…)`/`rgba(…)` text as channels and alpha; '' (no fill) and fully transparent are null. */
export function rgba(c: string): [number, number, number, number] | null {
  const m = /^rgba?\(([^)]+)\)$/.exec(c.trim());
  if (!m) return null;
  const [r, g, b, a = 1] = must(m[1]).split(/[ ,/]/).filter(Boolean).map(Number);
  return a === 0 ? null : [must(r), must(g), must(b), a];
}

/** A colour as the page reads it: hex, with its alpha when it isn't solid; "none" for no colour. */
export function hex(c: string): string {
  const v = rgba(c);
  if (!v) return 'none';
  const h = v
    .slice(0, 3)
    .map((n) => Math.round(n).toString(16).padStart(2, '0'))
    .join('');
  return `#${h}${v[3] < 1 ? ` ${Math.round(v[3] * 100)}%` : ''}`;
}

/** Words a box cuts off: an ellipsis or a clip, so a person cannot read all of them. */
export function textClipped(screen: Screen): Finding[] {
  return screen.items
    .filter((it) => it.clipped)
    .map((it) =>
      make(
        it,
        'text-clipped',
        `${it.label} is cut short: its text does not fit its box`,
        `the box is ${Math.round(it.box.w)}px wide and the text runs past it`,
      ),
    );
}

/** A piece something else is drawn over: mostly hidden, or partly covered. */
export function buried(screen: Screen): Finding[] {
  return screen.items
    .filter((it) => (it.buried ?? 0) > 0)
    .map((it) => {
      const most = (it.buried ?? 0) >= 3;
      return make(
        it,
        'buried',
        `${it.label} is ${most ? 'hidden behind' : 'partly covered by'} something else`,
        `something else is drawn over ${it.buried} of 5 points on it`,
      );
    });
}

/** Something partly outside a box that hides what overflows it. */
export function hiddenPart(screen: Screen): Finding[] {
  return screen.items
    .filter((it) => it.cut)
    .map((it) =>
      make(
        it,
        'hidden-part',
        `${it.label} is partly hidden by the box it sits in`,
        'part of it lies outside a box that hides overflow',
      ),
    );
}

/** Text against its background: 4.5 to 1, or 3 to 1 for large text (WCAG AA). */
export const CONTRAST_MIN = 4.5;

export const CONTRAST_LARGE = 3;

/**
 * A tick the browser draws. WebKit's sits against the right edge (native-tick.integration.test.ts). Its
 * radio dot and dash are centred, so they pass.
 */
export function nativeTick(screen: Screen): Finding[] {
  return screen.items
    .filter((it) => it.nativeTick)
    .map((it) =>
      make(
        it,
        'native-tick',
        `${it.label} shows the browser's own tick, which sits off centre`,
        'WebKit draws a native tick against the right edge of its box: set appearance: none and draw it',
      ),
    );
}

export function contrast(screen: Screen): Finding[] {
  const out: Finding[] = [];
  for (const it of screen.items) {
    if (it.contrast === undefined) continue;
    // a picture needs 3 to 1 (WCAG 1.4.11), as large text does
    const large =
      it.kind === 'icon' || (!!it.font && (it.font.size >= 24 || (it.font.size >= 18.66 && it.font.weight >= 700)));
    const need = large ? CONTRAST_LARGE : CONTRAST_MIN;
    if (it.contrast >= need) continue;
    out.push({
      ...make(
        it,
        'contrast',
        `${it.label} is hard to read against what is behind it`,
        `contrast ${num(it.contrast)} to 1, at least ${need} to 1 is needed`,
      ),
      ...(it.contrastData
        ? {
            contrast: {
              ...it.contrastData,
              ratio: it.contrast,
              need,
              sample: it.label.replace(/^"(.*)"$/s, '$1'),
            },
          }
        : {}),
    });
  }
  return out;
}

/** The share of screen width a drawing spans before it is a backdrop for controls, by design. */
const BACKDROP = 0.9;

/** One piece is drawn over another by design: a menu over the page, or a list over its menu. */
function laidOver(a: Item, b: Item): boolean {
  if (!!a.floating !== !!b.floating) return true;
  const inside = (p: Item, q: Item) =>
    !!q.layers && !!p.layers && p.layers[0] !== q.layers[0] && p.layers.includes(must(q.layers[0]));
  return inside(a, b) || inside(b, a);
}

/** One is pinned (stuck to the screen or a scrolling box); the other is under it only until scrolled. */
function passingUnder(a: Item, b: Item): boolean {
  return (!!a.pinned && !!b.underBar) || (!!b.pinned && !!a.underBar);
}

/** Whether `a` is inside `b`, however deep. A tag in a span round a heading's last word is part of it. */
function insideOf(screen: Screen): (a: Item, b: Item) => boolean {
  const byId = new Map(screen.items.map((i) => [i.id, i]));
  return (a, b) => {
    for (let p: Item | undefined = a; p?.nested; p = byId.get(p.nested)) if (p.nested === b.id) return true;
    return false;
  };
}

/**
 * The words and controls that "runs into" judges together. Words inside the control are left out, as
 * are page layers and nested pieces.
 */
function runInPairs(screen: Screen): [text: Item, control: Item][] {
  const partOf = insideOf(screen);
  const controls = screen.items.filter((i) => i.kind === 'control');
  return screen.items
    .filter((i) => i.kind === 'text')
    .flatMap((t) =>
      controls
        .filter(
          (c) =>
            !(t.container === c.id || partOf(t, c) || partOf(c, t)) &&
            !(laidOver(t, c) || passingUnder(t, c)) &&
            !!t.scrollsUnder === !!c.scrollsUnder,
        )
        .map((c): [Item, Item] => [t, c]),
    );
}

/** How far two boxes reach into each other, across and down. */
function shared(a: Box, b: Box): { w: number; h: number } {
  return {
    w: Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x),
    h: Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y),
  };
}

/**
 * Whether any words' ink could run into a control, ink reaching at most `reach` past its box. It is
 * the only thing a stressed screen's picture is read for, so without this no picture is needed.
 */
export function wordsNearControls(screen: Screen, reach: number): boolean {
  return runInPairs(screen).some(([t, c]) => {
    const { x, y, w, h } = t.box;
    const near = shared({ x: x - reach, y: y - reach, w: w + 2 * reach, h: h + 2 * reach }, c.box);
    return near.w > 2 && near.h > 2;
  });
}

/** The part of an item's box that is drawn: a box that scrolls sideways hides the rest. */
const seenBox = ({ box, inView }: Item): Box => (inView ? { ...box, x: box.x + inView.from, w: inView.w } : box);

type PartOf = ReturnType<typeof insideOf>;
const isWordOrControl = (i: Item) => i.kind === 'control' || i.kind === 'text';
const overlaps = (a: Item, b: Item, { w, h }: { w: number; h: number }): Finding =>
  make(a, 'overlapping', `${a.label} overlaps ${b.label}`, `they share ${Math.round(w)} by ${Math.round(h)}px`);

/** Two of a kind drawn over each other. A control and the words in it are one thing: only like meets like. */
function likeOverlap(first: Item, second: Item, partOf: PartOf): Finding[] {
  const a = seenBox(first);
  const b = seenBox(second);
  if (first.kind !== second.kind) return [];
  // a word inside a heading is part of it; a menu is laid over the page by design
  if (partOf(first, second) || partOf(second, first)) return [];
  if (laidOver(first, second) || passingUnder(first, second)) return [];
  // a list that scrolls runs under the bar at its foot (a sheet's Show button) by design
  if (!!first.scrollsUnder !== !!second.scrollsUnder) return [];
  const { w, h } = shared(a, b);
  if (w <= 2 || h <= 2 || within(a, b) || within(b, a)) return [];
  return [overlaps(second, first, { w, h })];
}

/** Words running into a neighbouring control (an overlong note over its button), judged by ink. */
function runIns(screen: Screen): Finding[] {
  return runInPairs(screen).flatMap(([t, c]) => {
    // A field's words mirrored under it share its box. Cut by a scroll, their ink is read from what covers them.
    if (t.cutByScroll && within(t.box, c.box) && within(c.box, t.box)) return [];
    const a = t.ink ?? t.box;
    const over = seenBox(c);
    const { w, h } = shared(a, over);
    if (w <= 2 || h <= 2 || within(a, over) || within(over, a)) return [];
    return [
      make(t, 'overlapping', `${t.label} runs into ${c.label}`, `they share ${Math.round(w)} by ${Math.round(h)}px`),
    ];
  });
}

/** A control or words partly over a neighbouring picture or icon. */
function overPicture(t: Item, g: Item, partOf: PartOf): Finding[] {
  if (t.pinned || t.container === g.id || partOf(t, g) || partOf(g, t)) return [];
  if (laidOver(t, g)) return [];
  const { w, h } = shared(t.box, g.box);
  if (w <= 2 || h <= 2 || within(t.box, g.box) || within(g.box, t.box)) return [];
  return [overlaps(t, g, { w, h })];
}

/** Two controls or texts drawn over each other, neither inside the other; and words running into a control. */
export function overlapping(screen: Screen): Finding[] {
  const partOf = insideOf(screen);
  const cs = screen.items.filter(isWordOrControl);
  const pairs = cs.flatMap((first, i) => cs.slice(i + 1).flatMap((second) => likeOverlap(first, second, partOf)));
  // controls or words partly over a neighboring picture or icon (pill over dial). Clickless layers dodge hit tests,
  // so compare boxes.
  //
  // Screen-wide drawings are backdrops, edge-pinned ones overlaid layers. Photos and map tiles are layers, so only
  // svg counts.
  const drawings = screen.items.filter(
    (i) => (i.kind === 'icon' || (i.kind === 'image' && i.svg)) && !i.pinned && i.box.w < BACKDROP * screen.width,
  );
  const covering = cs.flatMap((t) => drawings.flatMap((g) => overPicture(t, g, partOf)));
  return [...pairs, ...runIns(screen), ...covering];
}

/** Whether two colours read differently: a step in a channel past what the eye tells apart, or in alpha. */
export function colourDiffers(a: string, b: string): boolean {
  const x = rgba(a);
  const y = rgba(b);
  if (!x || !y) return !!x !== !!y;
  return (
    // alpha is 0 to 1, so its step never passes the channel limit: it is judged on its own below
    x.some((n, i) => Math.abs(n - must(y[i])) > COLOUR_LIMIT) || Math.abs(x[3] - y[3]) > 0.08
  );
}

/** The most a colour channel may differ (out of 255) before it reads as another colour. */
const COLOUR_LIMIT = 6;
