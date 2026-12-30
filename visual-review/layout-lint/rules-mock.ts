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
        ...make(it, 'matches-mock', must(parts[0]).alone, must(parts[0]).measured, m),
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
      const label = shown(must(list[0]));
      const have = (ours.get(key(must(list[0]))) ?? []).length;
      if (list.length > have)
        out.push({
          ...make(
            must(list[have]),
            'matches-mock',
            have === 0
              ? `${label} is in the mock but missing from the build`
              : `${list.length - have} of ${list.length} ${label} in the mock are missing from the build`,
            `the mock has ${list.length}, the build ${have}; the first missing one is at ${num(must(list[have]).box.x)},${num(must(list[have]).box.y)} in the mock`,
            list[have],
          ),
          drift: 'missing',
          name: have === 0 ? label : `${list.length - have} of ${list.length} ${label}`,
        });
    }
    for (const list of ours.values()) {
      const label = shown(must(list[0]));
      const had = (mine.get(key(must(list[0]))) ?? []).length;
      if (list.length > had)
        out.push({
          ...make(
            must(list[had]),
            'matches-mock',
            had === 0
              ? `${label} is in the build but not in the mock`
              : `${list.length - had} more ${label} in the build than in the mock`,
            `the build has ${list.length}, the mock ${had}; the first extra one is at ${num(must(list[had]).box.x)},${num(must(list[had]).box.y)}`,
          ),
          drift: 'extra',
          name: had === 0 ? label : `${list.length - had} more ${label}`,
        });
    }
  }
  return out;
}
