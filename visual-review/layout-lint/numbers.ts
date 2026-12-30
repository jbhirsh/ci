// The design numbers (ci#317, step 8): DESIGN.md's figures checked on a screen's items. Edge
// contrast (WCAG 1.4.11), line length, body and field text floors, spacing scale and 16px phone gutter.
// Findings name the missed number.

import type { Finding, Item, Ok, Rule, Screen } from './types.ts';
import { must } from '../../lib/must.ts';

/** What a field's border or fill, or a switch's track, needs against what is behind it (WCAG 1.4.11). */
const EDGE_MIN = 3;
/** A line of prose is a warning from this many characters (DESIGN.md says "about 65") and a failure above LINE_FAIL. */
export const LINE_WARN = 66;
export const LINE_FAIL = 80;
/** Text that runs over more than one line (a paragraph) is body text, which DESIGN.md keeps at 14px or more. */
export const BODY_MIN = 14;
/** The smallest text a phone's field takes without iOS Safari zooming in. */
export const FIELD_MIN = 16;
/** How much wider than its things a drop-down may be: one more than the widest gap. */
export const DROP_SPARE = 32;
/** The gaps DESIGN.md allows between siblings, and the step a larger gap between groups moves in. */
export const GAPS: readonly number[] = [4, 8, 12, 16, 24];
const BIG_GAP_STEP = 8;
/** A gap above this is a break between sections, not spacing between siblings. */
const GAP_MAX = 60;
/** A gap under this is two pieces touching, as a hairline divider or a rounding leaves them. */
const GAP_MIN = 2;
/** How far a sibling may overlap the one before and still follow it: layout rounds boxes to pixel fractions. */
const TOUCH = 0.5;
/** What a measured gap may differ from a number by and still be that number. */
const SLACK = 0.75;
/** The space between a phone's edge and what sits on it, and the widest screen the rule judges. */
const GUTTER = 16;
const PHONE_MAX = 520;
/** An item this near the edge is edge to edge (a band or divider), not too close. */
const AT_EDGE = 1.5;

function make(
  item: Item,
  rule: Rule,
  title: string,
  measured: string,
  { warn = false, other }: { warn?: boolean; other?: Item } = {},
): Finding {
  const ok: Ok | undefined = item.ok?.find((o) => o.rule === rule);
  return {
    rule,
    severity: ok ? 'deliberate' : warn ? 'warning' : 'fix',
    item: item.id,
    other: other?.id,
    title,
    measured,
    reason: ok?.reason,
  };
}

const px = (n: number) => `${Math.round(n * 10) / 10}px`;

/** A field's border or fill, and a switch's track, must contrast 3 to 1 with what's behind. */
export function edgeContrast(screen: Screen): Finding[] {
  return screen.items
    .filter((i) => i.edge && i.edge.ratio < EDGE_MIN)
    .map((i) =>
      make(
        i,
        'edge-contrast',
        `${i.label} does not stand out from what is behind it`,
        `its ${must(i.edge).what} is ${must(i.edge).ratio} to 1 against the background, at least ${EDGE_MIN} to 1 is needed`,
      ),
    );
}

/** A line of prose of 66 characters or more is a warning, and over 80 a failure. Words with a citation link to their right (`upToPiece`) are not judged. */
export function lineLength(screen: Screen): Finding[] {
  return screen.items
    .filter((i) => (i.chars ?? 0) >= LINE_WARN && !i.upToPiece)
    .map((i) =>
      make(
        i,
        'line-length',
        `${i.label} runs ${i.chars} characters on a line`,
        `${i.chars} characters on its longest line, ${(i.chars ?? 0) > LINE_FAIL ? `at most ${LINE_FAIL}` : `about ${LINE_WARN - 1} reads best`}`,
        { warn: (i.chars ?? 0) <= LINE_FAIL },
      ),
    );
}

/** The empty room beside wrapped words that would have held more of them. */
const EARLY_SLACK = 40;

