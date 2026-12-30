// A build held to its mock: how pieces are paired and compared, and the feature under review.

import type { Box, Dir, Finding, Item, Screen } from './types.ts';
import { SIZE_LIMIT, make, num, overlapShare, ratio, say, within } from './rules-shared.ts';
import { colourDiffers, hex } from './rules-paint.ts';
import { must } from '../../lib/must.ts';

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

type Pair = { it: Item; m: Item };

/**
 * Both screens cut to what is compared: the feature's items under review, without what is mostly hidden
 * behind something. That is reported by its own rule.
 */
function compared(mock1: Screen, build1: Screen): [Screen, Screen] {
  const [mockF, buildF] = inFeature(mock1, build1);
  const mock0 = underReview(mockF);
  const build0 = underReview(buildF);
  const live = (s: Screen): Screen => ({ ...s, items: s.items.filter((i) => (i.buried ?? 0) < 3) });
  // a piece hidden in one screen is still there: its pair in the other is neither missing nor extra
  const hiddenPair = (hide: Screen, other: Screen) =>
    new Set(hide.items.filter((i) => (i.buried ?? 0) >= 3).map((i) => pairOf(other.items, i)));
  const noMock = hiddenPair(build0, mock0);
  const noBuild = hiddenPair(mock0, build0);
  return [
    live({ ...mock0, items: mock0.items.filter((i) => !noMock.has(i)) }),
    live({ ...build0, items: build0.items.filter((i) => !noBuild.has(i)) }),
  ];
}

