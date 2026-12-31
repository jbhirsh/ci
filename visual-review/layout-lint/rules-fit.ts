// Fit on the screen: neighbours, icons, fields, names, bars and empty room.

import type { Box, Finding, Item, Screen, Stress } from './types.ts';
import { textColumn } from './numbers.ts';
import {
  PHONE_MAX,
  SIZE_LIMIT,
  TAP_MIN,
  inSentence,
  make,
  num,
  overlapShare,
  ratio,
  say,
  within,
} from './rules-shared.ts';
import { usual } from './rules-align.ts';
import { onlyFeature, underReview } from './rules-mock.ts';
import { hiddenPart, overlapping, textClipped } from './rules-paint.ts';
import { must } from '../../lib/must.ts';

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

/** An icon that isn't between its two neighbours' halves, so the gaps either side of it needn't match. */
function notBetween(screen: Screen, it: Item): boolean {
  if (it.group && screen.items.filter((o) => o.group === it.group).length >= 3) return true;
  // an icon inside a label's box (a clock before "1 hr") is part of that label. It is not between it and
  // the next
  return screen.items.some((o) => o.kind === 'text' && within(it.box, o.box));
}

/** An icon nearer one side of the row than the other, between two things that aren't controls. */
function offCentreIcon(screen: Screen, it: Item): Finding[] {
  if (notBetween(screen, it)) return [];
  const { left, right } = beside(screen, it, 48);
  if (!left || !right || left.kind === 'control' || right.kind === 'control') return [];
  // the icon belongs to one side's words (a shared wrapper): that gap is the label's, not the row's
  const lb = it.labelBox;
  if (lb && within(right.box, lb) !== within(left.box, lb)) return [];
  // only what shares the icon's own row: an icon beside its label is not "between" the next tile's
  if (left.container !== it.container || right.container !== it.container) return [];
  const l = it.box.x - (left.box.x + left.box.w);
  const rt = right.box.x - (it.box.x + it.box.w);
  if (Math.abs(l - rt) <= SIZE_LIMIT) return [];
  const message = `${it.label} is not centred between ${left.label} and ${right.label}: ${say(l - rt, 'nearer the left one', 'nearer the right one')}`;
  const detail = `${num(l)}px from ${left.label}, ${num(rt)}px from ${right.label} (limit ${SIZE_LIMIT}px)`;
  return [make(it, 'between-neighbours', message, detail, right)];
}

/** The items alike in one section: same parent, not the next one. */
function sectionsOf(screen: Screen): Item[][] {
  // Between two links in a sentence is whatever words it has there
  const wordsOf = inSentence(screen);
  const sections = new Map<string, Item[]>();
  for (const it of screen.items) {
    if (it.kind === 'box' || wordsOf(it)) continue;
    const look =
      it.group ?? (it.kind === 'control' ? `size ${Math.round(it.box.w)}x${Math.round(it.box.h)}` : undefined);
    if (!look) continue;
    const key = `${it.stack ?? it.container ?? ''}|${look}`;
    sections.set(key, [...(sections.get(key) ?? []), it]);
  }
  return [...sections.values()];
}

type Pair = { it: Item; before: Item; gap: number };

/** Each neighbouring pair on the rows of a section, with the gap between them. */
function rowPairs(section: Item[]): Pair[] {
  const rows = new Map<number, Item[]>();
  for (const it of section) rows.set(Math.round(it.box.y), [...(rows.get(Math.round(it.box.y)) ?? []), it]);
  return [...rows.values()].flatMap((row) => {
    const sorted = [...row].sort((a, b) => a.box.x - b.box.x);
    return sorted.slice(1).map((it, i) => ({
      it,
      before: must(sorted[i]),
      gap: it.box.x - (must(sorted[i]).box.x + must(sorted[i]).box.w),
    }));
  });
}