/**
 * Words wrapping while their row, shared with a small piece (a page citation), leaves unused room
 * (measure.ts's `slack`). Fix: wider words. A link piece stays at the right edge, and the words skip
 * the line length limit.
 */
function earlyWrap(screen: Screen): Finding[] {
  return screen.items
    .filter((i) => (i.slack ?? 0) >= EARLY_SLACK)
    .map((i) =>
      make(
        i,
        'early-wrap',
        `${i.label} wraps with empty room beside it`,
        `${i.slack}px of its row stay empty while it wraps`,
      ),
    );
}

/** A paragraph (text over more than one line) is body text and stays at 14px or more. */
export function bodySize(screen: Screen): Finding[] {
  return screen.items
    .filter(
      (i) =>
        i.kind === 'text' &&
        !i.heading &&
        !i.upper &&
        i.lines !== undefined &&
        i.font !== undefined &&
        i.font.size < BODY_MIN,
    )
    .map((i) =>
      make(
        i,
        'body-size',
        `${i.label} is body text set smaller than ${BODY_MIN}px`,
        `${px(must(i.font).size)} over ${i.lines} lines, body text is ${BODY_MIN}px or more`,
      ),
    );
}

/** A phone field is 16px or more: iOS Safari zooms into a smaller one that is tapped. */
export function fieldSize(screen: Screen): Finding[] {
  if ((screen.viewport ?? screen.width) > PHONE_MAX) return [];
  return screen.items
    .filter((i) => i.typeSize !== undefined && i.typeSize < FIELD_MIN)
    .map((i) =>
      make(
        i,
        'field-size',
        `${i.label} is a field set smaller than ${FIELD_MIN}px, so iPhone zooms into it`,
        `${px(must(i.typeSize))}, a field's text on a phone is ${FIELD_MIN}px or more`,
      ),
    );
}

/** A drop-down's width comes from what is in it, or from the button that opens it. */
export function dropWidth(screen: Screen): Finding[] {
  return screen.items.flatMap((i) => {
    if (!i.drop || i.drop.width - i.drop.need <= DROP_SPARE) return [];
    return [
      make(
        i,
        'drop-width',
        `${i.label} is a drop-down wider than what is in it needs`,
        `${px(i.drop.width)} wide, its contents and button need ${px(i.drop.need)}`,
      ),
    ];
  });
}

/** A coloured pill to type in reads as a badge, so its words are in the middle. */
export function pillWords(screen: Screen): Finding[] {
  return screen.items
    .filter((i) => i.pillAside)
    .map((i) =>
      make(i, 'pill-words', `${i.label} is a coloured pill with its words to one side`, 'text-align is not center'),
    );
}

/** Whether a gap is DESIGN.md-allowed: 4, 8, 12, 16, 24, or a larger multiple-of-8 group break. */
export function onScale(gap: number): boolean {
  const near = (to: number) => Math.abs(gap - to) <= SLACK;
  return GAPS.some(near) || near(Math.round(gap / BIG_GAP_STEP) * BIG_GAP_STEP);
}

const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0);

/** The two directions a sibling can follow another in: which of a box's numbers run along it and across it. */
const WAYS = {
  down: { at: 'y', size: 'h', across: 'x', wide: 'w' },
  right: { at: 'x', size: 'w', across: 'y', wide: 'h' },
} as const;

/** The next sibling after `a` in a direction that sits partly beside it: the nearest start past a's end. */
function after(a: Item, group: readonly Item[], way: keyof typeof WAYS): Item | undefined {
  const k = WAYS[way];
  const end = a.box[k.at] + a.box[k.size];
  let next: Item | undefined;
  for (const b of group) {
    const beside = overlap(
      a.box[k.across],
      a.box[k.across] + a.box[k.wide],
      b.box[k.across],
      b.box[k.across] + b.box[k.wide],
    );
    if (b.box[k.at] >= end - TOUCH && beside > 0 && (!next || b.box[k.at] < next.box[k.at])) next = b;
  }
  return next;
}

