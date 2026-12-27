// The layout lint's rules (ci#250): pure functions from a measured screen to findings. Limits:
// centering 0.5px, every other measure 1px.

import type { Box, Dir, Finding, Item, Ok, Rule, Screen, Stress } from './types.ts';
import { copyFindings } from './copy.ts';
import { numberFindings, textColumn } from './numbers.ts';
import { motionLengths } from './motion.ts';

export const CENTRE_LIMIT = 0.5;
/** The limit for a control that stacks an icon and its words. */
export const MIXED_LIMIT = 1;
/** A painted box's contents may sit this much nearer one edge than the other, or this close to an edge. */
const PAD_SLACK = 4;
const PAD_MIN = 6;
/**
 * A box is as roomy above its words as below, to this many px. Measured from first-line capitals to last baseline, so
 * descenders don't count. Lopsided boxes look off.
 */
const PAD_EVEN = 0.5;
export const SIZE_LIMIT = 1;
/** The widest screen held to the phone's thumb limit. */
const PHONE_MAX = 520;
export const TAP_MIN = 44;
/** The most distinct text sizes a screen may use (title, body, subtext and two more). */
export const MAX_TEXT_SIZES = 5;

const num = (n: number) => +n.toFixed(2);
/** Whether `a` lies inside `b`, to half a pixel at each edge. */
const within = (a: Box, b: Box) =>
  a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.x + a.w <= b.x + b.w + 0.5 && a.y + a.h <= b.y + b.h + 0.5;
/** The share of `a`'s area that `b` lies over (negative or NaN when they do not overlap). */
const overlapShare = (a: Box, b: Box) => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 ? (w * h) / (a.w * a.h) : 0;
};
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

/**
 * Findings are plain sentences about one item: ratios and "a little", never pixel widths, as the
 * owner asked. Numbers go in `measured`. Marked items still show, as `deliberate`.
 */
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

const OVERHANG: Record<string, string> = {
  top: 'above the box',
  bottom: 'below the box',
  left: 'past the box on the left',
  right: 'past the box on the right',
};

/**
 * One side's room against the other, in words. Negative room is content sticking out ("sticks out
 * 9px above the box"), never "-9px".
 */
export function roomText(lo: number, tight: string, hi: number, rule: string): string {
  if (lo >= 0) return `${num(lo)}px on the ${tight} side against ${num(hi)}px on the other (${rule})`;
  return `the content sticks out ${num(-lo)}px ${OVERHANG[tight] ?? `past the ${tight} of the box`} (the other side has ${num(hi)}px of room; ${rule})`;
}

const OPPOSITE: Record<string, string> = {
  top: 'bottom',
  bottom: 'top',
  left: 'right',
  right: 'left',
};

/** `roomText` short, for a list of failures (the check above the list says the rule): "sticks out 9px above the box (29px of room below)". */
export function roomShort(lo: number, tight: string, hi: number): string {
  const far = OPPOSITE[tight] ?? 'other';
  if (lo >= 0) return `${num(lo)}px of room on the ${tight}, ${num(hi)}px on the ${far}`;
  return `sticks out ${num(-lo)}px ${OVERHANG[tight] ?? `past the ${tight} of the box`} (${num(hi)}px of room on the ${far})`;
}

/**
 * A painted box (card, row, pill) with contents far closer to one edge than the opposite, or hard
 * against it.
 */
export function padded(screen: Screen): Finding[] {
  const out: Finding[] = [];
  const kids = new Map<string | undefined, Item[]>();
  for (const it of screen.items) {
    if (it.container === it.id || it.kind === 'box') continue;
    kids.set(it.container, [...(kids.get(it.container) ?? []), it]);
  }
  const isPainted = (i: Item) => {
    const p = i.paint;
    return !!p && !!(rgba(p.bg) || p.border) && p.radius > 0;
  };
  for (const c of screen.items) {
    if (!isPainted(c) || c.box.w > screen.width * 0.9) continue;
    // cut off by the screen's edge or its list: the inset measured is not the real one
    if (c.cutByScroll) continue;
    // a switch's track or a slider's rail holds a knob at one end by design: insets follow the control's state
    if (c.travel) continue;
    // a card shows its own words, controls, painted rows and pictures; a nested painted box counts as one piece
    const nested = screen.items.filter(
      (i) => i.kind === 'box' && isPainted(i) && within(i.box, c.box) && i.box.h < c.box.h,
    );
    const inNested = (i: Item) => nested.some((n) => n !== i && within(i.box, n.box));
    const direct = kids.get(c.id) ?? [];
    // a picture drawn in a frame inside the card (its frame is not its container) is contents too
    const pictures = screen.items.filter(
      (i) => i.kind === 'image' && !direct.includes(i) && within(i.box, c.box) && !inNested(i),
    );
    // a self-contained button counts as contents too, beside words or pictures: painted by shape, plain by words
    const controls = screen.items
      .filter((i) => i.kind === 'control' && i.container === i.id && within(i.box, c.box) && !inNested(i))
      .map((i) => (i.style && (rgba(i.style.bg) || i.style.border) ? { ...i, ink: i.box } : i));
    // an unpainted or square box, such as a row under a divider line, holds the card's contents
    const rows = screen.items
      .filter((i) => i.kind === 'box' && !isPainted(i) && within(i.box, c.box))
      .flatMap((i) => kids.get(i.id) ?? []);
    const words = [...direct, ...pictures, ...rows, ...nested.filter((n) => !inNested(n))];
    // a box of only buttons (segmented track, toolbar) sets them close by design: they count only beside words or
    // pictures
    if (words.length === 0) continue;
    const inside = [...words, ...controls];
    const drawn = inside.map((i) => i.ink ?? i.box);
    const x0 = Math.min(...drawn.map((b) => b.x));
    const y0 = Math.min(...inside.map((i) => i.caps?.top ?? (i.ink ?? i.box).y));
    const x1 = Math.max(...drawn.map((b) => b.x + b.w));
    const y1 = Math.max(...inside.map((i) => i.caps?.base ?? (i.ink ?? i.box).y + (i.ink ?? i.box).h));
    const gaps = {
      top: y0 - c.box.y,
      bottom: c.box.y + c.box.h - y1,
      left: x0 - c.box.x,
      right: c.box.x + c.box.w - x1,
    };
    for (const [a, b] of [
      ['top', 'bottom'],
      ['left', 'right'],
    ] as const) {
      const lo = Math.min(gaps[a], gaps[b]);
      const hi = Math.max(gaps[a], gaps[b]);
      const vertical = a === 'top';
      // a box the layout made taller than its words (stretched panel, set height) has room below by layout, not
      // padding
      const evenly = vertical && c.fits !== false;
      if (evenly ? hi - lo <= PAD_EVEN : hi - lo <= PAD_SLACK || lo >= PAD_MIN) continue;
      const tight = gaps[a] < gaps[b] ? a : b;
      out.push(
        make(
          c,
          'padded',
          evenly && lo >= PAD_MIN
            ? `${c.label} has more room on its ${tight === 'top' ? 'bottom' : 'top'} side than on its ${tight}`
            : `${c.label} has no room on its ${tight} side`,
          roomText(
            lo,
            tight,
            hi,
            `the contents should sit at least ${PAD_MIN}px from each edge, or evenly${evenly ? ` to ${PAD_EVEN}px` : ''}`,
          ),
        ),
      );
    }
  }
  return out;
}

/** The room a painted button or pill leaves between its own label and its painted edge, at least. */
const LABEL_ROOM = 6;
/** A control shorter than this is a badge or a count, set tight by design. */
const BADGE_HEIGHT = 24;
/**
 * A painted button or pill with only its label needs room on both sides, centered (`padded` can't see it). Badges,
 * icon buttons, wrapped or cut-off labels, icons beside words and touching segments are skipped.
 */
export function labelRoom(screen: Screen): Finding[] {
  const out: Finding[] = [];
  const controls = screen.items.filter((i) => i.kind === 'control');
  const paintedBox = (i: Item) => !!i.style && !!(rgba(i.style.bg) || i.style.border);
  for (const c of controls) {
    if (!c.wordsBox || c.container !== c.id || !c.font || !paintedBox(c) || c.style!.radius <= 0) continue;
    if (c.iconOnly || c.mixed || c.clipped || (c.lines ?? 1) > 1 || c.box.h < BADGE_HEIGHT) continue;
    // a segment of a track touches the next one by design
    const touching = controls.some(
      (o) =>
        o !== c &&
        paintedBox(o) &&
        o.box.y < c.box.y + c.box.h &&
        c.box.y < o.box.y + o.box.h &&
        (Math.abs(o.box.x - (c.box.x + c.box.w)) <= 2 || Math.abs(c.box.x - (o.box.x + o.box.w)) <= 2),
    );
    if (touching) continue;
    const left = c.wordsBox.x - c.box.x;
    const right = c.box.x + c.box.w - (c.wordsBox.x + c.wordsBox.w);
    const lo = Math.min(left, right);
    const hi = Math.max(left, right);
    const tight = left < right ? 'left' : 'right';
    if (lo < LABEL_ROOM) {
      out.push(
        make(
          c,
          'padded',
          `${c.label} has no room on its ${tight} side`,
          roomText(lo, tight, hi, `the label should sit at least ${LABEL_ROOM}px from each edge of its button`),
        ),
      );
    } else if (hi - lo > SIZE_LIMIT && hi - lo <= ALIGNED_BY_DESIGN) {
      out.push(
        make(
          c,
          'padded',
          `${c.label} is off the middle of its button`,
          `${num(left)}px of room on the left, ${num(right)}px on the right (they should match to ${SIZE_LIMIT}px)`,
        ),
      );
    }
  }
  return out;
}

/**
 * A label further than this off its button's middle is aligned that way by design (a left-aligned row), not slipped.
 */
const ALIGNED_BY_DESIGN = 12;
/** How far under a heading its body text can be and still be its body. */
const BODY_REACH = 320;
/**
 * A heading (h1 to h6 or role) must not be smaller than its component's body text unless heavier. Small capital
 * section labels may be. Headings without text below aren't judged. Other headings don't count as that text.
 */
export function headingSize(screen: Screen): Finding[] {
  const out: Finding[] = [];
  const zone = (i: Item) => (i.component ?? i.area ?? []).join('/');
  const words = screen.items.filter((i) => i.kind === 'text' && i.font);
  for (const h of words.filter((i) => i.heading && !i.upper)) {
    const lines = words.filter(
      (b) =>
        !b.heading &&
        zone(b) === zone(h) &&
        b.box.y >= h.box.y + h.box.h - 1 &&
        b.box.y <= h.box.y + h.box.h + BODY_REACH,
    );
    // the body is the text following the heading, not the biggest thing under it (a stat's number may be larger)
    const first = lines.reduce<Item | undefined>((m, b) => (!m || b.box.y < m.box.y ? b : m), undefined);
    if (!first) continue;
    const biggest = first.font!.size;
    const heaviest = first.font!.weight;
    if (h.font!.size > biggest) continue;
    if (h.font!.weight > heaviest) continue;
    out.push(
      make(
        h,
        'text-sizes',
        `${h.label} is a heading but no larger than the text under it`,
        `heading ${num(h.font!.size)}px (weight ${h.font!.weight}), the text under it is ${num(biggest)}px (weight ${heaviest}): a heading should be larger, or heavier at the same size`,
      ),
    );
  }
  return out;
}

