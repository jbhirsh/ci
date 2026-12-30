// Names for the review page (ci#250), in words a person says. Lint labels describe code elements;
// people need the piece and its place. Reads only measured screens, never code, so mock and build
// both work. Pure.

import type { Box, Item, Screen } from './types.ts';
import { touchesFeature } from './rules.ts';
import { must } from '../../lib/must.ts';

export type Side = 'mock' | 'build';

export type Namer = {
  /** the place an item sits: its control, else the heading above, else where on screen */
  place(id: string, side: Side): string;
  /** the item as a person names it: its words, or what it is and where ("icon in Sort A→Z") */
  piece(id: string, side: Side): string;
  /** the place as a card's title: `place`, with a chip's row heading before its name ("Good for: Party") */
  title(id: string, side: Side): string;
  /** a screen with marked components: an item outside every one is not part of what is under review */
  outside(id: string, side: Side): boolean;
  /** the page marks components under review (`data-lint-top`) */
  marked: boolean;
};

const unquote = (s: string) => s.replace(/^"([\s\S]*)"$/, '$1');
/** chevrons, sort arrows and close marks: drawn marks, never part of a name */
const GLYPHS = /[›‹▲▼▴▾✕✖✓⌄⌃▸◂]/g;
const tidy = (s: string) => s.replace(GLYPHS, ' ').replace(/\s+/g, ' ').trim();
/** a value that a label above or beside it gives its meaning ("Any", "4", "2–7") */
const valueLike = (s: string) => /^(any|[\d][\d–\-.,]*)$/i.test(s);
/**
 * What comes before the first mark that ends a clause, at least 12 characters of it on one line.
 * A dash ends one only with a space each side.
 */
function firstClause(s: string): string | undefined {
  for (const mark of s.matchAll(/(?:[.!?—–]|(?<=\s)-)(?=\s|$)/g)) {
    let start = mark.index;
    while (start > 0 && /\s/.test(s.charAt(start - 1))) start--;
    const end = Math.max(start, 12);
    if (end > (mark[0] === '-' ? mark.index - 1 : mark.index)) continue;
    const clause = s.slice(0, end);
    return /[\r\n\u2028\u2029]/.test(clause) ? undefined : clause;
  }
  return undefined;
}

/**
 * A sentence over 40 characters, as its first clause or words (cut at a word, never "…"). "30
 * games, 10 min to 8 hrs. What fits tonight?" gives "30 games, 10 min to 8 hrs".
 */
export function shorten(s: string): string {
  if (s.length <= 40 || !/\s/.test(s)) return s;
  const clause = firstClause(s);
  if (clause && clause.length <= 40) return clause.replace(/(?<![,:;\s])[,:;\s]+$/, '');
  let out = '';
  for (const w of s.split(/\s+/)) {
    if ((out ? `${out} ${w}` : w).length > 40) break;
    out = out ? `${out} ${w}` : w;
  }
  return must(out || s.split(/\s+/)[0]).replace(/(?<![,:;\s])[,:;\s]+$/, '');
}
const finish = (s: string) => shorten(tidy(s).replace(/^([^\s:]+(?: [^\s:]+)?) Any$/, '$1: Any')) || s;
const quoted = (s: string) => /^"[\s\S]*"$/.test(s);
/** a label that holds words or a number, not only a glyph ("›", "▲") */
const hasWords = (s: string) => (s.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 2;
const line = (a: Box, b: Box) => Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) >= 0.5 * Math.min(a.h, b.h);
const across = (a: Box, b: Box) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
const inside = (a: Box, b: Box) =>
  a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.x + a.w <= b.x + b.w + 0.5 && a.y + a.h <= b.y + b.h + 0.5;

/** How far above a piece its heading may stand (a table's header is some rows above its cells). */
const HEADING_GAP = 300;