/**
 * Whether a sibling off the pair's column sits between them (a field by a grid-row label). Then the gap is the row's,
 * not a choice.
 */
function inGap(o: Item, a: Item, b: Item, k: (typeof WAYS)[keyof typeof WAYS]): boolean {
  const clear =
    overlap(o.box[k.across], o.box[k.across] + o.box[k.wide], b.box[k.across], b.box[k.across] + b.box[k.wide]) <= 0;
  const room = overlap(o.box[k.at], o.box[k.at] + o.box[k.size], a.box[k.at] + a.box[k.size], b.box[k.at]);
  return o.parent === a.parent && clear && room > TOUCH;
}

/**
 * Each sibling's gap to the next, down and right, unless a layout spreads room or another parent's item sits between.
 */
function gapsOf(group: readonly Item[], all: readonly Item[]): { a: Item; b: Item; gap: number; down: boolean }[] {
  return group
    .flatMap((a) => (['down', 'right'] as const).map((way) => ({ a, way, b: after(a, group, way) })))
    .filter(({ a, way, b }) => {
      const k = WAYS[way];
      const spread = a.spread === k.at || b?.spread === k.at;
      return (
        b && !spread && must(after(a, all, way)).box[k.at] >= b.box[k.at] - TOUCH && !all.some((o) => inGap(o, a, b, k))
      );
    })
    .map(({ a, way, b }) => ({
      a,
      b: must(b),
      gap: must(b).box[WAYS[way].at] - (a.box[WAYS[way].at] + a.box[WAYS[way].size]),
      down: way === 'down',
    }));
}

/** Gaps between siblings are 4, 8, 12, 16 or 24px, or a larger break between groups in steps of 8. */
export function gapScale(screen: Screen): Finding[] {
  const siblings = screen.items.filter(
    (i) => i.parent && !(i.inline || i.positioned || i.floating || i.nested || i.buried),
  );
  return [...new Set(siblings.map((i) => i.parent))].flatMap((parent) =>
    gapsOf(
      siblings.filter((i) => i.parent === parent),
      screen.items.filter((i) => !((i.positioned && !i.overlaid) || i.floating || i.buried)),
    )
      .filter((p) => p.gap >= GAP_MIN && p.gap <= GAP_MAX && !onScale(p.gap))
      .map((p) =>
        make(
          p.b,
          'gap-scale',
          `${p.b.label} sits ${px(p.gap)} ${p.down ? 'below' : 'beside'} ${p.a.label}, which is not on the spacing scale`,
          `gap ${px(p.gap)}, gaps are ${GAPS.join(', ')}px, or a multiple of ${BIG_GAP_STEP} above that`,
          { warn: false, other: p.a },
        ),
      ),
  );
}

/** Whether a distance to the screen edge is short of the gutter, without being the edge itself. */
const tooClose = (n: number) => n > AT_EDGE && n < GUTTER - SLACK;

/** Whether a measured colour paints anything: not empty, `transparent` or an alpha of 0. */
const paints = (colour: string): boolean => {
  const m = /^rgba?\(([^)]*)\)$/.exec(colour);
  return m !== null && (must(m[1]).split(',')[3] ?? '1').trim() !== '0';
};

/**
 * Whether a button or box is drawn as a shape (fill or border). Without either, it is only its contents, judged
 * separately.
 */
const drawn = (i: Item): boolean => {
  const look = i.paint ?? i.style;
  return !(i.kind === 'control' || i.kind === 'box') || !look || !!look.border || paints(look.bg);
};

/** What a gutter finding skips: an edge-pinned bar, a layer, a carousel, a part or covered piece. */
const GUTTER_KINDS: readonly Item['kind'][] = ['text', 'control', 'image', 'box'];

