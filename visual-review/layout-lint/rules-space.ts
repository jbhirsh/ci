// Room and centring: what sits inside a painted box, a heading, or beside words.

import type { Box, Finding, Item, Screen } from './types.ts';
import { rgba } from './rules-paint.ts';
import {
  CENTRE_LIMIT,
  MIXED_LIMIT,
  PAD_EVEN,
  PAD_MIN,
  PAD_SLACK,
  SIZE_LIMIT,
  centreX,
  centreY,
  make,
  num,
  overlapShare,
  roomText,
  say,
  within,
} from './rules-shared.ts';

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
 * `labelRoom` leaves a label further than this off its button's middle: that is no small slip. `hugsSide` judges
 * whether a filled or edged button may sit that way; one that may is marked `data-lint-ok="centred: <reason>"`.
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

/** A one-row button's ink may sit this much further from one side than the other before it hugs a side. */
const SIDE_LIMIT = 16;
/** The tallest ink still one row: an icon and a line of words. A title over a subtitle is taller. */
const ONE_ROW_INK = 24;

/**
 * The ink of all a button shows: its own words, and the words, icons, pictures and painted shapes inside it. None
 * for one with no words, icon or picture, as a switch's knob sits at one side by design.
 */
function contentInk(screen: Screen, c: Item): Box | null {
  // the button is within itself, so its own ink is among these
  const inside = screen.items.filter((o) => within(o.box, c.box));
  if (!c.ink && !inside.some((o) => o.kind === 'text' || o.kind === 'icon' || o.kind === 'image')) return null;
  const inks = inside.flatMap((o) => (o.ink ? [o.ink] : o.kind === 'image' || o.kind === 'box' ? [o.box] : []));
  return inks.length ? inks.reduce((u, b) => union(u, b)) : null;
}

/**
 * A filled or edged button whose one row of ink sits at one side. `centred` judges only what CSS asks to
 * centre, so a button missing `justify-content` passed (BoardGames#846).
 */
export function hugsSide(screen: Screen, drawn: readonly Item[] = screen.items): Finding[] {
  const out: Finding[] = [];
  for (const c of screen.items) {
    const { style } = c;
    // drawn ::before words go unread; centres needs own words
    const centres = c.container === c.id && c.centres?.x;
    if (c.kind !== 'control' || !style || c.field || c.iconOnly || c.pseudoWords || centres) continue;
    if (!style.radius || (!style.border && !rgba(style.bg)?.[3])) continue;
    const ink = contentInk(screen, c);
    if (!ink || ink.h > ONE_ROW_INK) continue;
    const left = ink.x - c.box.x;
    const right = c.box.x + c.box.w - (ink.x + ink.w);
    if (Math.abs(right - left) <= SIDE_LIMIT) continue;
    // cut by the screen, a list or a parent, or painted over: the ink read isn't all of it
    if (c.box.x < -0.5 || c.box.x + c.box.w > screen.width + 0.5 || c.cutByScroll || c.inView || c.cut) continue;
    if (coveredBy(screen, c, !!c.scrollsUnder) || paintedOver(drawn, c)) continue;
    out.push(
      make(
        c,
        'centred',
        `${c.label} hugs the ${right > left ? 'left' : 'right'} of its button`,
        `ink starts ${num(left)}px from the left and ends ${num(right)}px from the right (limit ${SIDE_LIMIT}px apart)`,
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
    // scrolled partly out of its list, or under a bar: the picture holds only the rest of its ink
    if (it.cutByScroll || it.underBar) continue;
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