/** The gaps in one section that differ from the common one. */
function unevenGaps(section: Item[]): Finding[] {
  const pairs = rowPairs(section);
  const common = usual(
    pairs.map((p) => p.gap),
    SIZE_LIMIT,
  );
  return pairs
    .filter((p) => Math.abs(p.gap - common) > SIZE_LIMIT)
    .map((p) =>
      make(
        p.it,
        'between-neighbours',
        `The space before ${p.it.label} is ${ratio(p.gap, common, 'bigger', 'smaller')} than between the others in its section`,
        `gap ${num(p.gap)}px, the rest ${num(common)}px (limit ${SIZE_LIMIT}px)`,
        p.before,
      ),
    );
}

/**
 * Spacing between row neighbors:
 * - a lone icon between labels or icons is equidistant;
 * - three or more alike items share one gap, so an unusual one is named.
 *
 * A control beside a different one (label, field, button) isn't "between".
 */
export function betweenNeighbours(screen: Screen): Finding[] {
  const icons = screen.items.filter((it) => it.kind === 'icon');
  return [...icons.flatMap((it) => offCentreIcon(screen, it)), ...sectionsOf(screen).flatMap(unevenGaps)];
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

/** Whether two keys fill squares of one size in their pad. */
const sameSquare = (a: Item, b: Item): boolean =>
  !!a.square && !!b.square && Math.abs(a.square.w - b.square.w) <= 1 && Math.abs(a.square.h - b.square.h) <= 1;

/** A small control (an icon button) draws small and answers a tap through an invisible area. */
export function bigControl(screen: Screen): Finding[] {
  const out: Finding[] = [];
  for (const it of screen.items) {
    // a button with words, or a picture button (a cover), is not an icon that should draw small
    if (it.kind !== 'control' || !it.iconOnly || it.box.w > 96) continue;
    if (it.box.w <= BIG_CONTROL || it.box.h <= BIG_CONTROL) continue;
    // a keypad's Delete is as big as its digits
    if (screen.items.some((o) => o.kind === 'control' && !o.iconOnly && o.group === it.group && sameSquare(o, it)))
      continue;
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

type Seen = { state: string; it: Item };
type Dim = 'w' | 'h' | 'size';

/** Each component by its key and screen width, once a screen, with the screens it's on. */
function byComponent(screens: ReadonlyMap<string, Screen>): Seen[][] {
  const byKey = new Map<string, Seen[]>();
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
  return [...byKey.values()];
}

// text is as wide as its words; the block round them as its widest thing
const sizeIn = (it: Item, dim: Dim) =>
  dim === 'size' ? it.font?.size : dim === 'w' && it.wordsW ? it.wordsW : it.box[dim];

const SAID: Record<Dim, { noun: string; word: [string, string] }> = {
  w: { noun: 'width', word: ['wider', 'narrower'] },
  h: { noun: 'height', word: ['taller', 'shorter'] },
  size: { noun: 'text size', word: ['bigger', 'smaller'] },
};

/** The screens where one measure of a component differs from most. */
function unalike(list: Seen[], dim: Dim): { state: string; finding: Finding }[] {
  // a piece filling its row is as wide as siblings leave it: a badge beside it changes width by design
  const have = list.filter((e) => sizeIn(e.it, dim) !== undefined && !(dim === 'w' && e.it.fills));
  if (have.length < 3) return [];
  const u = usual(
    have.map((e) => sizeIn(e.it, dim) as number),
    SIZE_LIMIT,
  );
  const { noun, word } = SAID[dim];
  return have.flatMap((e) => {
    const v = sizeIn(e.it, dim) as number;
    if (Math.abs(v - u) <= SIZE_LIMIT) return [];
    const message = `${e.it.label} is ${ratio(v, u, word[0], word[1])} than the same thing on the other screens`;
    const detail = `${noun} ${num(v)}px here, ${num(u)}px on most (limit ${SIZE_LIMIT}px)`;
    return [{ state: e.state, finding: make(e.it, 'alike', message, detail) }];
  });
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
  for (const list of byComponent(screens)) {
    for (const { state, finding } of (['w', 'h', 'size'] as const).flatMap((dim) => unalike(list, dim))) {
      out.set(state, [...(out.get(state) ?? []), finding]);
    }
  }
  return out;
}

/** How many times its own value's width a field may be before it is a lot of empty box. */
export const FIELD_ROOM = 2;

/** The widest box still taken for a form field. */
const FIELD_MAX = 200;

/** The nearest words left of a field, on its line and in its layer. */
function labelOf(screen: Screen, f: Item): Item | undefined {
  // Words a field holds as its value are no label, so a row of boxed choices has none among them.
  const fields = screen.items.filter((g) => fieldValue(screen, g));
  return screen.items
    .filter(
      (o) =>
        o.kind === 'text' &&
        o.font &&
        !fields.some((g) => within(o.box, g.box)) &&
        // words behind a menu or popover are no label for a field in it, nor the other way round
        !!o.floating === !!f.floating &&
        o.layers?.[0] === f.layers?.[0] &&
        o.box.x + o.box.w <= f.box.x + 0.5 &&
        f.box.x - (o.box.x + o.box.w) <= 48 &&
        o.box.y < f.box.y + f.box.h &&
        o.box.y + o.box.h > f.box.y,
    )
    .sort((a, b) => b.box.x - a.box.x)[0];
}

/** The value a small form field holds, when it holds one and nothing else. */
function fieldValue(screen: Screen, f: Item): Item | undefined {
  // a small form field, not a table cell or a card
  if ((f.kind !== 'box' && f.kind !== 'control') || f.box.h > 48 || f.box.w > FIELD_MAX) return undefined;
  // a field is an input, or a box edged round a value. A filled badge or button is not one
  if (!f.field && !(f.kind === 'box' && f.paint?.border)) return undefined;
  // and it holds its value and nothing else (no icon beside the words)
  const inner = screen.items.filter((o) => o !== f && within(o.box, f.box) && o.kind !== 'box');
  const held = inner.filter((o) => o.kind === 'text' && o.font);
  return held.length === 1 && inner.length === 1 ? held[0] : undefined;
}

/** A value bigger than its label, or a field much wider than its value. */
function fieldFindings(screen: Screen, f: Item): Finding[] {
  const value = fieldValue(screen, f);
  if (!value) return [];
  const label = labelOf(screen, f);
  if (!label?.font || !value.font) return [];
  const out: Finding[] = [];
  if (value.font.size > label.font.size + 0.5) {
    const message = `${value.label} is ${ratio(value.font.size, label.font.size, 'bigger', 'smaller')} than its label ${label.label}`;
    out.push(make(value, 'label-field', message, `${value.font.size}px against ${label.font.size}px`, label));
  }
  if (f.box.w > Math.max(FIELD_ROOM * value.box.w, TAP_MIN + 0.5)) {
    const message = `The field for ${label.label} is ${ratio(f.box.w, value.box.w, 'wider', 'narrower')} than ${value.label} needs`;
    const detail = `field ${num(f.box.w)}px for a value ${num(value.box.w)}px wide (at most ${FIELD_ROOM} times, or ${TAP_MIN}px)`;
    out.push(make(f, 'label-field', message, detail, value));
  }
  return out;
}

/**
 * A label and field on one row: value no bigger than the label. The field isn't much wider than its
 * value. A tap area's width is always allowed, as a thumb has to hit it.
 */
export function labelField(screen: Screen): Finding[] {
  return screen.items.flatMap((f) => fieldFindings(screen, f));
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
export function componentNames(screen: Screen): Finding[] {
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
export function longNames(screen: Screen): Finding[] {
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
  // A picture that runs on past a box still fills the part of it that it covers.
  const over = (box: Box) =>
    view.content.flatMap((d) => {
      if (!d.draw || within(d, box) || within(box, d) || overlapShare(d, box) <= 0) return [];
      const y = Math.max(d.y, box.y);
      return [{ ...d, y, h: Math.min(d.y + d.h, box.y + box.h) - y }];
    });
  const inside = boxes.map((box) => [
    ...view.content.filter((b) => b !== box && within(b, box) && !within(box, b)),
    ...over(box),
  ]);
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