const byHeight = (a: Pair, b: Pair) => a.it.box.y - b.it.box.y;
const words = (i: Item) => i.label.replace(/"/g, '').toLowerCase();

/** The mock's control that holds the text a build button was paired with, saying the same words. */
function holderOf(mock: Screen, taken: Set<Item>, text: Item): Item | undefined {
  return mock.items.find(
    (o) => !taken.has(o) && o.kind === 'control' && within(text.box, o.box) && words(o).includes(words(text)),
  );
}

/** The build's text of the same name as a mock text, not yet paired. */
const twinOf = (build: Screen, pairs: Pair[], text: Item) =>
  build.items.find(
    (b) =>
      b.kind === 'text' &&
      !pairs.some((q) => q.it === b) &&
      !!b.key &&
      !!text.key &&
      pairKey(b.key) === pairKey(text.key),
  );

/** Each build item with the mock's matching one, top to bottom. */
function pairUp(mock: Screen, build: Screen): Pair[] {
  // the mock tags things freely (a span for a button), so named items pair by name and number,
  // never tag
  const taken = new Set<Item>();
  const pairs: Pair[] = [];
  for (const it of build.items) {
    // one at a time, so a mock piece an earlier build piece took is not taken again
    const m = pairOf(mock.items, it, taken);
    if (!m) continue;
    taken.add(m);
    pairs.push({ it, m });
  }
  pairs.sort(byHeight);
  // a one-word build button ("Players") drawn in the mock as two texts ("PlayersAny"): pair button
  // with control, text with text
  for (const p of [...pairs]) {
    if (p.it.kind !== 'control' || p.m.kind !== 'text') continue;
    const text = p.m;
    const holder = holderOf(mock, taken, text);
    if (!holder) continue;
    const twin = twinOf(build, pairs, text);
    taken.add(holder);
    p.m = holder;
    if (twin) pairs.push({ it: twin, m: text });
  }
  return pairs.sort(byHeight);
}

/** Whether two boxes share some of their width. */
const sideBySide = (a: Box, b: Box) => a.x < b.x + b.w && a.x + a.w > b.x;

/** The nearest pair wholly above one, in both screens. A pinned bar and content don't move together. */
function pairAbove(pairs: Pair[], { it, m }: Pair): Pair | undefined {
  const footOf = (p: Pair) => p.it.box.y + p.it.box.h;
  return pairs
    .filter(
      (p) =>
        p.it !== it &&
        p.it.pinned === it.pinned &&
        sideBySide(p.it.box, it.box) &&
        sideBySide(p.m.box, m.box) &&
        footOf(p) <= it.box.y + SIZE_LIMIT &&
        p.m.box.y + p.m.box.h <= m.box.y + SIZE_LIMIT,
    )
    .sort((a, b) => footOf(b) - footOf(a))[0];
}

/** One way a pair differs: how it reads alone, how it reads after "differs from the mock:", and the numbers. */
type Part = { alone: string; within: string; measured: string; dir: Dir; label: string; amount: string };

/** Where the build's piece sits against the mock's, by the gap to what is above. */
function placeParts(it: Item, pb: { it: Box; m: Box }, above: Pair | undefined): Part[] {
  const dy = above
    ? pb.it.y - (above.it.box.y + above.it.box.h) - (pb.m.y - (above.m.box.y + above.m.box.h))
    : pb.it.y - pb.m.y;
  const dx = pb.it.x - pb.m.x;
  const out: Part[] = [];
  if (Math.abs(dy) > SIZE_LIMIT) {
    const w = say(dy, 'higher', 'lower');
    out.push({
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
    out.push({
      alone: `${it.label} sits ${w} than in the mock`,
      within: `sits ${w}`,
      measured: `${num(dx)}px across from the mock's place`,
      dir: dx > 0 ? 'right' : 'left',
      label: dx > 0 ? 'Right' : 'Left',
      amount: `${num(Math.abs(dx))}px`,
    });
  }
  return out;
}

/** How one dimension of the box differs. */
function dimensionPart(it: Item, pb: { it: Box; m: Box }, dim: 'w' | 'h'): Part[] {
  const d = pb.it[dim] - pb.m[dim];
  if (Math.abs(d) <= SIZE_LIMIT) return [];
  const [more, less, noun] =
    dim === 'w' ? (['wider', 'narrower', 'width'] as const) : (['taller', 'shorter', 'height'] as const);
  const w = ratio(pb.it[dim], pb.m[dim], more, less);
  const dir = d > 0 ? more : less;
  return [
    {
      alone: `${it.label} is ${w} than in the mock`,
      within: `is ${w}`,
      measured: `${noun} ${num(pb.it[dim])}px, mock ${num(pb.m[dim])}px`,
      dir,
      label: dir.charAt(0).toUpperCase() + dir.slice(1),
      amount: `${num(pb.m[dim])} → ${num(pb.it[dim])}px`,
    },
  ];
}

type Font = NonNullable<Item['font']>;

function sizePart(label: string, a: Font, b: Font): Part[] {
  if (a.size === b.size) return [];
  const w = ratio(a.size, b.size, 'bigger', 'smaller');
  return [
    {
      alone: `The text of ${label} is ${w} than in the mock`,
      within: `its text is ${w}`,
      measured: `${a.size}px, mock ${b.size}px`,
      dir: a.size > b.size ? 'bigger' : 'smaller',
      label: a.size > b.size ? 'Bigger' : 'Smaller',
      amount: `${b.size} → ${a.size}px`,
    },
  ];
}

function weightPart(label: string, a: Font, b: Font): Part[] {
  if (a.weight === b.weight) return [];
  const up = a.weight > b.weight;
  return [
    {
      alone: `The text of ${label} is ${up ? 'bolder' : 'lighter'} than in the mock`,
      within: `its text is ${up ? 'bolder' : 'lighter'}`,
      measured: `weight ${a.weight}, mock ${b.weight}`,
      dir: up ? 'bolder' : 'lighter',
      label: up ? 'Bolder' : 'Lighter',
      amount: `${b.weight} → ${a.weight}`,
    },
  ];
}

function familyPart(label: string, a: Font, b: Font): Part[] {
  if (a.family === b.family) return [];
  return [
    {
      alone: `The font of ${label} is not the mock's`,
      within: `its font differs`,
      measured: `${a.family}, mock ${b.family}`,
      dir: 'font',
      label: 'Font',
      amount: `${b.family} → ${a.family}`,
    },
  ];
}

function spacingPart(label: string, a: Font, b: Font): Part[] {
  const [ours, theirs] = [a.spacing ?? 0, b.spacing ?? 0];
  if (Math.abs(ours - theirs) <= 0.1) return [];
  const apart = ours > theirs ? 'further apart' : 'closer together';
  return [
    {
      alone: `The letters of ${label} are ${apart} than in the mock`,
      within: `its letters are ${apart}`,
      measured: `letter spacing ${num(ours)}px, mock ${num(theirs)}px`,
      dir: 'spacing',
      label: 'Letter spacing',
      amount: `${num(theirs)} → ${num(ours)}px`,
    },
  ];
}

/** How the text is set, where both sides have some. */
function fontParts({ it, m }: Pair): Part[] {
  if (!it.font || !m.font) return [];
  return [sizePart, weightPart, familyPart, spacingPart].flatMap((part) =>
    part(it.label, it.font as Font, m.font as Font),
  );
}

/** How an icon's drawing and colour differ. */
function iconParts({ it, m }: Pair): Part[] {
  if (it.kind !== 'icon') return [];
  const out: Part[] = [];
  if (it.shape && m.shape && it.shape !== m.shape) {
    out.push({
      alone: `${it.label} is drawn differently from the mock's`,
      within: `its drawing differs`,
      measured: `a different icon from the mock's (its shapes differ)`,
      dir: 'shape',
      label: 'Drawing',
      amount: 'a different icon',
    });
  }
  if (it.style && m.style && colourDiffers(it.style.color, m.style.color)) {
    out.push({
      alone: `The colour of ${it.label} is not the mock's`,
      within: `its colour differs`,
      measured: `${it.style.color}, mock ${m.style.color}`,
      dir: 'color',
      label: 'Icon colour',
      amount: `${hex(m.style.color)} → ${hex(it.style.color)}`,
    });
  }
  return out;
}

type Style = NonNullable<Item['style']>;

function textColourPart({ it, m }: Pair, a: Style, b: Style): Part[] {
  if (it.kind === 'icon' || !colourDiffers(a.color, b.color) || !(it.font || it.kind === 'text')) return [];
  return [
    {
      alone: `The text colour of ${it.label} is not the mock's`,
      within: `its text colour differs`,
      measured: `${a.color}, mock ${m.style?.color}`,
      dir: 'color',
      label: 'Text colour',
      amount: `${hex(b.color)} → ${hex(a.color)}`,
    },
  ];
}

function fillPart({ it }: Pair, a: Style, b: Style): Part[] {
  if (!colourDiffers(a.bg, b.bg)) return [];
  return [
    {
      alone: `The background of ${it.label} is not the mock's`,
      within: `its background differs`,
      measured: `${a.bg || 'none'}, mock ${b.bg || 'none'}`,
      dir: 'fill',
      label: 'Background',
      amount: `${hex(b.bg)} → ${hex(a.bg)}`,
    },
  ];
}

const colourOnly = (b: string) => b.replace(/^[\d.]+px /, '');
const widthOf = (b: string) => (b ? parseFloat(b) : 0);
const borderSaid = (b: string) => (b ? `${widthOf(b)}px ${hex(colourOnly(b))}` : 'none');

function borderPart({ it }: Pair, a: Style, b: Style): Part[] {
  const same = widthOf(a.border) === widthOf(b.border) && !colourDiffers(colourOnly(a.border), colourOnly(b.border));
  if (same) return [];
  return [
    {
      alone: `The border of ${it.label} is not the mock's`,
      within: `its border differs`,
      measured: `${a.border || 'none'}, mock ${b.border || 'none'}`,
      dir: 'border',
      label: 'Border',
      amount: `${borderSaid(b.border)} → ${borderSaid(a.border)}`,
    },
  ];
}

/** The browser draws a radius no bigger than half the box's shorter side. */
const drawnRadius = (r: number, b: Box) => Math.min(r, b.w / 2, b.h / 2);

function cornerPart({ it }: Pair, a: Style, b: Style, pb: { it: Box; m: Box }): Part[] {
  const ours = drawnRadius(a.radius, pb.it);
  const theirs = drawnRadius(b.radius, pb.m);
  if (Math.abs(ours - theirs) <= SIZE_LIMIT) return [];
  const up = ours > theirs;
  return [
    {
      alone: `The corners of ${it.label} are ${up ? 'rounder' : 'squarer'} than in the mock`,
      within: `its corners are ${up ? 'rounder' : 'squarer'}`,
      measured: `radius ${num(ours)}px, mock ${num(theirs)}px`,
      dir: up ? 'rounder' : 'squarer',
      label: up ? 'Rounder' : 'Squarer',
      amount: `${num(theirs)} → ${num(ours)}px`,
    },
  ];
}

/** How it is painted: colours, border and corners (position, size and font are elsewhere). */
function paintParts(pair: Pair, pb: { it: Box; m: Box }): Part[] {
  const { style: a } = pair.it;
  const { style: b } = pair.m;
  if (!a || !b) return [];
  return [textColourPart, fillPart, borderPart, cornerPart].flatMap((part) => part(pair, a, b, pb));
}

/** One line for one item, however many ways it differs. */
function differs({ it, m }: Pair, parts: Part[]): Finding[] {
  const first = parts[0];
  if (!first) return [];
  const one = parts.length === 1;
  const found = make(
    it,
    'matches-mock',
    one ? first.alone : `${it.label} differs from the mock: ${parts.map((p) => p.within).join(', ')}`,
    parts.map((p) => p.measured).join('; '),
    m,
  );
  return [
    {
      ...found,
      drift: 'differs',
      name: it.label,
      area: it.area,
      look: { kind: it.kind, bold: (it.font?.weight ?? 400) >= 600 },
      parts: parts.map(({ dir, label, amount }) => ({ dir, label, amount })),
    },
  ];
}

/** Every way one pair differs, as one finding. */
function pairFindings(pairs: Pair[], pair: Pair): Finding[] {
  const { it, m } = pair;
  const pb = pairBoxes(it, m);
  const parts = [
    ...placeParts(it, pb, pairAbove(pairs, pair)),
    ...dimensionPart(it, pb, 'w'),
    ...dimensionPart(it, pb, 'h'),
    ...fontParts(pair),
    ...iconParts(pair),
    ...paintParts(pair, pb),
  ];
  return differs(pair, parts);
}

const sayKey = (i: Item) => (i.explicit ? `key:${i.key}` : i.label.toLowerCase());
const shownName = (i: Item) => (i.explicit ? (i.key ?? i.label).replace(/#\d+$/, '') : i.label);

/** Whether an item's words are compared elsewhere, or it is page plumbing that says nothing. */
function countedElsewhere(s: Screen, i: Item, paired: Set<Item>): boolean {
  // what already has its pair in the other screen was compared above: it is neither missing nor extra
  if (i.kind === 'icon' || paired.has(i)) return true;
  // what sits inside a piece that has its pair (a chip's own words) was compared with it
  const holds = (p: Item) =>
    s.items.includes(p) &&
    !p.key?.startsWith('the component') &&
    (p.box.w > i.box.w + 1 || p.box.h > i.box.h + 1) &&
    within(i.box, p.box);
  if ([...paired].some(holds)) return true;
  if (i.explicit) return false;
  // a wrapper named only by its tag or class ("the inline-flex") is the page's plumbing, not a thing to compare
  if (i.kind === 'box' || (/^(the |a box)/.test(i.label) && i.kind !== 'image')) return true;
  // a control holding two or more things is named by its contents ("Sort A→Z"): its parts are compared
  return i.kind === 'control' && s.items.filter((o) => o !== i && o.kind !== 'box' && within(o.box, i.box)).length >= 2;
}

/** What each screen says that has no pair, by name. A heading drawn in capitals is the same words. */
function unpaired(s: Screen, paired: Set<Item>): Map<string, Item[]> {
  const m = new Map<string, Item[]>();
  for (const i of s.items) {
    if (countedElsewhere(s, i, paired)) continue;
    const name = sayKey(i);
    m.set(name, [...(m.get(name) ?? []), i]);
  }
  return m;
}

/** The pair whose smallest control holds an icon, as a key. An icon counts within it (the Time pill's infinity). */
function controlHolding(pairs: Pair[], i: Item, side: 'it' | 'm'): string {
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
}

function iconsBy(s: Screen, pairs: Pair[], side: 'it' | 'm'): Map<string, Item[]> {
  const m = new Map<string, Item[]>();
  for (const i of s.items.filter((x) => x.kind === 'icon')) {
    const k = controlHolding(pairs, i, side);
    m.set(k, [...(m.get(k) ?? []), i]);
  }
  return m;
}

type Lone = { it: Item; other: number; of: number };

/** The icons of one side past as many as the other has in the same control. */
function surplus(list: Map<string, Item[]>, other: Map<string, Item[]>): Lone[] {
  return [...list].flatMap(([k, items]) => {
    const has = (other.get(k) ?? []).length;
    return items.slice(has).map((it) => ({ it, other: has, of: items.length }));
  });
}

/** The missing and extra icons, without the ones that only moved between a button and the bare words. */
function iconDrift(mock: Screen, build: Screen, pairs: Pair[]): Finding[] {
  const ours = iconsBy(build, pairs, 'it');
  const mine = iconsBy(mock, pairs, 'm');
  const gone = surplus(mine, ours);
  const added = surplus(ours, mine);
  const centre = (i: Item) => i.box.y + i.box.h / 2;
  // mock icon beside bare words, build icon inside the button: no common holder, but same line
  // means the same icon
  for (const g of [...gone]) {
    const n = added.findIndex((e) => Math.abs(centre(e.it) - centre(g.it)) <= 30);
    if (n < 0) continue;
    added.splice(n, 1);
    gone.splice(gone.indexOf(g), 1);
  }
  const missing = gone.map(({ it: g, other, of }): Finding => {
    const measured = `the mock has ${of} here, the build ${other}; it is at ${num(g.box.x)},${num(g.box.y)} in the mock`;
    const found = make(g, 'matches-mock', `${g.label} is in the mock but missing from the build`, measured, g);
    return { ...found, drift: 'missing', name: g.label };
  });
  const extra = added.map(({ it: e, other, of }): Finding => {
    const measured = `the build has ${of} here, the mock ${other}`;
    const found = make(e, 'matches-mock', `${e.label} is in the build but not in the mock`, measured);
    return { ...found, drift: 'extra', name: e.label };
  });
  return [...missing, ...extra];
}

/** What the mock says more times than the build: missing. */
function missingSaid(mine: Map<string, Item[]>, ours: Map<string, Item[]>): Finding[] {
  return [...mine.values()].flatMap((list): Finding[] => {
    const label = shownName(must(list[0]));
    const have = (ours.get(sayKey(must(list[0]))) ?? []).length;
    if (list.length <= have) return [];
    const short = `${list.length - have} of ${list.length} ${label}`;
    const first = must(list[have]);
    const found = make(
      first,
      'matches-mock',
      have === 0
        ? `${label} is in the mock but missing from the build`
        : `${short} in the mock are missing from the build`,
      `the mock has ${list.length}, the build ${have}; the first missing one is at ${num(first.box.x)},${num(first.box.y)} in the mock`,
      list[have],
    );
    return [{ ...found, drift: 'missing', name: have === 0 ? label : short }];
  });
}

/** What the build says more times than the mock: extra. */
function extraSaid(ours: Map<string, Item[]>, mine: Map<string, Item[]>): Finding[] {
  return [...ours.values()].flatMap((list): Finding[] => {
    const label = shownName(must(list[0]));
    const had = (mine.get(sayKey(must(list[0]))) ?? []).length;
    if (list.length <= had) return [];
    const more = `${list.length - had} more ${label}`;
    const first = must(list[had]);
    const found = make(
      first,
      'matches-mock',
      had === 0 ? `${label} is in the build but not in the mock` : `${more} in the build than in the mock`,
      `the build has ${list.length}, the mock ${had}; the first extra one is at ${num(first.box.x)},${num(first.box.y)}`,
    );
    return [{ ...found, drift: 'extra', name: had === 0 ? label : more }];
  });
}

/**
 * Existence drift, counted by what things say, as tags may differ. Fewer of a label in the build is
 * missing, more is extra. Icons count by their control.
 */
function existenceDrift(mock: Screen, build: Screen, pairs: Pair[]): Finding[] {
  const paired = new Set<Item>(pairs.flatMap((p) => [p.it, p.m]));
  const ours = unpaired(build, paired);
  const mine = unpaired(mock, paired);
  return [...iconDrift(mock, build, pairs), ...missingSaid(mine, ours), ...extraSaid(ours, mine)];
}

/**
 * Build against mock: the same item, by name not tag, has the same place, size and text size. Place is judged
 * by the gap to the nearest item wholly above, so only unexplained shifts count. Neighbors and containers are
 * ignored.
 */
export function matchesMock(mock1: Screen, build1: Screen, missing = false): Finding[] {
  const [mock, build] = compared(mock1, build1);
  const pairs = pairUp(mock, build);
  const out = pairs.flatMap((pair) => pairFindings(pairs, pair));
  return missing ? [...out, ...existenceDrift(mock, build, pairs)] : out;
}