export function namerOf(build: Screen, mock?: Screen): Namer {
  const screens: Record<Side, Screen | undefined> = { build, mock };
  const byId: Record<Side, Map<string, Item>> = {
    build: new Map(build.items.map((i) => [i.id, i])),
    mock: new Map(mock?.items.map((i) => [i.id, i])),
  };

  /** The words of the text pieces inside a control, in reading order, one for each piece. */
  const partsOf = (it: Item, s: Screen): string[] =>
    s.items
      .filter((o) => o.kind === 'text' && quoted(o.label) && inside(o.box, it.box))
      // reading order: words on one line go left to right, however their boxes differ in height
      .sort((a, b) => (line(a.box, b.box) ? a.box.x - b.box.x : a.box.y - b.box.y))
      .map((o) => tidy(unquote(o.label)))
      .filter((t, i, all) => t && t !== all[i - 1]);

  /** `it`’s containers, the nearest first; a loop in them ends it. */
  const ancestors = (it: Item, side: Side): Item[] => {
    const found: Item[] = [];
    let up = it.container ? byId[side].get(it.container) : undefined;
    while (up && !found.includes(up)) {
      found.push(up);
      up = up.container ? byId[side].get(up.container) : undefined;
    }
    return found;
  };

  /** The controls a container holds directly (not inside another control of its own): a toolbar's buttons. */
  const controlsIn = (it: Item, side: Side): Item[] => {
    const s = screens[side] as Screen;
    return s.items.filter((o) => {
      if (o === it || o.kind !== 'control' || !quoted(o.label) || !inside(o.box, it.box)) return false;
      for (const up of ancestors(o, side)) {
        if (up === it) break;
        if (up.kind === 'control') return false;
      }
      return true;
    });
  };

  /**
   * A control's words as its pieces say them: "Time: Any", never "TimeAny"; a bare value takes its label ("Players:
   * 4").
   */
  const words = (it: Item, s: Screen): string => {
    const side: Side = s === screens.mock ? 'mock' : 'build';
    const said = wordsOf(it, s, side);
    return valueLike(said) ? (owner(it, s, side) ?? said) : said;
  };
  const wordsOf = (it: Item, s: Screen, side: Side): string => {
    const text = unquote(it.label);
    if (it.kind !== 'control' && it.kind !== 'box') return tidy(text);
    // a bar of several controls is named by them, "Sort, Time, Players, Keywords", never by their texts run together
    const each = controlsIn(it, side).map((k) => partsOf(k, s)[0] ?? tidy(unquote(k.label)));
    const list = each.filter((t, i) => t && each.indexOf(t) === i);
    if (list.length >= 2)
      return list.length > 4 ? `${list.slice(0, 2).join(', ')} and ${list.length - 2} others` : list.join(', ');
    const parts = partsOf(it, s);
    const flat = (x: string) => tidy(x).replace(/\s/g, '');
    if (parts.join('').replace(/\s/g, '') !== flat(text)) {
      // the label is the pieces run together: put a space between a lowercase letter and a capital or a number
      const split = tidy(text.replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/(\d)([A-Za-z])/g, '$1 $2'));
      const lv = /^(.+?) (Any|\d[\d–\-.,]*)$/.exec(split);
      return lv ? `${lv[1]}: ${lv[2]}` : split;
    }
    if (parts.length === 2 && valueLike(must(parts[1]))) return `${parts[0]}: ${parts[1]}`;
    return parts.length > 4 ? `${parts.slice(0, 2).join(', ')} and ${parts.length - 2} others` : parts.join(' ');
  };
  /** A bare value ("4", "Any") takes its label from the control that holds it ("Players: 4"). */
  const owner = (it: Item, s: Screen, side: Side): string | undefined => {
    const text = tidy(unquote(it.label));
    if (!valueLike(text)) return undefined;
    for (const up of ancestors(it, side)) {
      if (up.kind !== 'control' && up.kind !== 'box') continue;
      const parts = partsOf(up, s);
      if (parts.length === 2 && parts[1] === text) return words(up, s);
    }
    return undefined;
  };
  const named = (it: Item) => it.explicit || quoted(it.label);
  const nameOf = (it: Item, s: Screen) =>
    it.explicit && !quoted(it.label)
      ? (it.key ?? it.label)
          .replace(/#\d+$/, '')
          .replace(/^[a-z0-9]+:/, '')
          .replace(/[-_]/g, ' ')
      : words(it, s);

  /** The nearest piece round it that has a name of its own: a button holding its words and icon. */
  const anchorItem = (it: Item, side: Side): { up: Item; name: string } | undefined => {
    const s = screens[side] as Screen;
    for (const up of ancestors(it, side)) {
      if (named(up) && up.kind !== 'icon' && up.box.w * up.box.h < 0.25 * s.width * s.height) {
        const n = finish(nameOf(up, s));
        if (n && n !== unquote(it.label)) return { up, name: n };
      }
    }
    return undefined;
  };
  const anchor = (it: Item, side: Side): string | undefined => anchorItem(it, side)?.name;

  /** Whether words above an item head it: set apart from it, and not a control's own. */
  const heads = (o: Item, it: Item, side: Side): boolean => {
    // a heading is set apart from what it heads: bold, capitals or larger; words inside a control are its own
    const text = unquote(o.label);
    const up = text === text.toUpperCase() && /\p{L}/u.test(text);
    const apart = (o.font?.weight ?? 400) >= 600 || up || (o.font?.size ?? 0) >= (it.font?.size ?? 99) * 1.15;
    if (!apart || sameType(o, it)) return false;
    // words inside a control are its own, but a full-width section-opening row ("Good for ›") heads what is under
    // it
    const held = o.container ? byId[side].get(o.container) : undefined;
    const s = screens[side] as Screen;
    return !(held?.kind === 'control' && held.box.w < 0.8 * s.width);
  };
  const sameType = (o: Item, it: Item) =>
    !!it.font &&
    !!o.font &&
    o.font.size === it.font.size &&
    o.font.weight === it.font.weight &&
    o.font.family === it.font.family;

  /** The nearest words above it that are not like it: a column's heading, past the cells of its own kind. */
  const heading = (it: Item, side: Side): string | undefined => {
    const s = screens[side] as Screen;
    let best: { gap: number; over: number; text: string } | undefined;
    for (const o of s.items) {
      if (o === it || o.kind !== 'text' || !quoted(o.label) || !hasWords(o.label)) continue;
      const gap = it.box.y - (o.box.y + o.box.h);
      const over = across(o.box, it.box);
      if (gap < -2 || gap > HEADING_GAP || over < 0.3 * Math.min(o.box.w, it.box.w)) continue;
      if (!heads(o, it, side)) continue;
      if (!best || gap < best.gap - 1 || (Math.abs(gap - best.gap) <= 1 && over > best.over))
        best = { gap, over, text: unquote(o.label) };
    }
    return best ? finish(best.text) : undefined;
  };

  /** The words on the same line, the nearest one: what a bare mark or an icon sits beside. */
  const beside = (it: Item, side: Side): string | undefined => {
    const s = screens[side] as Screen;
    let best: { d: number; text: string } | undefined;
    for (const o of s.items) {
      if (o === it || o.kind !== 'text' || !quoted(o.label) || !hasWords(o.label)) continue;
      if (!line(o.box, it.box) || o.box.w * o.box.h > it.box.w * it.box.h * 40) continue;
      const d = Math.abs(o.box.x + o.box.w / 2 - (it.box.x + it.box.w / 2));
      if (!best || d < best.d) best = { d, text: unquote(o.label) };
    }
    return best ? finish(best.text) : undefined;
  };

  const where = (it: Item, side: Side): string => {
    const s = screens[side] as Screen;
    const y = (it.box.y + it.box.h / 2) / Math.max(1, s.height);
    return y < 0.34 ? 'Top of the screen' : y < 0.67 ? 'Middle of the screen' : 'Bottom of the screen';
  };

  const find = (id: string, side: Side): Item | undefined => byId[side].get(id);

  /** Where an unnamed piece is: beside its own button, the words on its line, or its heading. */
  const home = (it: Item, side: Side) => anchor(it, side) ?? beside(it, side) ?? heading(it, side);
  const iconName = (it: Item, side: Side): string => {
    const m = /^the icon in "([\s\S]*)"$/.exec(it.label);
    const h = anchor(it, side) ?? (m ? finish(must(m[1])) : undefined) ?? beside(it, side);
    return h ? `icon in ${h}` : 'icon';
  };
  const markName = (raw: string): string => {
    if (/[▲▼▴▾]/.test(raw)) return 'sort arrow';
    if (/[›‹▸◂⌄⌃]/.test(raw)) return 'chevron';
    return /[✕✖×]/.test(raw) ? 'close mark' : 'mark';
  };
  /** A piece drawn as text: its button's words, else what mark or number it is and where. */
  const quotedName = (it: Item, side: Side, s: Screen): string => {
    const labelled = owner(it, s, side);
    if (labelled) return finish(labelled);
    const text = words(it, s);
    const number = /^\d+$/.test(text);
    if (hasWords(text) && !number) return finish(text);
    const h = home(it, side);
    const what = number ? 'number' : markName(unquote(it.label));
    return h ? `${what} in ${h}` : what;
  };
  const pieceName = (it: Item, side: Side, s: Screen): string => {
    if (it.explicit && !quoted(it.label)) return finish(nameOf(it, s));
    if (it.kind === 'icon') return iconName(it, side);
    if (quoted(it.label)) return quotedName(it, side, s);
    const h = home(it, side);
    return h ? `box in ${h}` : 'box';
  };

  return {
    place(id, side) {
      const it = find(id, side);
      if (!it) return 'The screen';
      return (
        anchor(it, side) ??
        (it.component ? it.component.join(' › ') : undefined) ??
        heading(it, side) ??
        where(it, side)
      );
    },
    title(id, side) {
      const it = find(id, side);
      if (!it) return 'The screen';
      const a = anchorItem(it, side);
      const s = screens[side] as Screen;
      // one of a row of alike chips is named with the heading of its row: "Good for: Party"
      const chip = (c: Item, name: string) => {
        const alike = (o: Item) =>
          o.kind === c.kind && Math.abs(o.box.w - c.box.w) <= 3 && Math.abs(o.box.h - c.box.h) <= 3;
        const mates = c.group ? s.items.filter((o) => o.group === c.group).length : s.items.filter(alike).length;
        // a box has no font of its own: its words stand for it when the heading is looked for
        const words = s.items.find((o) => o.kind === 'text' && quoted(o.label) && inside(o.box, c.box));
        const h = mates >= 3 ? (heading(c, side) ?? (words ? heading(words, side) : undefined)) : undefined;
        return h && h !== name ? `${h}: ${name}` : name;
      };
      if (a) return chip(a.up, a.name);
      if (quoted(it.label) && (it.kind === 'control' || it.kind === 'box')) return chip(it, finish(nameOf(it, s)));
      return (it.component ? it.component.join(' › ') : undefined) ?? heading(it, side) ?? where(it, side);
    },
    marked: !!(mock?.tops || build.tops),
    outside(id, side) {
      const s = screens[side];
      const it = find(id, side);
      if (!s || !it) return false;
      if (!touchesFeature(s, it)) return true;
      return s.marked ? !it.inTop : !!s.tops && !it.component;
    },
    piece(id, side) {
      const it = find(id, side);
      if (!it) return id;
      const s = screens[side] as Screen;
      return pieceName(it, side, s);
    },
  };
}