/** Whether another piece, neither holding nor held by the box, lies over at least a tenth of it. */
function coveredBy(screen: Screen, c: Item, under: boolean): boolean {
  return screen.items.some(
    (o) =>
      !within(o.box, c.box) &&
      !within(c.box, o.box) &&
      // a list that scrolls runs under the bar at its foot: any of it under the bar is hidden
      overlapShare(c.box, o.box) >= (under && !o.scrollsUnder ? 0.001 : 0.1),
  );
}

/**
 * Whether a floating layer or a stuck bar that isn't the box's own is over any of it. Its paint is in the picture, so
 * the ink read there isn't the piece's alone.
 */
function paintedOver(items: readonly Item[], c: Item): boolean {
  return items.some((o) => {
    const stuck = !!o.pinned && !c.pinned;
    if (!stuck && !(o.floating && o.layers?.[0] !== c.layers?.[0])) return false;
    // a box round this one is what it sits on. A layer inside it is its own part, unless stuck over the page.
    if (within(c.box, o.box) || (!stuck && within(o.box, c.box))) return false;
    const w = Math.min(c.box.x + c.box.w, o.box.x + o.box.w) - Math.max(c.box.x, o.box.x);
    const h = Math.min(c.box.y + c.box.h, o.box.y + o.box.h) - Math.max(c.box.y, o.box.y);
    return w > 2 && h > 2;
  });
}

/** The smallest box holding both. */
const union = (a: Box, b: Box): Box => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};

/**
 * An icon, number or label whose ink is not in the middle of its whole container. `drawn` is every piece in the
 * picture: one that isn't under review still paints over one that is.
 */
export function centred(screen: Screen, drawn: readonly Item[] = screen.items): Finding[] {
  const byId = new Map(screen.items.map((i) => [i.id, i]));
  const out: Finding[] = [];
  for (const it of screen.items) {
    const c = it.container ? byId.get(it.container) : undefined;
    if (!it.ink || !c) continue;
    // an icon drawn inside a label's own box (a heart before its count) is centred with the label, as one
    const label = (o: Item) =>
      o.kind === 'text' && (o.container === it.container || o.id === it.container) && within(it.box, o.box);
    if (it.kind === 'icon' && screen.items.some(label)) continue;
    // nor is an icon beside words the control draws itself (a ::before vote count): no box to measure
    if (it.kind === 'icon' && c.pseudoWords) continue;
    // words and icons in one centered row (label and chevron) center as one: the first word judges it
    const row = screen.items.filter(
      (o) =>
        o.ink &&
        c.id !== it.id &&
        o.container === it.container &&
        (o.kind === 'icon' || o.kind === 'text') &&
        (it.kind === 'icon' || it.kind === 'text') &&
        it.centres?.x &&
        o.centres?.x &&
        o.box.y < it.box.y + it.box.h &&
        it.box.y < o.box.y + o.box.h,
    );
    if (row.some((o) => o.kind === 'text' && (it.kind === 'icon' || o.box.x < it.box.x))) continue;
    if (it.kind === 'icon' && row.some((o) => o.box.x < it.box.x)) continue;
    // (an icon's own box holds itself, the same ink again)
    const icons = screen.items.filter(
      (o) =>
        o.kind === 'icon' && o.ink && (o.container === it.container || o.container === it.id) && within(o.box, it.box),
    );
    let ink = [...icons, ...row].reduce((u, o) => union(u, o.ink as Box), it.ink);
    // a painted disc behind an icon among words counts, however faint (too faint for ink): width runs to its edges
    for (const disc of screen.items) {
      if (disc.kind !== 'box' || disc.id === it.id || disc.container !== it.container || !within(disc.box, it.box))
        continue;
      if (!screen.items.some((i) => i.kind === 'icon' && i.container === disc.id)) continue;
      const x = Math.min(ink.x, disc.box.x);
      ink = { ...ink, x, w: Math.max(ink.x + ink.w, disc.box.x + disc.box.w) - x };
    }
    // an item the screen's edge cuts has only part of its ink in the picture: nothing to measure
    if (
      it.box.y < -0.5 ||
      it.box.y + it.box.h > screen.height + 0.5 ||
      it.box.x < -0.5 ||
      it.box.x + it.box.w > screen.width + 0.5
    )
      continue;
    // something drawn over part of its box (an open menu) hides ink: the visible rest isn't its middle
    if (coveredBy(screen, c, !!(c.scrollsUnder || it.scrollsUnder)) || paintedOver(drawn, c)) continue;
    // a piece or box scrolled partly out of its list: the picture holds only the remaining ink
    if (it.cutByScroll || c.cutByScroll) continue;
    const dx = it.centres?.x ? centreX(ink) - centreX(c.box) : 0;
    const dy = it.centres?.y ? centreY(ink) - centreY(c.box) : 0;
    // an icon over its label: the ink is both, and each icon's drawing moves its middle a little
    const limit = it.mixed ? MIXED_LIMIT : CENTRE_LIMIT;
    if (Math.abs(dx) <= limit && Math.abs(dy) <= limit) continue;
    const parts = [
      Math.abs(dy) > limit ? say(dy, 'too high', 'too low') : '',
      Math.abs(dx) > limit ? say(dx, 'too far left', 'too far right') : '',
    ].filter(Boolean);
    // the centering box may carry the mark too. An off-center icon is the button's to explain, and
    // icon components may drop attributes
    const marked = { ...it, ok: [...(it.ok ?? []), ...(c.ok ?? [])] };
    out.push(
      make(
        marked,
        'centred',
        c.id === it.id
          ? `${it.label} sits ${parts.join(' and ')} in its box`
          : `${it.label} sits ${parts.join(' and ')} in ${c.label}`,
        `ink centre is ${num(dx)}px across and ${num(dy)}px down from the middle of ${c.label} (limit ${limit}px)`,
      ),
    );
  }
  return out;
}

/**
 * An icon beside control words (sparkle before "Regenerate") or a centered row's words (winner's crown) sits at
 * capital mid-height. Uneven padding or descenders may hide this from centering checks. Icons above words aren't
 * beside them.
 */
export function besideWords(screen: Screen): Finding[] {
  const byId = new Map(screen.items.map((i) => [i.id, i]));
  const out: Finding[] = [];
  for (const it of screen.items) {
    const words = it.beside ?? (it.container ? byId.get(it.container)?.words : undefined);
    if (it.kind !== 'icon' || !it.ink || !words) continue;
    if (it.box.x < words.x + words.w && words.x < it.box.x + it.box.w) continue;
    // scrolled partly out of its list: the picture holds only the rest of its ink
    if (it.cutByScroll) continue;
    const dy = centreY(it.ink) - centreY(words);
    if (Math.abs(dy) <= MIXED_LIMIT) continue;
    out.push(
      make(
        it,
        'aligned',
        `${it.label} is ${say(dy, 'higher', 'lower')} than the words beside it`,
        `ink centre is ${num(dy)}px from the middle of the words' capitals (limit ${MIXED_LIMIT}px)`,
      ),
    );
  }
  return out;
}

/** How close side-by-side controls sit to count as one row of buttons. */
const BESIDE_GAP = 24;
/** How far apart the left edges of one column's items may be (a shifted item is still in its column). */
const COLUMN_SLACK = 12;

/**
 * Side-by-side buttons in a row (Reset, Done) are one family whatever their classes: same height,
 * text size and weight. Different kinds (icon and text buttons) aren't compared.
 */