/** On a phone, things near an edge sit 16px from it; only edge-to-edge bands ignore it. */
export function gutter(screen: Screen): Finding[] {
  if ((screen.viewport ?? screen.width) > PHONE_MAX) return [];
  return screen.items
    .filter(
      (i) =>
        GUTTER_KINDS.includes(i.kind) &&
        drawn(i) &&
        !(i.pinned || i.floating || i.scrolls || i.nested || i.cut || i.buried),
    )
    .flatMap((i) => {
      const sides = [
        ['left', i.box.x],
        ['right', screen.width - (i.box.x + i.box.w)],
      ] as const;
      return sides
        .filter(([, n]) => tooClose(n))
        .map(([side, n]) =>
          make(
            i,
            'gutter',
            `${i.label} sits ${px(n)} from the ${side} edge, not the ${GUTTER}px gutter`,
            `${px(n)} from the ${side} edge of the screen, the gutter is ${GUTTER}px`,
          ),
        );
    });
}

/** How far apart two row controls' middles may sit (px): ink and borders shift middles slightly. */
const ROW_SLACK = 1;
/** Which way a control's middle sits from its neighbor's, by the gap's sign (never 0 where stated). */
const HIGHER_LOWER: Record<number, string> = { [-1]: 'higher', 1: 'lower' };
/** A control taller than this is a block (a text area, a card), not one line of a row. */
const ROW_MAX_H = 64;

/** Side-by-side controls sit on one middle line: a button beside a field matches its height or is centered. */
export function rowAlign(screen: Screen): Finding[] {
  const row = screen.items.filter(
    (i) =>
      i.kind === 'control' &&
      i.parent &&
      i.box.h <= ROW_MAX_H &&
      !(i.inline || i.positioned || i.floating || i.nested || i.buried),
  );
  return [...new Set(row.map((i) => i.parent))].flatMap((parent) => {
    const group = row.filter((i) => i.parent === parent);
    return group.flatMap((a) => {
      const b = after(a, group, 'right');
      if (!b) return [];
      const off = b.box.y + b.box.h / 2 - (a.box.y + a.box.h / 2);
      // two worded buttons side by side are one height: a big Pause beside a small Reset reads as two sizes
      const tall = Math.abs(b.box.h - a.box.h);
      if (a.shown && b.shown && tall > ROW_SLACK * 2)
        return [
          make(
            b,
            'row-align',
            `${b.label} is ${px(b.box.h)} tall beside ${a.label}, which is ${px(a.box.h)}`,
            `heights are ${px(tall)} apart (limit ${ROW_SLACK * 2}px): buttons side by side are one height`,
            { warn: false, other: a },
          ),
        ];
      if (Math.abs(off) <= ROW_SLACK) return [];
      return [
        make(
          b,
          'row-align',
          `${b.label} sits ${px(Math.abs(off))} ${HIGHER_LOWER[Math.sign(off)]} than ${a.label}, beside it`,
          `middles are ${px(Math.abs(off))} apart (limit ${ROW_SLACK}px)`,
          { warn: false, other: a },
        ),
      ];
    });
  });
}

/** The narrowest column a few lines of words may be squeezed into beside a control (px). */
const COLUMN_MIN = 160;
/** How many lines of a column count as squeezed. */
const SQUEEZED_LINES = 3;

/** Words set beside a button do not wrap into a thin column: three or more lines in under 160px. */
export function textColumn(screen: Screen): Finding[] {
  return screen.items
    .filter((t) => {
      const size = t.font?.size;
      return (
        t.kind === 'text' &&
        t.parent &&
        size &&
        t.box.w < COLUMN_MIN &&
        t.box.h >= SQUEEZED_LINES * size * 1.2 &&
        !(t.inline || t.positioned || t.floating || t.buried) &&
        screen.items.some(
          (c) =>
            c.kind === 'control' &&
            c.parent === t.parent &&
            overlap(c.box.y, c.box.y + c.box.h, t.box.y, t.box.y + t.box.h) > 0 &&
            (c.box.x >= t.box.x + t.box.w - TOUCH || c.box.x + c.box.w <= t.box.x + TOUCH),
        )
      );
    })
    .map((t) =>
      make(
        t,
        'text-column',
        `${t.label} is squeezed into a column ${px(t.box.w)} wide beside a button`,
        `${px(t.box.w)} wide and ${px(t.box.h)} tall, a column is at least ${COLUMN_MIN}px or the button moves below`,
      ),
    );
}

