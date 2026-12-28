// What every layout rule builds on: the limits, the box arithmetic and how a finding is written.

import type { Box, Finding, Item, Ok, Rule, Screen } from './types.ts';

export const CENTRE_LIMIT = 0.5;

/** The limit for a control that stacks an icon and its words. */
export const MIXED_LIMIT = 1;

/** A painted box's contents may sit this much nearer one edge than the other, or this close to an edge. */
export const PAD_SLACK = 4;

export const PAD_MIN = 6;

/**
 * A box is as roomy above its words as below, to this many px. Measured from first-line capitals to last baseline, so
 * descenders don't count. Lopsided boxes look off.
 */
export const PAD_EVEN = 0.5;

export const SIZE_LIMIT = 1;

/** The widest screen held to the phone's thumb limit. */
export const PHONE_MAX = 520;

export const TAP_MIN = 44;

/** The most distinct text sizes a screen may use (title, body, subtext and two more). */
export const MAX_TEXT_SIZES = 5;

/** Whether an item is words of a sentence: a link or button that wraps with the text round it. */
export function inSentence(screen: Screen): (it: Item) => boolean {
  const byId = new Map(screen.items.map((i) => [i.id, i]));
  return (it) => it.ofCutText === true || (it.inline === true && byId.get(it.parent ?? '')?.kind === 'text');
}

export const num = (n: number) => +n.toFixed(2);

/** Whether `a` lies inside `b`, to half a pixel at each edge. */
export const within = (a: Box, b: Box) =>
  a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.x + a.w <= b.x + b.w + 0.5 && a.y + a.h <= b.y + b.h + 0.5;

/** The share of `a`'s area that `b` lies over (negative or NaN when they do not overlap). */
export const overlapShare = (a: Box, b: Box) => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 ? (w * h) / (a.w * a.h) : 0;
};

export const centreX = (b: Box) => b.x + b.w / 2;

export const centreY = (b: Box) => b.y + b.h / 2;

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

export const say = (dist: number, up: string, down: string) =>
  `${Math.abs(dist) < 2 ? 'a little' : Math.abs(dist) < 6 ? 'some way' : 'far'} ${dist < 0 ? up : down}`;

/**
 * Findings are plain sentences about one item: ratios and "a little", never pixel widths, as the
 * owner asked. Numbers go in `measured`. Marked items still show, as `deliberate`.
 */
export function make(item: Item, rule: Rule, title: string, measured: string, other?: Item): Finding {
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