export function buttonsBeside(screen: Screen): Finding[] {
  const out: Finding[] = [];
  const stacks = new Map<string, Item[]>();
  for (const it of screen.items) {
    if (it.kind !== 'control' || !it.stack) continue;
    stacks.set(it.stack, [...(stacks.get(it.stack) ?? []), it]);
  }
  // a control holding more than its label isn't a button: a card with picture, box, another control or several lines
  const words = new Map<string | undefined, number>();
  for (const i of screen.items) if (i.kind === 'text') words.set(i.container, (words.get(i.container) ?? 0) + 1);
  const holders = new Set([
    ...screen.items
      .filter((i) => i.container !== i.id && (i.kind === 'image' || i.kind === 'control' || i.kind === 'box'))
      .map((i) => i.container),
    ...[...words].filter(([, n]) => n > 1).map(([id]) => id),
  ]);
  for (const all of stacks.values()) {
    const row = [...all].sort((a, b) => a.box.x - b.box.x);
    for (let i = 1; i < row.length; i++) {
      const a = row[i - 1];
      const b = row[i];
      const gap = b.box.x - (a.box.x + a.box.w);
      const overlap = Math.min(a.box.y + a.box.h, b.box.y + b.box.h) - Math.max(a.box.y, b.box.y);
      const sameRow = overlap >= Math.min(a.box.h, b.box.h) / 2;
      // a field (an input, a textarea) is not a button: a button is not held to its height
      if (gap < 0 || gap > BESIDE_GAP || !sameRow || a.field || b.field) continue;
      if (holders.has(a.id) || holders.has(b.id)) continue;
      if (a.group === undefined || a.group !== b.group) {
        if (Math.abs(a.box.h - b.box.h) > SIZE_LIMIT)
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
      // an icon button beside a text button shares its height, but has no text to compare
      if (!a.font || !b.font) continue;
      if (Math.abs(a.font.size - b.font.size) > 0.5)
        out.push(
          make(
            b,
            'same-size',
            `${b.label} has ${ratio(b.font.size, a.font.size, 'bigger', 'smaller')} text than ${a.label} beside it`,
            `text ${num(b.font.size)}px against ${num(a.font.size)}px`,
            a,
          ),
        );
      // the chosen one of a set is bolder by design: only pieces alike in chosenness share a weight
      else if (Math.abs(a.font.weight - b.font.weight) >= 100 && !a.current === !b.current)
        out.push(
          make(
            b,
            'same-size',
            `${b.label} is ${b.font.weight > a.font.weight ? 'bolder' : 'lighter'} than ${a.label} beside it`,
            `weight ${b.font.weight} against ${a.font.weight}`,
            a,
          ),
        );
    }
  }
  return out;
}

/** How far from the middle a row may sit and still count as centred in its box (px). */
const CENTRED_ROW = 2;

/**
 * The same row of named buttons must align alike everywhere: all centered, left or right. A row is
 * two or more `data-lint-key` controls on a line; same names make same rows. The box is the nearest
 * wider painted ancestor.
 */
export function placedAlike(screen: Screen): Finding[] {
  const rows = new Map<string, Item[][]>();
  const stacks = new Map<string, Item[]>();
  for (const it of screen.items) {
    if (it.kind !== 'control' || !it.explicit || !it.key || !it.stack) continue;
    stacks.set(it.stack, [...(stacks.get(it.stack) ?? []), it]);
  }
  for (const row of stacks.values()) {
    if (row.length < 2) continue;
    const sorted = [...row].sort((a, b) => a.box.x - b.box.x);
    const name = sorted.map((i) => (i.key as string).replace(/#\d+$/, '')).join('|');
    rows.set(name, [...(rows.get(name) ?? []), sorted]);
  }
  const out: Finding[] = [];
  const placeOf = (row: Item[]) => {
    const left = row[0].box.x;
    const right = row[row.length - 1].box.x + row[row.length - 1].box.w;
    const top = Math.min(...row.map((i) => i.box.y));
    const bottom = Math.max(...row.map((i) => i.box.y + i.box.h));
    // the smallest painted box round the row that is wider than the row itself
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
  };
  for (const [name, same] of rows) {
    const placed = same.map((r) => ({ row: r, at: placeOf(r) })).filter((p) => p.at);
    const tally = new Map<string, number>();
    for (const p of placed) tally.set(p.at!.where, (tally.get(p.at!.where) ?? 0) + 1);
    if (tally.size < 2) continue;
    // the way most of them sit is the way they should; a tie goes to the first one
    const usual = [...tally.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const labels = name.split('|').join(' and ');
    for (const p of placed) {
      if (p.at!.where === usual) continue;
      out.push(
        make(
          p.row[0],
          'placed-alike',
          `${labels} sit at the ${p.at!.where === 'centred' ? 'middle' : p.at!.where} here, but ${usual === 'centred' ? 'in the middle' : `at the ${usual}`} of their box in the other ${tally.get(usual)} place${tally.get(usual) === 1 ? '' : 's'}`,
          `gap ${num(p.at!.before)}px before and ${num(p.at!.after)}px after the row, ${p.at!.where}`,
        ),
      );
    }
  }
  return out;
}

/**
 * Items sharing a container and row share an ink middle line. A row is items whose ink overlaps in
 * height. Marks under half the tallest ink (dots, dashes) are exempt.
 */
export function aligned(screen: Screen): Finding[] {
  const out: Finding[] = [];
  const byContainer = new Map<string, Item[]>();
  for (const it of screen.items) {
    if (!it.ink || !it.container || !it.centres?.y || it.cutByScroll) continue;
    byContainer.set(it.container, [...(byContainer.get(it.container) ?? []), it]);
  }
  const span = (i: Item) => i.ink as Box;
  const overlap = (a: Box, b: Box) => Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  for (const items of byContainer.values()) {
    // rows: an item joins the first row it shares at least half its height with
    const rows: Item[][] = [];
    for (const it of [...items].sort((a, b) => span(a).y - span(b).y)) {
      const row = rows.find((r) => r.some((o) => overlap(span(o), span(it)) >= Math.min(span(o).h, span(it).h) / 2));
      if (row) row.push(it);
      else rows.push([it]);
    }
    for (const row of rows) {
      const tall = Math.max(...row.map((i) => span(i).h));
      const main = row.filter((i) => span(i).h * 2 >= tall);
      const mid = main.map((i) => centreY(span(i))).sort((a, b) => a - b)[Math.floor(main.length / 2)];
      for (const it of main) {
        const dy = centreY(span(it)) - mid;
        if (Math.abs(dy) <= CENTRE_LIMIT) continue;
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

/**
 * Icons are compared only when together: a leading icon and a far-end chevron do different jobs.
 */
const ICON_NEAR = 24;
/** A box thinner than this (px) is a line or bar, not a piece held to its neighbours' size. */
const THIN = 8;
function groupsApart(all: Item[][]): Item[][] {
  const out: Item[][] = [];
  for (const g of all) {
    if (g[0].kind !== 'icon') {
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

/** Same-kind items should be one width and one height, with exceptions marked. */
export function sameSize(screen: Screen): Finding[] {
  const out: Finding[] = [];
  // a thin bar or rule (line, progress track, skeleton) is as long as drawn, not as neighbors
  const drawn = screen.items.filter((i) => !(i.kind === 'box' && Math.min(i.box.w, i.box.h) < THIN));
  for (const all of groupsApart(groups(drawn, (i) => i.group, 2))) {
    for (const dim of ['w', 'h'] as const) {
      // a pill is as wide as its words; a picture or cover as its shape. Only their heights are held
      const pictures = new Set(screen.items.filter((i) => i.kind === 'image' && i.container).map((i) => i.container));
      const wide = dim === 'w' ? all.filter((i) => !i.hugs && i.kind !== 'image' && !pictures.has(i.id)) : all;
      // words wrapping to more lines make their control taller: only equal line counts share a height
      const byLines = new Map<number, Item[]>();
      for (const i of wide) {
        // and a box for several lines of typing is held only to the others like it
        const n = dim === 'h' ? (i.multiline ? 0 : (i.lines ?? 1)) : 1;
        byLines.set(n, [...(byLines.get(n) ?? []), i]);
      }
      for (const g of byLines.values()) sameSizeOf(g, dim, out);
    }
  }
  return out;
}

/** One family of items, one dimension: the odd one out, or how two of a kind differ. */
function sameSizeOf(g: Item[], dim: 'w' | 'h', out: Finding[]): void {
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
    return;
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

/** Siblings in a stack share a left edge, and the gaps between them match. */
export function sameEdges(screen: Screen): Finding[] {
  const out: Finding[] = [];
  // a grid (two-column chips) is judged by column: left edges within COLUMN_SLACK are one column
  const columns = (g: Item[]): Item[][] => {
    const sorted = [...g].sort((a, b) => a.box.x - b.box.x);
    const cols: Item[][] = [];
    for (const it of sorted) {
      const last = cols[cols.length - 1];
      if (last && it.box.x - last[0].box.x <= COLUMN_SLACK) last.push(it);
      else cols.push([it]);
    }
    return cols;
  };
  // one above another: no item starts above the foot of the one before it
  const below = (g: Item[]) => {
    const tops = [...g].sort((a, b) => a.box.y - b.box.y);
    return !tops.some((it, i) => i > 0 && it.box.y < tops[i - 1].box.y + tops[i - 1].box.h - 1);
  };
  // a stack is one above another: items side by side (a row of buttons) have no shared left edge
  const stacks = groups(screen.items, (i) => i.stack).flatMap((g) =>
    below(g)
      ? [g]
      : // only a grid of one width has columns: wrapped chips of different widths are a flow, with no shared edge
        g.every((i) => Math.abs(i.box.w - g[0].box.w) <= SIZE_LIMIT)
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
    const gaps = sorted.slice(1).map((it, i) => it.box.y - (sorted[i].box.y + sorted[i].box.h));
    const plain = gaps.map((v, i) => !between(sorted[i], sorted[i + 1]));
    const gap = usual(
      gaps.filter((_, i) => plain[i]),
      SIZE_LIMIT,
    );
    gaps.forEach((v, i) => {
      if (!plain[i] || Math.abs(v - gap) <= SIZE_LIMIT) return;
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
    const it = text[0];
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
  const byId = new Map(screen.items.map((i) => [i.id, i]));
  for (const it of screen.items) {
    if (it.kind !== 'control' || it.untappable) continue;
    if (it.inline && it.parent && byId.get(it.parent)?.kind === 'text') continue;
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

/** The nearest item on each side of `it` in its row (their heights overlap), within `reach` px. */
function beside(screen: Screen, it: Item, reach: number): { left?: Item; right?: Item } {
  const row = screen.items.filter(
    (o) => o !== it && o.kind !== 'box' && o.box.y < it.box.y + it.box.h && o.box.y + o.box.h > it.box.y && o.box.w > 0,
  );
  const left = row
    .filter((o) => o.box.x + o.box.w <= it.box.x + 0.5 && it.box.x - (o.box.x + o.box.w) <= reach)
    .sort((a, b) => b.box.x + b.box.w - (a.box.x + a.box.w))[0];
  const right = row
    .filter((o) => o.box.x >= it.box.x + it.box.w - 0.5 && o.box.x - (it.box.x + it.box.w) <= reach)
    .sort((a, b) => a.box.x - b.box.x)[0];
  return { left, right };
}

/**
 * Spacing between row neighbors:
 * - a lone icon between labels or icons is equidistant;
 * - three or more alike items share one gap, so an unusual one is named.
 *
 * A control beside a different one (label, field, button) isn't "between".
 */
export function betweenNeighbours(screen: Screen): Finding[] {
  const out: Finding[] = [];
  for (const it of screen.items) {
    if (it.kind !== 'icon') continue;
    if (it.group && screen.items.filter((o) => o.group === it.group).length >= 3) continue;
    // an icon inside a label's box (a clock before "1 hr") is part of that label. It is not between it and
    // the next
    if (screen.items.some((o) => o.kind === 'text' && within(it.box, o.box))) continue;
    const { left, right } = beside(screen, it, 48);
    if (!left || !right || left.kind === 'control' || right.kind === 'control') continue;
    // the icon belongs to one side's words (a shared wrapper): that gap is the label's, not the row's
    const lb = it.labelBox;
    if (lb && within(right.box, lb) !== within(left.box, lb)) continue;
    // only what shares the icon's own row: an icon beside its label is not "between" the next tile's
    if (left.container !== it.container || right.container !== it.container) continue;
    const l = it.box.x - (left.box.x + left.box.w);
    const rt = right.box.x - (it.box.x + it.box.w);
    if (Math.abs(l - rt) <= SIZE_LIMIT) continue;
    out.push(
      make(
        it,
        'between-neighbours',
        `${it.label} is not centred between ${left.label} and ${right.label}: ${say(l - rt, 'nearer the left one', 'nearer the right one')}`,
        `${num(l)}px from ${left.label}, ${num(rt)}px from ${right.label} (limit ${SIZE_LIMIT}px)`,
        right,
      ),
    );
  }
  // alike items in one section share one row gap: same parent, not the next section
  const sections = new Map<string, Item[]>();
  for (const it of screen.items) {
    if (it.kind === 'box') continue;
    const look =
      it.group ?? (it.kind === 'control' ? `size ${Math.round(it.box.w)}x${Math.round(it.box.h)}` : undefined);
    if (!look) continue;
    const key = `${it.stack ?? it.container ?? ''}|${look}`;
    sections.set(key, [...(sections.get(key) ?? []), it]);
  }
  for (const section of sections.values()) {
    const rows = new Map<number, Item[]>();
    for (const it of section) rows.set(Math.round(it.box.y), [...(rows.get(Math.round(it.box.y)) ?? []), it]);
    const pairs: { it: Item; before: Item; gap: number }[] = [];
    for (const row of rows.values()) {
      const sorted = [...row].sort((a, b) => a.box.x - b.box.x);
      sorted.slice(1).forEach((it, i) =>
        pairs.push({
          it,
          before: sorted[i],
          gap: it.box.x - (sorted[i].box.x + sorted[i].box.w),
        }),
      );
    }
    const common = usual(
      pairs.map((p) => p.gap),
      SIZE_LIMIT,
    );
    for (const p of pairs) {
      if (Math.abs(p.gap - common) <= SIZE_LIMIT) continue;
      out.push(
        make(
          p.it,
          'between-neighbours',
          `The space before ${p.it.label} is ${ratio(p.gap, common, 'bigger', 'smaller')} than between the others in its section`,
          `gap ${num(p.gap)}px, the rest ${num(common)}px (limit ${SIZE_LIMIT}px)`,
          p.before,
        ),
      );
    }
  }
  return out;
}

/** An icon beside text is about the text's height: not a speck, not a block. */
export function iconSize(screen: Screen): Finding[] {
  const out: Finding[] = [];
  for (const it of screen.items) {
    if (it.kind !== 'icon') continue;
    const { left, right } = beside(screen, it, 16);
    const text = [left, right].find((o) => o?.font && o.kind !== 'icon');
    if (!text?.font) continue;
    // only an icon with its own label. An in-button icon beside an outside number (stepper) is not
    if (it.container !== text.container) continue;
    const k = it.box.h / text.font.size;
    if (k >= 0.8 && k <= 1.8) continue;
    out.push(
      make(
        it,
        'icon-size',
        `${it.label} is ${ratio(it.box.h, text.font.size, 'bigger', 'smaller')} than the text beside it`,
        `${num(it.box.h)}px tall beside ${text.font.size}px text (between 0.8 and 1.8 times)`,
        text,
      ),
    );
  }
  return out;
}

/** The largest a visible icon-sized control gets: the tap area, not the drawing, is 44px. */
export const BIG_CONTROL = 40;

/** A small control (an icon button) draws small and answers a tap through an invisible area. */
export function bigControl(screen: Screen): Finding[] {
  const out: Finding[] = [];
  for (const it of screen.items) {
    // a button with words, or a picture button (a cover), is not an icon that should draw small
    if (it.kind !== 'control' || !it.iconOnly || it.box.w > 96) continue;
    if (it.box.w <= BIG_CONTROL || it.box.h <= BIG_CONTROL) continue;
    out.push(
      make(
        it,
        'big-control',
        `${it.label} is drawn much bigger than a small control needs to be`,
        `${num(it.box.w)} by ${num(it.box.h)}px drawn (over ${BIG_CONTROL}px each way: draw about 24 to 32px and give it a 44px tap area)`,
      ),
    );
  }
  return out;
}

/**
 * The same component (`key`) looks alike across screens: width, height, text size. Only equal-width
 * screens compare, as desktop sizes aren't phone ones. The odd one is told how it differs.
 *
 * @param screens each state's screen, by name
 * @returns findings by state name
 */
export function alike(screens: ReadonlyMap<string, Screen>): Map<string, Finding[]> {
  const out = new Map<string, Finding[]>();
  const byKey = new Map<string, { state: string; it: Item }[]>();
  for (const [state, s] of screens) {
    const seen = new Set<string>();
    const wide = String(s.width);
    for (const it of [...s.items].sort((a, b) => a.box.y - b.box.y)) {
      // an icon or picture is keyed by tag position, not identity, so it can't match across screens
      if (!it.key || it.kind === 'box' || it.kind === 'icon' || it.kind === 'image' || seen.has(it.key)) continue;
      seen.add(it.key);
      const k = `${wide}|${it.key}`;
      byKey.set(k, [...(byKey.get(k) ?? []), { state, it }]);
    }
  }
  for (const list of byKey.values()) {
    for (const dim of ['w', 'h', 'size'] as const) {
      // text is as wide as its words; the block round them as its widest thing
      const val = (it: Item) => (dim === 'size' ? it.font?.size : dim === 'w' && it.wordsW ? it.wordsW : it.box[dim]);
      // a piece filling its row is as wide as siblings leave it: a badge beside it changes width by design
      const have = list.filter((e) => val(e.it) !== undefined && !(dim === 'w' && e.it.fills));
      if (have.length < 3) continue;
      const u = usual(
        have.map((e) => val(e.it) as number),
        SIZE_LIMIT,
      );
      for (const e of have) {
        const v = val(e.it) as number;
        if (Math.abs(v - u) <= SIZE_LIMIT) continue;
        const noun = dim === 'w' ? 'width' : dim === 'h' ? 'height' : 'text size';
        const word =
          dim === 'size' ? ['bigger', 'smaller'] : dim === 'w' ? ['wider', 'narrower'] : ['taller', 'shorter'];
        out.set(e.state, [
          ...(out.get(e.state) ?? []),
          make(
            e.it,
            'alike',
            `${e.it.label} is ${ratio(v, u, word[0], word[1])} than the same thing on the other screens`,
            `${noun} ${num(v)}px here, ${num(u)}px on most (limit ${SIZE_LIMIT}px)`,
          ),
        ]);
      }
    }
  }
  return out;
}

/** How many times its own value's width a field may be before it is a lot of empty box. */
export const FIELD_ROOM = 2;
/** The widest box still taken for a form field. */
const FIELD_MAX = 200;

/**
 * A label and field on one row: value no bigger than the label. The field isn't much wider than its
 * value. A tap area's width is always allowed, as a thumb has to hit it.
 */
export function labelField(screen: Screen): Finding[] {
  const out: Finding[] = [];
  const inside = (o: Item, f: Item) => o !== f && within(o.box, f.box);
  for (const f of screen.items) {
    // a small form field, not a table cell or a card
    if ((f.kind !== 'box' && f.kind !== 'control') || f.box.h > 48 || f.box.w > FIELD_MAX) continue;
    // a field is an input, or a box edged round a value. A filled badge or button is not one
    if (!f.field && !(f.kind === 'box' && f.paint?.border)) continue;
    // and it holds its value and nothing else (no icon beside the words)
    const inner = screen.items.filter((o) => inside(o, f) && o.kind !== 'box');
    const held = inner.filter((o) => o.kind === 'text' && o.font);
    if (held.length !== 1 || inner.length !== 1) continue;
    const value = held[0];
    const label = screen.items
      .filter(
        (o) =>
          o.kind === 'text' &&
          o.font &&
          !inside(o, f) &&
          o.box.x + o.box.w <= f.box.x + 0.5 &&
          f.box.x - (o.box.x + o.box.w) <= 48 &&
          o.box.y < f.box.y + f.box.h &&
          o.box.y + o.box.h > f.box.y,
      )
      .sort((a, b) => b.box.x - a.box.x)[0];
    if (!label?.font || !value.font) continue;
    if (value.font.size > label.font.size + 0.5)
      out.push(
        make(
          value,
          'label-field',
          `${value.label} is ${ratio(value.font.size, label.font.size, 'bigger', 'smaller')} than its label ${label.label}`,
          `${value.font.size}px against ${label.font.size}px`,
          label,
        ),
      );
    if (f.box.w > Math.max(FIELD_ROOM * value.box.w, TAP_MIN + 0.5))
      out.push(
        make(
          f,
          'label-field',
          `The field for ${label.label} is ${ratio(f.box.w, value.box.w, 'wider', 'narrower')} than ${value.label} needs`,
          `field ${num(f.box.w)}px for a value ${num(value.box.w)}px wide (at most ${FIELD_ROOM} times, or ${TAP_MIN}px)`,
          value,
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
 * The page's HTML names its components by aria-label, heading, caption or legend. These are
 * dialogs, menus, regions, forms, tables and the like. The review page can't tell unnamed screens
 * apart; nameless ones are unlabelled.
 */
function componentNames(screen: Screen): Finding[] {
  const first = screen.items[0];
  if (!first || screen.tops === undefined) return [];
  const out: Finding[] = [];
  if (screen.tops === 0)
    out.push(
      make(
        first,
        'components',
        'No component is named on this screen',
        'no dialog, menu, toolbar, group, region, search, form or table with an aria-label: give each one an aria-label',
      ),
    );
  const seen = new Set<string>();
  for (const it of screen.items) {
    if (!it.unnamed || seen.has(it.unnamed)) continue;
    seen.add(it.unnamed);
    const kind = it.unnamed.split('|')[0];
    out.push(
      make(
        it,
        'components',
        `${it.label} is in a ${kind} with no name`,
        `a ${kind} needs an aria-label (or a heading, caption or legend) so the review page can name it`,
      ),
    );
  }
  return out;
}

/** The longest a `data-lint-name` or `data-lint-key` may be before the page says to shorten it. */
export const NAME_MAX = 30;

/** A review-page name reads better short. A long one is a warning, never a failure. */
function longNames(screen: Screen): Finding[] {
  const first = screen.items[0];
  if (!first) return [];
  return [...new Set(screen.names)]
    .filter((n) => n.length > NAME_MAX)
    .map((n) => ({
      rule: 'long-name' as const,
      severity: 'warning' as const,
      item: first.id,
      title: `The name "${n}" is long`,
      measured: `${n.length} characters (over ${NAME_MAX}): shorten it, names read better short`,
    }));
}

/** The home indicator's height on the newest iPhones: a bar pinned to the bottom edge keeps its controls above it. */
const HOME_INDICATOR = 34;

/**
 * A bottom-pinned phone bar must reserve the home indicator's 34px (ci#317, DESIGN.md). WebKit reports
 * safe-area insets as 0, so check its style asks for `env(safe-area-inset-bottom)`. Outside a mock's feature,
 * only warn.
 */
export function barFindings(screen: Screen, side: 'mock' | 'build'): Finding[] {
  if ((screen.viewport ?? screen.width) > PHONE_MAX) return [];
  const first = screen.items[0];
  return (screen.bars ?? []).flatMap((b) => {
    if (b.clear) return [];
    const mine =
      side === 'build' || !screen.features?.length || screen.features.some((f) => overlapShare(b.box, f.box) >= 0.5);
    return [
      {
        rule: 'safearea' as const,
        severity: mine ? ('fix' as const) : ('warning' as const),
        item: first?.id ?? 'bar',
        title: `A bar at the bottom edge leaves no room for the home indicator (${HOME_INDICATOR}px)${mine ? '' : ", main's own, outside the feature"}`,
        measured: `its style never uses env(safe-area-inset-bottom)`,
        at: b.box,
      },
    ];
  });
}

/**
 * Axe findings (ci#317), one per element. On a mock, outside the feature regions is main's own: a
 * warning. Every build finding fails.
 */
export function axeFindings(screen: Screen, side: 'mock' | 'build'): Finding[] {
  const first = screen.items[0];
  return (screen.axe ?? []).map((a) => {
    const mine =
      side === 'build' || !screen.features?.length || screen.features.some((f) => overlapShare(a.box, f.box) >= 0.5);
    const std = a.wcag.length ? `WCAG ${a.wcag.join(', ')}` : 'best practice';
    return {
      rule: 'axe' as const,
      severity: mine ? ('fix' as const) : ('warning' as const),
      item: first?.id ?? a.target,
      title: `${a.help} (${std})${mine ? '' : ", main's own, outside the feature"}`,
      measured: `${a.rule} on ${a.target}`,
      at: a.box,
    };
  });
}

/** The readability rules a harder condition is held to, on one screen measured under it. */
function readable(all: Screen, condition: string): Finding[] {
  const screen = { ...all, items: onlyFeature(underReview(all)).items };
  return [
    ...onScreen(screen),
    ...textClipped(screen),
    ...hiddenPart(screen),
    ...overlapping(screen),
    // words twice as long wrap into a thin column beside a button only if the layout lets them
    ...(condition === 'text twice as long' || condition === 'a long name' ? textColumn(screen) : []),
  ];
}

/**
 * Readability rules on a screen measured under a harder condition (200% text, 320px, WCAG 1.4.12
 * spacing), titled with it. Problems already in `before` (live.ts) aren't its doing and drop.
 */
export function stressFindings(stress: readonly Stress[]): Finding[] {
  return stress.flatMap((s) => {
    const already = s.before ? new Set(readable(s.before, s.condition).map((f) => f.title)) : undefined;
    return (
      [
        ['build', s.build],
        ['mock', s.mock],
      ] as const
    ).flatMap(([side, all]) =>
      all
        ? readable(all, s.condition)
            .filter((f) => side === 'mock' || !already?.has(f.title))
            .map((f): Finding => ({
              ...f,
              rule: 'stress',
              side,
              title: `${s.condition}: ${f.title}`,
              at: undefined,
            }))
        : [],
    );
  });
}

/** The tallest stretch of nothing a phone screen may have between two things, and the most under its main button. */
const DEAD_MAX = 48;
/** 24px above the home indicator's 34px (DESIGN.md). */
const THUMB_MAX = 58;

const phoneView = (screen: Screen) => ((screen.viewport ?? screen.width) > PHONE_MAX ? undefined : screen.view);

/** The stretches of nothing over `DEAD_MAX` between things, as [from, to]. */
function bands(things: readonly Box[]): [number, number][] {
  const out: [number, number][] = [];
  let end = Infinity;
  for (const b of [...things].sort((a, c) => a.y - c.y)) {
    if (b.y - end > DEAD_MAX) out.push([end, b.y]);
    end = end === Infinity ? b.y + b.h : Math.max(end, b.y + b.h);
  }
  return out;
}

/**
 * Nothing over 48px between two things (ci#399). Room under the last thing doesn't count.
 *
 * `items` names each gap: the one nearest its lower edge, judged only when under review.
 */
export function deadBand(screen: Screen, items: readonly Item[] = screen.items): Finding[] {
  const view = phoneView(screen);
  if (!view) return [];
  // A box that a picture fills has no room of its own to judge.
  // Examples: a page of a PDF, a photo under its crop buttons.
  const boxes = view.content.filter((box) => !view.content.some((d) => d.draw && within(box, d)));
  const inside = boxes.map((box) => view.content.filter((b) => b !== box && within(b, box) && !within(box, b)));
  const found = new Map([view.content, ...inside].flatMap(bands).map((b) => [b.join(), b]));
  return [...found.values()].flatMap(([from, to]) => {
    const below = [...items].sort((a, b) => Math.abs(a.box.y - to) - Math.abs(b.box.y - to))[0];
    if (!below || !screen.items.includes(below)) return [];
    return [make(below, 'dead-band', `A big empty gap above ${below.label}`, `${num(to - from)}px of nothing`)];
  });
}

/** A solid fill of a strong colour, which marks a screen's main button. */
function strong(bg: string): boolean {
  const [r = 0, g = 0, b = 0, a = 1] = (bg.match(/[\d.]+/g) ?? []).map(Number);
  return a > 0.6 && Math.max(r, g, b) - Math.min(r, g, b) > 80;
}

/**
 * The main button floating (ci#399). The phone screen fits without scrolling, the button is its last
 * thing, and more than 58px is empty under it. Pop-ups and loading screens are skipped.
 */
export function thumbZone(screen: Screen): Finding[] {
  const view = phoneView(screen);
  if (!view || view.scrolls || view.popup || view.loading) return [];
  const bottom = (i: Item) => i.box.y + i.box.h;
  const main = screen.items
    .filter((i) => i.kind === 'control' && !i.field && i.box.w >= 88 && i.box.h >= 28 && strong(i.style?.bg ?? ''))
    .sort((a, b) => bottom(b) - bottom(a))[0];
  if (!main || view.content.some((b) => b.y >= bottom(main) - 0.5)) return [];
  const below = (view.bar ?? view.top + view.height) - bottom(main);
  if (below <= THUMB_MAX) return [];
  const title = `The main button, ${main.label}, floats over empty space`;
  return [make(main, 'thumb-zone', title, `${num(below)}px empty below it`)];
}

/**
 * Every one-screen rule, on build or mock. The owner wants mock slips (centering, sizes, edges)
 * fixed before building.
 */
export function lint(all: Screen, scale?: readonly number[], side: 'mock' | 'build' = 'build'): Finding[] {
  // what's mostly hidden is only reported: measuring it would judge what's on top. A screen marking its feature
  // is judged only there; the rest is main's
  const reviewed = underReview(all);
  const screen = {
    ...all,
    items: onlyFeature(reviewed).items.filter((i) => (i.buried ?? 0) < 3),
  };
  // the two spacing rules judge the whole first screen, also where the screen was cut to its mock
  const uncut = { ...all, ...all.view?.whole };
  const spaced = { ...uncut, items: onlyFeature(underReview(uncut)).items.filter((i) => (i.buried ?? 0) < 3) };
  const found = [
    ...buried(all),
    ...centred(screen, all.items),
    ...aligned(screen),
    ...besideWords(screen),
    ...sameSize(screen),
    ...buttonsBeside(screen),
    ...placedAlike(screen),
    ...sameEdges(screen),
    ...textSizes(screen, scale),
    ...headingSize(screen),
    ...tapArea(screen),
    ...onScreen(screen),
    ...padded(screen),
    ...labelRoom(screen),
    ...betweenNeighbours(screen),
    ...iconSize(screen),
    ...bigControl(screen),
    ...labelField(screen),
    ...textClipped(screen),
    ...hiddenPart(screen),
    ...contrast(screen),
    ...overlapping(screen),
    ...longNames(screen),
    ...componentNames(all),
    ...axeFindings(all, side),
    ...numberFindings(screen),
    ...copyFindings(screen),
    ...motionLengths(all),
    ...barFindings(all, side),
    ...deadBand(spaced, uncut.items),
    ...thumbZone(spaced),
  ];
  return side === 'mock' ? found.map((f) => ({ ...f, side })) : found;
}

/** An `rgb(…)`/`rgba(…)` text as channels and alpha; '' (no fill) and fully transparent are null. */
function rgba(c: string): [number, number, number, number] | null {
  const m = /^rgba?\(([^)]+)\)$/.exec(c.trim());
  if (!m) return null;
  const [r, g, b, a = 1] = m[1].split(/[ ,/]/).filter(Boolean).map(Number);
  return a === 0 ? null : [r, g, b, a];
}
/** A colour as the page reads it: hex, with its alpha when it isn't solid; "none" for no colour. */
function hex(c: string): string {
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
    !!q.layers && !!p.layers && p.layers[0] !== q.layers[0] && p.layers.includes(q.layers[0]);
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

/** Two controls or texts drawn over each other, neither inside the other; and words running into a control. */
export function overlapping(screen: Screen): Finding[] {
  const out: Finding[] = [];
  const partOf = insideOf(screen);
  const cs = screen.items.filter((i) => i.kind === 'control' || i.kind === 'text');
  for (const [i, first] of cs.entries()) {
    for (const second of cs.slice(i + 1)) {
      const a = first.box;
      const b = second.box;
      const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      // a control and the words in it are one thing: only like meets like
      if (first.kind !== second.kind) continue;
      // a word inside a heading is part of it; a menu is laid over the page by design
      if (partOf(first, second) || partOf(second, first)) continue;
      if (laidOver(first, second) || passingUnder(first, second)) continue;
      // a list that scrolls runs under the bar at its foot (a sheet's Show button) by design
      if (!!first.scrollsUnder !== !!second.scrollsUnder) continue;
      if (w <= 2 || h <= 2 || within(a, b) || within(b, a)) continue;
      out.push(
        make(
          second,
          'overlapping',
          `${second.label} overlaps ${first.label}`,
          `they share ${Math.round(w)} by ${Math.round(h)}px`,
        ),
      );
    }
  }
  // words running into a neighboring control (an overlong note over its button), judged by ink
  for (const [t, c] of runInPairs(screen)) {
    // A field's words mirrored under it share its box. Cut by a scroll, their ink is read from what covers them.
    if (t.cutByScroll && within(t.box, c.box) && within(c.box, t.box)) continue;
    const a = t.ink ?? t.box;
    const { w, h } = shared(a, c.box);
    if (w <= 2 || h <= 2 || within(a, c.box) || within(c.box, a)) continue;
    out.push(
      make(t, 'overlapping', `${t.label} runs into ${c.label}`, `they share ${Math.round(w)} by ${Math.round(h)}px`),
    );
  }
  // controls or words partly over a neighboring picture or icon (pill over dial). Clickless layers dodge hit tests,
  // so compare boxes.
  //
  // Screen-wide drawings are backdrops, edge-pinned ones overlaid layers. Photos and map tiles are layers, so only
  // svg counts.
  for (const t of screen.items.filter((i) => i.kind === 'control' || i.kind === 'text')) {
    for (const g of screen.items.filter(
      (i) => (i.kind === 'icon' || (i.kind === 'image' && i.svg)) && !i.pinned && i.box.w < BACKDROP * screen.width,
    )) {
      if (t.pinned || t.container === g.id || partOf(t, g) || partOf(g, t)) continue;
      if (laidOver(t, g)) continue;
      const w = Math.min(t.box.x + t.box.w, g.box.x + g.box.w) - Math.max(t.box.x, g.box.x);
      const h = Math.min(t.box.y + t.box.h, g.box.y + g.box.h) - Math.max(t.box.y, g.box.y);
      if (w <= 2 || h <= 2 || within(t.box, g.box) || within(g.box, t.box)) continue;
      out.push(
        make(t, 'overlapping', `${t.label} overlaps ${g.label}`, `they share ${Math.round(w)} by ${Math.round(h)}px`),
      );
    }
  }
  return out;
}

/** Whether two colours read differently: a step in a channel past what the eye tells apart, or in alpha. */
function colourDiffers(a: string, b: string): boolean {
  const x = rgba(a);
  const y = rgba(b);
  if (!x || !y) return !!x !== !!y;
  return (
    // alpha is 0 to 1, so its step never passes the channel limit: it is judged on its own below
    x.some((n, i) => Math.abs(n - y[i]) > COLOUR_LIMIT) || Math.abs(x[3] - y[3]) > 0.08
  );
}
/** The most a colour channel may differ (out of 255) before it reads as another colour. */
const COLOUR_LIMIT = 6;

/**
 * The pair's boxes to compare. A switch control is judged by words when the mock draws only words.
 * So the switch isn't label growth.
 */
export function pairBoxes(it: Item, m: Item): { it: Box; m: Box } {
  if (it.textBox && !m.textBox) return { it: it.textBox, m: m.box };
  if (m.textBox && !it.textBox) return { it: it.box, m: m.textBox };
  return { it: it.box, m: m.box };
}

/** An item's key without its tag. A mock tags freely, so named items pair by name and number. */
export const pairKey = (k: string) => k.replace(/^[^:"]*:(?=")/, '');

/**
 * The mock's matching item: same name and number, same kind when several, not yet taken. A button
 * and its text mustn't swap.
 */
export function pairOf(mock: readonly Item[], it: Item, taken?: Set<Item>): Item | undefined {
  if (!it.key) return undefined;
  const key = pairKey(it.key);
  const same = mock.filter((m) => m.key && pairKey(m.key) === key && !taken?.has(m));
  const best = (from: readonly Item[]) =>
    // else the text one too: a mock's chip may be a plain box where the build's is a button
    from.find((m) => m.kind === it.kind) ?? from.find((m) => !!m.font === !!it.font) ?? from[0];
  // the identical key (tag included) is its own copy. Different tags can share name and number (a filter's
  // "Players" label, the table's header)
  const own = same.filter((m) => m.key === it.key);
  return best(own.length ? own : same);
}

/**
 * A screen marking or naming reviewed components is judged only inside them. Surrounding hero or
 * theme switches aren't under review.
 */
export function underReview(s: Screen): Screen {
  if (s.marked) return { ...s, items: s.items.filter((i) => i.inTop) };
  return s.tops ? { ...s, items: s.items.filter((i) => i.component) } : s;
}

/**
 * Where both screens mark feature regions, only items touching one are compared: elsewhere the mock
 * is just the running app.
 */
export function inFeature(mock: Screen, build: Screen): [Screen, Screen] {
  if (!mock.features?.length || !build.features?.length) return [mock, build];
  return [onlyFeature(mock), onlyFeature(build)];
}

/** An item touching one of the screen's feature regions (every item when it marks none). */
export function touchesFeature(s: Screen, i: Item): boolean {
  if (!s.features?.length) return true;
  // mostly inside a region: a header half under an open menu is the page's. Only on-screen parts count: a
  // frame-cut tile is in the equally cut region
  const bottom = Math.min(i.box.y + i.box.h, s.height > i.box.y ? s.height : Infinity);
  const shown = { ...i.box, h: bottom - i.box.y };
  return s.features.some((f) => overlapShare(shown, f.box) >= 0.5);
}
/** The screen with only the items that touch its feature regions. */
export function onlyFeature(s: Screen): Screen {
  return s.features?.length ? { ...s, items: s.items.filter((i) => touchesFeature(s, i)) } : s;
}

/**
 * Build against mock: the same item, by name not tag, has the same place, size and text size. Place is judged
 * by the gap to the nearest item wholly above, so only unexplained shifts count. Neighbors and containers are
 * ignored.
 */
export function matchesMock(mock1: Screen, build1: Screen, missing = false): Finding[] {
  const [mockF, buildF] = inFeature(mock1, build1);
  const mock0 = underReview(mockF);
  const build0 = underReview(buildF);
  // what is mostly hidden behind something is reported by its own rule, not compared
  const live = (s: Screen): Screen => ({ ...s, items: s.items.filter((i) => (i.buried ?? 0) < 3) });
  // a piece hidden in one screen is still there: its pair in the other is neither missing nor extra
  const hiddenPair = (hide: Screen, other: Screen) =>
    new Set(hide.items.filter((i) => (i.buried ?? 0) >= 3).map((i) => pairOf(other.items, i)));
  const noMock = hiddenPair(build0, mock0);
  const noBuild = hiddenPair(mock0, build0);
  const mock = live({ ...mock0, items: mock0.items.filter((i) => !noMock.has(i)) });
  const build = live({ ...build0, items: build0.items.filter((i) => !noBuild.has(i)) });
  const out: Finding[] = [];
  // the mock tags things freely (a span for a button), so named items pair by name and number,
  // never tag
  const taken = new Set<Item>();
  const pairs: { it: Item; m: Item }[] = [];
  for (const it of build.items) {
    // one at a time, so a mock piece an earlier build piece took is not taken again
    const m = pairOf(mock.items, it, taken);
    if (!m) continue;
    taken.add(m);
    pairs.push({ it, m });
  }
  pairs.sort((a, b) => a.it.box.y - b.it.box.y);
  // a one-word build button ("Players") drawn in the mock as two texts ("PlayersAny"): pair button
  // with control, text with text
  const words = (i: Item) => i.label.replace(/"/g, '').toLowerCase();
  const heldBy = (c: Item, t: Item) => within(t.box, c.box);
  for (const p of [...pairs]) {
    if (p.it.kind !== 'control' || p.m.kind !== 'text') continue;
    const text = p.m;
    const holder = mock.items.find(
      (o) => !taken.has(o) && o.kind === 'control' && heldBy(o, text) && words(o).includes(words(text)),
    );
    if (!holder) continue;
    const twin = build.items.find(
      (b) =>
        b.kind === 'text' &&
        !pairs.some((q) => q.it === b) &&
        !!b.key &&
        !!text.key &&
        pairKey(b.key) === pairKey(text.key),
    );
    taken.add(holder);
    p.m = holder;
    if (twin) pairs.push({ it: twin, m: text });
  }
  pairs.sort((a, b) => a.it.box.y - b.it.box.y);
  for (const { it, m } of pairs) {
    // a pinned bar and content don't move with each other: neither is the other's "above"
    const above = pairs
      .filter(
        (p) =>
          p.it !== it &&
          p.it.pinned === it.pinned &&
          p.it.box.x < it.box.x + it.box.w &&
          p.it.box.x + p.it.box.w > it.box.x &&
          p.m.box.x < m.box.x + m.box.w &&
          p.m.box.x + p.m.box.w > m.box.x &&
          p.it.box.y + p.it.box.h <= it.box.y + SIZE_LIMIT &&
          p.m.box.y + p.m.box.h <= m.box.y + SIZE_LIMIT,
      )
      .sort((a, b) => b.it.box.y + b.it.box.h - (a.it.box.y + a.it.box.h))[0];
    const pb = pairBoxes(it, m);
    const dy = above
      ? pb.it.y - (above.it.box.y + above.it.box.h) - (pb.m.y - (above.m.box.y + above.m.box.h))
      : pb.it.y - pb.m.y;
    const dx = pb.it.x - pb.m.x;
    const dw = pb.it.w - pb.m.w;
    const dh = pb.it.h - pb.m.h;
    // each way it differs: how it reads alone, how it reads after "differs from the mock:", and the numbers
    const parts: {
      alone: string;
      within: string;
      measured: string;
      dir: Dir;
      label: string;
      amount: string;
    }[] = [];
    if (Math.abs(dy) > SIZE_LIMIT) {
      const w = say(dy, 'higher', 'lower');
      parts.push({
        alone: `${it.label} sits ${w} than in the mock`,
        within: `sits ${w}`,
        measured: `${num(dy)}px from the mock's place${above ? ` below ${above.it.label}` : ''} (limit ${SIZE_LIMIT}px)`,
        dir: dy > 0 ? 'lower' : 'higher',
        label: dy > 0 ? 'Lower' : 'Higher',
        amount: `${num(Math.abs(dy))}px`,
      });
    }
    if (Math.abs(dx) > SIZE_LIMIT) {
      const w = say(dx, 'further left', 'further right');
      parts.push({
        alone: `${it.label} sits ${w} than in the mock`,
        within: `sits ${w}`,
        measured: `${num(dx)}px across from the mock's place`,
        dir: dx > 0 ? 'right' : 'left',
        label: dx > 0 ? 'Right' : 'Left',
        amount: `${num(Math.abs(dx))}px`,
      });
    }
    if (Math.abs(dw) > SIZE_LIMIT) {
      const w = ratio(pb.it.w, pb.m.w, 'wider', 'narrower');
      parts.push({
        alone: `${it.label} is ${w} than in the mock`,
        within: `is ${w}`,
        measured: `width ${num(pb.it.w)}px, mock ${num(pb.m.w)}px`,
        dir: dw > 0 ? 'wider' : 'narrower',
        label: dw > 0 ? 'Wider' : 'Narrower',
        amount: `${num(pb.m.w)} → ${num(pb.it.w)}px`,
      });
    }
    if (Math.abs(dh) > SIZE_LIMIT) {
      const w = ratio(pb.it.h, pb.m.h, 'taller', 'shorter');
      parts.push({
        alone: `${it.label} is ${w} than in the mock`,
        within: `is ${w}`,
        measured: `height ${num(pb.it.h)}px, mock ${num(pb.m.h)}px`,
        dir: dh > 0 ? 'taller' : 'shorter',
        label: dh > 0 ? 'Taller' : 'Shorter',
        amount: `${num(pb.m.h)} → ${num(pb.it.h)}px`,
      });
    }
    if (it.font && m.font && it.font.size !== m.font.size) {
      const w = ratio(it.font.size, m.font.size, 'bigger', 'smaller');
      parts.push({
        alone: `The text of ${it.label} is ${w} than in the mock`,
        within: `its text is ${w}`,
        measured: `${it.font.size}px, mock ${m.font.size}px`,
        dir: it.font.size > m.font.size ? 'bigger' : 'smaller',
        label: it.font.size > m.font.size ? 'Bigger' : 'Smaller',
        amount: `${m.font.size} → ${it.font.size}px`,
      });
    }
    // how it is painted: weight, font, colours, border and corners (position and size are above)
    if (it.font && m.font && it.font.weight !== m.font.weight) {
      const up = it.font.weight > m.font.weight;
      parts.push({
        alone: `The text of ${it.label} is ${up ? 'bolder' : 'lighter'} than in the mock`,
        within: `its text is ${up ? 'bolder' : 'lighter'}`,
        measured: `weight ${it.font.weight}, mock ${m.font.weight}`,
        dir: up ? 'bolder' : 'lighter',
        label: up ? 'Bolder' : 'Lighter',
        amount: `${m.font.weight} → ${it.font.weight}`,
      });
    }
    if (it.font && m.font && it.font.family !== m.font.family) {
      parts.push({
        alone: `The font of ${it.label} is not the mock's`,
        within: `its font differs`,
        measured: `${it.font.family}, mock ${m.font.family}`,
        dir: 'font',
        label: 'Font',
        amount: `${m.font.family} → ${it.font.family}`,
      });
    }
    if (it.font && m.font && Math.abs((it.font.spacing ?? 0) - (m.font.spacing ?? 0)) > 0.1) {
      const wide = (it.font.spacing ?? 0) > (m.font.spacing ?? 0);
      parts.push({
        alone: `The letters of ${it.label} are ${wide ? 'further apart' : 'closer together'} than in the mock`,
        within: `its letters are ${wide ? 'further apart' : 'closer together'}`,
        measured: `letter spacing ${num(it.font.spacing ?? 0)}px, mock ${num(m.font.spacing ?? 0)}px`,
        dir: 'spacing',
        label: 'Letter spacing',
        amount: `${num(m.font.spacing ?? 0)} → ${num(it.font.spacing ?? 0)}px`,
      });
    }
    if (it.kind === 'icon' && it.shape && m.shape && it.shape !== m.shape) {
      parts.push({
        alone: `${it.label} is drawn differently from the mock's`,
        within: `its drawing differs`,
        measured: `a different icon from the mock's (its shapes differ)`,
        dir: 'shape',
        label: 'Drawing',
        amount: 'a different icon',
      });
    }
    if (it.kind === 'icon' && it.style && m.style && colourDiffers(it.style.color, m.style.color)) {
      parts.push({
        alone: `The colour of ${it.label} is not the mock's`,
        within: `its colour differs`,
        measured: `${it.style.color}, mock ${m.style.color}`,
        dir: 'color',
        label: 'Icon colour',
        amount: `${hex(m.style.color)} → ${hex(it.style.color)}`,
      });
    }
    if (
      it.style &&
      m.style &&
      it.kind !== 'icon' &&
      colourDiffers(it.style.color, m.style.color) &&
      (it.font || it.kind === 'text')
    ) {
      parts.push({
        alone: `The text colour of ${it.label} is not the mock's`,
        within: `its text colour differs`,
        measured: `${it.style.color}, mock ${m.style.color}`,
        dir: 'color',
        label: 'Text colour',
        amount: `${hex(m.style.color)} → ${hex(it.style.color)}`,
      });
    }
    if (it.style && m.style && colourDiffers(it.style.bg, m.style.bg)) {
      parts.push({
        alone: `The background of ${it.label} is not the mock's`,
        within: `its background differs`,
        measured: `${it.style.bg || 'none'}, mock ${m.style.bg || 'none'}`,
        dir: 'fill',
        label: 'Background',
        amount: `${hex(m.style.bg)} → ${hex(it.style.bg)}`,
      });
    }
    if (it.style && m.style) {
      const colourOnly = (b: string) => b.replace(/^[\d.]+px /, '');
      const widthOf = (b: string) => (b ? parseFloat(b) : 0);
      if (
        widthOf(it.style.border) !== widthOf(m.style.border) ||
        colourDiffers(colourOnly(it.style.border), colourOnly(m.style.border))
      )
        parts.push({
          alone: `The border of ${it.label} is not the mock's`,
          within: `its border differs`,
          measured: `${it.style.border || 'none'}, mock ${m.style.border || 'none'}`,
          dir: 'border',
          label: 'Border',
          amount: `${m.style.border ? `${widthOf(m.style.border)}px ${hex(colourOnly(m.style.border))}` : 'none'} → ${it.style.border ? `${widthOf(it.style.border)}px ${hex(colourOnly(it.style.border))}` : 'none'}`,
        });
    }
    // the browser draws a radius no bigger than half the box's shorter side
    const drawn = (r: number, b: Box) => Math.min(r, b.w / 2, b.h / 2);
    const rIt = it.style ? drawn(it.style.radius, pb.it) : 0;
    const rM = m.style ? drawn(m.style.radius, pb.m) : 0;
    if (it.style && m.style && Math.abs(rIt - rM) > SIZE_LIMIT) {
      const up = rIt > rM;
      parts.push({
        alone: `The corners of ${it.label} are ${up ? 'rounder' : 'squarer'} than in the mock`,
        within: `its corners are ${up ? 'rounder' : 'squarer'}`,
        measured: `radius ${num(rIt)}px, mock ${num(rM)}px`,
        dir: up ? 'rounder' : 'squarer',
        label: up ? 'Rounder' : 'Squarer',
        amount: `${num(rM)} → ${num(rIt)}px`,
      });
    }
    // one line for one item, however many ways it differs
    const listed = parts.map(({ dir, label, amount }) => ({ dir, label, amount }));
    if (parts.length === 1)
      out.push({
        ...make(it, 'matches-mock', parts[0].alone, parts[0].measured, m),
        drift: 'differs',
        name: it.label,
        area: it.area,
        look: { kind: it.kind, bold: (it.font?.weight ?? 400) >= 600 },
        parts: listed,
      });
    else if (parts.length)
      out.push({
        ...make(
          it,
          'matches-mock',
          `${it.label} differs from the mock: ${parts.map((p) => p.within).join(', ')}`,
          parts.map((p) => p.measured).join('; '),
          m,
        ),
        drift: 'differs',
        name: it.label,
        area: it.area,
        look: { kind: it.kind, bold: (it.font?.weight ?? 400) >= 600 },
        parts: listed,
      });
  }
  if (missing) {
    // existence drift, counted by what things say, as tags may differ. Fewer of a label in the
    // build is missing, more is extra. Icons count by their control.
    const key = (i: Item) => (i.explicit ? `key:${i.key}` : i.label.toLowerCase());
    const shown = (i: Item) => (i.explicit ? (i.key ?? i.label).replace(/#\d+$/, '') : i.label);
    const paired = new Set<Item>(pairs.flatMap((p) => [p.it, p.m]));
    const count = (s: Screen) => {
      const m = new Map<string, Item[]>();
      for (const i of s.items) {
        // what already has its pair in the other screen was compared above: it is neither missing nor extra
        if (i.kind === 'icon') continue;
        if (paired.has(i)) continue;
        // what sits inside a piece that has its pair (a chip's own words) was compared with it
        if (
          [...paired].some(
            (p) =>
              s.items.includes(p) &&
              !p.key?.startsWith('the component') &&
              (p.box.w > i.box.w + 1 || p.box.h > i.box.h + 1) &&
              within(i.box, p.box),
          )
        )
          continue;
        // a wrapper named only by its tag or class ("the inline-flex") is the page's plumbing, not a thing to compare
        if (!i.explicit && (i.kind === 'box' || (/^(the |a box)/.test(i.label) && i.kind !== 'image'))) continue;
        // a control holding two or more things is named by its contents ("Sort A→Z"): its parts are compared
        const inside = s.items.filter((o) => o !== i && o.kind !== 'box' && within(o.box, i.box));
        if (!i.explicit && i.kind === 'control' && inside.length >= 2) continue;
        // a heading the page draws in capitals is the same words as the mock's lower case
        const name = key(i);
        m.set(name, [...(m.get(name) ?? []), i]);
      }
      return m;
    };
    const ours = count(build);
    const mine = count(mock);
    // an icon counts within its control (the Time pill's infinity mark), by that control's pair
    const holder = (i: Item, side: 'it' | 'm') => {
      let best: number | undefined;
      let area = Infinity;
      pairs.forEach((p, n) => {
        const c = p[side];
        if (c.kind === 'icon') return;
        if (within(i.box, c.box) && c.box.w * c.box.h < area) {
          area = c.box.w * c.box.h;
          best = n;
        }
      });
      return String(best);
    };
    const iconsBy = (s: Screen, side: 'it' | 'm') => {
      const m = new Map<string, Item[]>();
      for (const i of s.items.filter((x) => x.kind === 'icon')) {
        const k = holder(i, side);
        m.set(k, [...(m.get(k) ?? []), i]);
      }
      return m;
    };
    const iconsOurs = iconsBy(build, 'it');
    const iconsMine = iconsBy(mock, 'm');
    // mock icon beside bare words, build icon inside the button: no common holder, but same line
    // means the same icon
    const gone: { it: Item; have: number; of: number }[] = [];
    for (const [k, list] of iconsMine) {
      const have = (iconsOurs.get(k) ?? []).length;
      for (const it of list.slice(have)) gone.push({ it, have, of: list.length });
    }
    const added: { it: Item; had: number; of: number }[] = [];
    for (const [k, list] of iconsOurs) {
      const had = (iconsMine.get(k) ?? []).length;
      for (const it of list.slice(had)) added.push({ it, had, of: list.length });
    }
    const centre = (i: Item) => i.box.y + i.box.h / 2;
    for (const g of [...gone]) {
      const n = added.findIndex((e) => Math.abs(centre(e.it) - centre(g.it)) <= 30);
      if (n < 0) continue;
      added.splice(n, 1);
      gone.splice(gone.indexOf(g), 1);
    }
    for (const { it: g, have, of } of gone)
      out.push({
        ...make(
          g,
          'matches-mock',
          `${g.label} is in the mock but missing from the build`,
          `the mock has ${of} here, the build ${have}; it is at ${num(g.box.x)},${num(g.box.y)} in the mock`,
          g,
        ),
        drift: 'missing',
        name: g.label,
      });
    for (const { it: e, had, of } of added)
      out.push({
        ...make(
          e,
          'matches-mock',
          `${e.label} is in the build but not in the mock`,
          `the build has ${of} here, the mock ${had}`,
        ),
        drift: 'extra',
        name: e.label,
      });
    for (const list of mine.values()) {
      const label = shown(list[0]);
      const have = (ours.get(key(list[0])) ?? []).length;
      if (list.length > have)
        out.push({
          ...make(
            list[have],
            'matches-mock',
            have === 0
              ? `${label} is in the mock but missing from the build`
              : `${list.length - have} of ${list.length} ${label} in the mock are missing from the build`,
            `the mock has ${list.length}, the build ${have}; the first missing one is at ${num(list[have].box.x)},${num(list[have].box.y)} in the mock`,
            list[have],
          ),
          drift: 'missing',
          name: have === 0 ? label : `${list.length - have} of ${list.length} ${label}`,
        });
    }
    for (const list of ours.values()) {
      const label = shown(list[0]);
      const had = (mine.get(key(list[0])) ?? []).length;
      if (list.length > had)
        out.push({
          ...make(
            list[had],
            'matches-mock',
            had === 0
              ? `${label} is in the build but not in the mock`
              : `${list.length - had} more ${label} in the build than in the mock`,
            `the build has ${list.length}, the mock ${had}; the first extra one is at ${num(list[had].box.x)},${num(list[had].box.y)}`,
          ),
          drift: 'extra',
          name: had === 0 ? label : `${list.length - had} more ${label}`,
        });
    }
  }
  return out;
}

/** One kind of check and how many of it ran, in words a person can read. */
export type Check = {
  label: string;
  /** the checks in plain steps, for the hover */
  steps: string[];
  /** one sentence, for the lint's own output */
  what: string;
  n: number;
  /** how many of the n passed, once the failures are taken off (the review page fills it in) */
  pass?: number;
  /** what failed under it, by name */
  failed?: string[];
  /** the same failures as words for the hover: each piece named, the missing and the extra counted */
  failedText?: string;
  /** each rule of the check, in order, with the pieces that failed it (the review page fills it in) */
  rules?: { text: string; failedText?: string }[];
};

/** The check a rule belongs to, as the review page lists them. */
export const CHECK_OF: Record<string, string> = {
  centred: 'Centring',
  aligned: 'Alignment',
  'same-edges': 'Alignment',
  'between-neighbours': 'Alignment',
  'label-field': 'Alignment',
  'same-size': 'Same size',
  'same-gaps': 'Same size',
  alike: 'Same size',
  'placed-alike': 'Alignment',
  'icon-size': 'Same size',
  'text-sizes': 'Text sizes',
  'tap-area': 'Tap areas',
  'big-control': 'Tap areas',
  'on-screen': 'On screen',
  padded: 'Padding',
  'text-clipped': 'Readable',
  'hidden-part': 'Readable',
  buried: 'On screen',
  contrast: 'Readable',
  overlapping: 'Readable',
  'long-name': 'Readable',
  components: 'Readable',
  'matches-mock': 'Matches the mock',
  'mock-edit': 'Matches the mock',
  axe: 'Accessibility',
  safearea: 'Accessibility',
  'dead-band': 'Spacing',
  'thumb-zone': 'Spacing',
  stress: 'Text size and zoom',
  copy: 'Copy',
  'edge-contrast': 'Readable',
  'line-length': 'Readable',
  'early-wrap': 'Readable',
  'body-size': 'Text sizes',
  'gap-scale': 'Spacing',
  gutter: 'Spacing',
  motion: 'Motion length',
  'row-align': 'Alignment',
  'wrapped-button': 'Alignment',
  'wrapped-text': 'Alignment',
  'icon-text': 'Alignment',
  'text-column': 'Readable',
};

export const STEPS: Record<string, string[]> = {
  Centring: [
    'Measure the drawn pixels of the icon, label or number',
    'Find the middle of its button or row',
    'Pass when the two are within half a pixel',
  ],
  'Same size': [
    'Find things made to look alike, such as chips or list rows',
    'Compare their widths and heights',
    'Compare the gaps between them',
  ],
  Alignment: ['Find columns and rows of things', 'A column shares one left edge', 'A row shares one middle line'],
  'Text sizes': [
    'Collect every text size on the screen',
    'They must come from one scale, with paragraphs at 14px or more',
    'No one-off sizes',
  ],
  'Tap areas': [
    'Find every button, link and switch',
    'Measure the area that answers a tap',
    'Pass at 44px or more, however small it is drawn',
  ],
  Padding: [
    'Find cards and rows with a fill or border',
    'Measure the gap from the content to each edge',
    'Pass at 6px or more, or even on both sides',
  ],
  Readable: [
    'Find text that a box cuts short, or a piece partly hidden',
    'Measure the text colour against the colour behind it, and a field or switch edge against its background',
    'Pass at 4.5 to 1 (3 to 1 for large text and edges), lines of 80 characters or fewer, and no two buttons on top of each other',
  ],
  'On screen': ['Find everything drawn', 'Nothing is cut off by the screen edge'],
  'Text size and zoom': [
    'Measure the screen again with text at 200%, at 320px wide, and with WCAG 1.4.12 spacing',
    'Nothing is cut off, hidden or run into another piece',
    'Nothing runs past the screen edge',
  ],
  Accessibility: [
    "Run axe-core's WCAG A and AA rules and its best-practice rules in WebKit",
    'Each element a rule fails on is one finding',
    "A bar pinned to the bottom of a phone screen reserves the home indicator's space",
    "On a mock only the feature's own regions fail",
  ],
  Spacing: [
    'Find the gaps between pieces that sit side by side or one under another',
    'A gap is 4, 8, 12, 16 or 24px, or a multiple of 8 above that',
    'On a phone, nothing sits closer than 16px to the screen edge unless it runs edge to edge',
  ],
  Copy: [
    'Read the words of every button, message and label',
    'A button names its action in a few words, and no spelling is British',
    'An error says what to do next',
  ],
  'Motion length': [
    'Read how long every transition and animation on the screen runs',
    'Each should run between 150 and 250ms',
    'A length outside that is a warning, never a failure',
  ],
  'Matches the mock': [
    'Place: where it sits',
    'Size: width and height',
    'Text: size and weight',
    'Look: colours and corners',
  ],
};

/**
 * What `lint` checked on a screen, kind by kind. With `within`, only the items that sit inside that
 * box (a component of the screen).
 */
export function checksOf(screen: Screen, region?: Box, only?: string): Check[] {
  const items = only
    ? screen.items.filter((i) => i.id === only || i.container === only)
    : region
      ? screen.items.filter((i) => within(i.box, region))
      : screen.items;
  const grouped = (key: (i: Item) => string | undefined) => groups(items, key).reduce((n, g) => n + g.length, 0);
  return [
    {
      label: 'Centring',
      steps: STEPS['Centring'],
      what: 'Icons, labels and numbers are measured on their drawn pixels, not their box, and must sit within half a pixel of the middle of their button or row.',
      n: items.filter((i) => i.ink && i.centres && i.container).length,
    },
    {
      label: 'Same size',
      steps: STEPS['Same size'],
      what: 'Things made to look alike (a row of chips, the rows of a list) must be the same width and height, with the same gap between each.',
      n: grouped((i) => i.group) * 2,
    },
    {
      label: 'Alignment',
      steps: STEPS['Alignment'],
      what: 'A column of things must share one left edge, and a row of things must share one middle line.',
      n: grouped((i) => i.stack) * 2,
    },
    {
      label: 'Text sizes',
      steps: STEPS['Text sizes'],
      what: 'Text uses only a few sizes from one scale (title, body, subtext), never a one-off size.',
      n: items.filter((i) => i.font).length,
    },
    {
      label: 'Tap areas',
      steps: STEPS['Tap areas'],
      what: 'Every button, link and switch answers a tap on at least 44px, even when it is drawn smaller.',
      n: items.filter((i) => i.kind === 'control').length,
    },
    {
      label: 'Padding',
      steps: STEPS['Padding'],
      what: 'A card or row leaves room inside it: its content sits at least 6px from each edge, or evenly spaced.',
      n: items.filter((i) => i.kind === 'box' && i.paint).length,
    },
    {
      label: 'On screen',
      steps: STEPS['On screen'],
      what: 'Nothing is cut off by, or runs past, the edge of the screen.',
      n: items.length,
    },
    {
      label: 'Accessibility',
      steps: STEPS['Accessibility'],
      what: "axe-core's WCAG A and AA rules and its best-practice rules run on the real page in WebKit; each element a rule fails on is a finding. A touch target a modal covers all over is left out.",
      n: (screen.axe ? 1 : 0) + (screen.bars?.length ?? 0),
    },
    {
      label: 'Copy',
      steps: STEPS['Copy'],
      what: 'Buttons say what they do in a few words, spellings are American, and an error says what to do next.',
      n: items.filter((i) => i.kind === 'control' || i.alert).length,
    },
    {
      label: 'Motion length',
      steps: STEPS['Motion length'],
      what: 'Transitions and animations run between 150 and 250ms; a different length is a warning, since it reads as a flicker or a wait.',
      n: screen.motion ? 1 : 0,
    },
  ];
}

/** How many individual checks `lint` ran on a screen, so a list can say how many passed. */
export const checkCount = (screen: Screen): number => checksOf(screen).reduce((n, c) => n + c.n, 0);

/**
 * Every finding for a measured build and mock, derived from screens. Severity comes only from
 * `data-lint-ok` marks, so result files can't talk findings away.
 */
/** A matches-mock sentence read backwards: what it calls the build is the mock, and the mock is main. */
const aboutMock = (text: string): string =>
  text
    .replace(/\bthe mock\b/g, '\uE000')
    .replace(/\bthe build\b/g, 'the mock')
    .replace(/\uE000/g, 'main');

/**
 * The mock is the app with only the feature changed (ci#250). Outside its regions it must match
 * main; differences are the mock's to undo.
 *
 * @param mock feature regions say what may differ
 * @param main the app's main, same state
 */
export function mockEdits(mock: Screen, main: Screen, build?: Screen): Finding[] {
  if (!mock.features?.length) return [];
  // the feature: mock and build regions (main pieces they hide aren't removed), and main's `mainFeature` regions
  const drawn = [...mock.features, ...(build?.features ?? []), ...(main.features ?? [])];
  const mockOutside = mock.items.filter((i) => !touchesFeature({ ...mock, features: drawn }, i));
  // this outside piece's twin: not by name alone when the mock has the identical piece inside. So a filter label
  // can't claim the table header
  const outsidePair = (i: Item): Item | undefined => {
    const p = pairOf(mockOutside, i);
    return p && (p.key === i.key || !mock.items.some((m) => m.key === i.key)) ? p : undefined;
  };
  const outside = (s: Screen): Item[] =>
    s.items.filter((i) => {
      if (s === main) {
        // a piece the mock shows outside its feature compares with main's, even when main's row covers it
        if (outsidePair(i)) return true;
        // or it, or its mock pair, lies in the feature (which pushed the row there): the feature's to explain
        return !(touchesFeature({ ...s, features: drawn }, i) || pairOf(mock.items, i));
      }
      return !touchesFeature({ ...s, features: drawn }, i);
    });
  // a mock is a frame of main's page: what main shows below its last piece is cut off, not removed
  const frameEnd = Math.max(0, ...mock.items.map((i) => i.box.y + i.box.h));
  // the feature reflows rows: taller tags push one out of frame. Main's rows past the mock's last piece are cut,
  // not removed
  const shown = outside(main).filter((i) => outsidePair(i));
  const lastShown = Math.max(-1, ...shown.map((i) => i.box.y));
  // only below the feature: a piece above it that the mock lacks was removed, whatever follows it
  const featureTop = Math.min(...drawn.map((r) => r.box.y));
  // a piece new feature pieces cover a tenth or more is hidden, not removed: a header under an open
  // menu
  const newPieces = mock.items.filter((o) => !pairOf(main.items, o) && touchesFeature({ ...mock, features: drawn }, o));
  const coveredByNew = (i: Item) => newPieces.some((o) => overlapShare(i.box, o.box) >= 0.1);
  const there = outside(main).filter(
    (i) =>
      !(coveredByNew(i) && !outsidePair(i)) &&
      i.box.y < frameEnd &&
      (shown.length === 0 || i.box.y <= lastShown + 10 || i.box.y < featureTop),
  );
  // the feature reflows surroundings (taller toolbar), so ignore place and size. Outside it, looks, words and
  // presence must not change. A shared piece moved into frame from beyond main's compared area is main's own
  const outsideMain = outside(main);
  const settled = outside(mock)
    .filter((i) => !(pairOf(outsideMain, i) && !pairOf(there, i)))
    .map((i) => {
      const m = pairOf(there, i);
      return m ? { ...i, box: m.box, ink: m.ink, tap: m.tap } : i;
    });
  return matchesMock(
    { ...main, features: undefined, marked: false, tops: undefined, items: there },
    { ...mock, features: undefined, marked: false, tops: undefined, items: settled },
    true,
  ).map((f) => ({
    ...f,
    rule: 'mock-edit' as const,
    side: 'mock' as const,
    // main was compared as the reference and the mock as the piece under test: said the way the page reads
    title: `${aboutMock(f.title)} (outside the feature, where the mock must be main as it is)`,
    measured: aboutMock(f.measured),
    ...(f.drift === 'missing' ? { at: main.items.find((i) => i.id === f.item)?.box } : {}),
  }));
}

export function findingsOf(
  build: Screen,
  mock?: Screen,
  scale?: readonly number[],
  drift = false,
  main?: Screen,
  stress?: readonly Stress[],
): Finding[] {
  return [
    ...(stress ? stressFindings(stress) : []),
    ...lint(build, scale),
    ...(mock
      ? [
          ...lint(mock, scale, 'mock'),
          ...matchesMock(mock, build, drift),
          ...(main ? mockEdits(mock, main, build) : []),
        ]
      : []),
  ];
}