/** A button wrapped onto its own line fills it: narrower than the row, it looks stranded. */
export function wrappedButton(screen: Screen): Finding[] {
  return screen.items
    .filter(
      (c) =>
        c.kind === 'control' &&
        c.shown &&
        c.parent &&
        c.line &&
        c.box.w < c.line.w - SLACK &&
        !(c.inline || c.positioned || c.floating || c.nested || c.buried) &&
        screen.items.some((s) => s.parent === c.parent && s.box.y + s.box.h <= c.box.y) &&
        !screen.items.some(
          (s) =>
            s.parent === c.parent && s !== c && overlap(s.box.y, s.box.y + s.box.h, c.box.y, c.box.y + c.box.h) > 0,
        ),
    )
    .map((c) =>
      make(
        c,
        'wrapped-button',
        `${c.label} sits alone on its line and is ${px(c.box.w)} wide in a row ${px(must(c.line).w)} wide`,
        `a button that wraps onto its own line fills it (${px(must(c.line).w - c.box.w)} short)`,
      ),
    );
}

/** Words in a row whose button wrapped below them are centred over it: left-aligned, they hang above a full-width button. */
export function wrappedText(screen: Screen): Finding[] {
  return screen.items
    .filter(
      (t) =>
        t.kind === 'text' &&
        t.parent &&
        t.line &&
        !t.wordsCentred &&
        !t.centres?.x &&
        !(t.inline || t.positioned || t.floating || t.nested || t.buried) &&
        screen.items.some((c) => c.kind === 'control' && c.parent === t.parent && c.box.y >= t.box.y + t.box.h - SLACK),
    )
    .map((t) =>
      make(
        t,
        'wrapped-text',
        `${t.label} is left-aligned above a button on the next line`,
        'words with a button wrapped below them are centred over it',
      ),
    );
}

const ICON_TEXT_MAX = 16;

/** An icon belongs to its words: centering words in a wide box with the icon at the edge splits them. */
export function iconText(screen: Screen): Finding[] {
  const out: Finding[] = [];
  for (const i of screen.items) {
    if (i.kind !== 'icon' || !i.parent || i.positioned || i.floating || i.nested || i.buried) continue;
    for (const t of screen.items) {
      if (t.kind !== 'text' || t.parent !== i.parent || !t.wordsCentred || t.wordsW === undefined) continue;
      if (overlap(i.box.y, i.box.y + i.box.h, t.box.y, t.box.y + t.box.h) <= 0) continue;
      const gap = t.box.x + (t.box.w - (t.wordsW ?? t.box.w)) / 2 - (i.box.x + i.box.w);
      if (gap > ICON_TEXT_MAX + SLACK)
        out.push(
          make(
            i,
            'icon-text',
            `${i.label} is ${px(gap)} from ${t.label}, which is centred in a wider box`,
            `an icon sits within ${ICON_TEXT_MAX}px of its words: centre them as one group`,
          ),
        );
    }
  }
  return out;
}

/** Every number DESIGN.md sets, run on one screen. */
export const numberFindings = (screen: Screen): Finding[] => [
  ...edgeContrast(screen),
  ...lineLength(screen),
  ...earlyWrap(screen),
  ...bodySize(screen),
  ...fieldSize(screen),
  ...dropWidth(screen),
  ...pillWords(screen),
  ...gapScale(screen),
  ...gutter(screen),
  ...rowAlign(screen),
  ...textColumn(screen),
  ...wrappedButton(screen),
  ...wrappedText(screen),
  ...iconText(screen),
];
