// The measured list a person reads (ci#250): one numbered row for each finding, worst first, in
// plain words. A red `!` is a fix, a yellow `!` a deliberate difference (with its reason), and one
// green check says how many things matched. The numbers are what the page's pictures show as
// markers, so row N and marker N are the same thing. The pixel measures stay in `measured`.

import { pairBoxes, pairOf, roomShort } from './rules.ts';
import type { Box, Finding, Item, Part, Screen } from './types.ts';

export type Row = {
  n: number;
  mark: 'fix' | 'warning' | 'deliberate' | 'matched';
  title: string;
  detail: string;
  /** where to point on the mock and on the build, in CSS pixels of each screenshot */
  mockAt?: Box;
  buildAt?: Box;
  rule?: string;
  item?: string;
  /** which section of the page it sits in */
  kind: 'missing' | 'extra' | 'differs' | 'slip' | 'matched';
  /** a mock-and-build difference shown as a name, not a sentence */
  name?: string;
  parts?: Part[];
  area?: string[];
  look?: { kind: 'text' | 'icon' | 'control' | 'image' | 'box'; bold: boolean };
  /** for a difference in height: what sits just above it on the mock and on the build */
  above?: { mock?: Box; build?: Box };
  /** for a slip: the numbers it measured, short */
  measured?: string;
  /** for a contrast finding: its colours, for the page's colour picker */
  contrast?: Finding['contrast'];
  /** rows of one kind that share a small container on the screen share a group number */
  group?: number;
};

/** How a drift finding reads on the page: the item's name, and each way it differs. */
function shown(f: Finding): Pick<Row, 'name' | 'parts' | 'area' | 'look'> {
  return { name: f.name, parts: f.parts, area: f.area, look: f.look };
}

/** The largest share of the screen a container may take and still count as "one place" (a row, a card). */
const PLACE_MAX = 0.25;

/** The tallest an item can be and still be one of a line of items (a toolbar's, not a card). */
const LINE_MAX = 80;

/**
 * Numbers the rows of each kind by the small container they share: two items whose nearest shared
 * ancestor on the screen is no bigger than a quarter of it, or that stand on one line of the screen
 * ("Any length" and "Any" in one toolbar), sit together, so a person sees one place, not two. Slips are never grouped.
 */
function grouped(out: Row[], screens: (r: Row) => Screen | undefined) {
  const chain = (s: Screen, id: string | undefined) => {
    const ids: string[] = [];
    let it = s.items.find((i) => i.id === id);
    while (it?.container && !ids.includes(it.container)) {
      ids.push(it.container);
      const up = it.container;
      it = s.items.find((i) => i.id === up);
    }
    return ids;
  };
  const drift = out.filter(
    (r) => r.kind === 'missing' || r.kind === 'extra' || r.kind === 'differs',
  );
  const parent = new Map(drift.map((r) => [r, r]));
  const find = (r: Row): Row => (parent.get(r) === r ? r : find(parent.get(r) as Row));
  // a row about something as big as a quarter of the screen (the component itself) is a place of its own
  const big = (r: Row, s: Screen) => {
    const b = s.items.find((i) => i.id === r.item)?.box;
    return !!b && b.w * b.h > PLACE_MAX * s.width * s.height;
  };
  for (const a of drift)
    for (const b of drift) {
      if (a.kind !== b.kind) continue;
      // rows of one kind are on one picture; a missing piece's is the mock, which may not exist
      const s = screens(a);
      if (!s) continue;
      if (big(a, s) || big(b, s)) continue;
      const ca = chain(s, a.item);
      const shared = chain(s, b.item).find((id) => ca.includes(id));
      const box = s.items.find((i) => i.id === shared)?.box;
      const pa = s.items.find((i) => i.id === a.item)?.box;
      const pb = s.items.find((i) => i.id === b.item)?.box;
      const small = !!box && box.w * box.h <= PLACE_MAX * s.width * s.height;
      // or they stand on one line of the screen, as the items of a toolbar do
      const line =
        !!pa &&
        !!pb &&
        Math.min(pa.h, pb.h) <= LINE_MAX &&
        Math.min(pa.y + pa.h, pb.y + pb.h) - Math.max(pa.y, pb.y) >= 0.6 * Math.min(pa.h, pb.h);
      if (small || line) parent.set(find(a), find(b));
    }
  const ids = new Map<Row, number>();
  for (const r of drift) {
    const root = find(r);
    if (!ids.has(root)) ids.set(root, ids.size + 1);
    r.group = ids.get(root);
  }
}

/**
 * The item just above one on the screen: the nearest whose bottom is at or above its top and that
 * shares part of its width. A box that holds it never counts.
 */
function itemAbove(s: Screen | undefined, it: Item | undefined): Box | undefined {
  if (!s || !it) return undefined;
  const b = it.box;
  let best: Box | undefined;
  for (const o of s.items) {
    if (o.id === it.id || o.kind === 'image') continue;
    const a = o.box;
    const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    if (a.y + a.h > b.y + 1 || overlap < 0.3 * Math.min(a.w, b.w)) continue;
    // a row that spans the page is the page's plumbing, not what sits above a control: it would
    // draw the mock's crop over a different area than the build's
    if (a.w > 4 * b.w + 40) continue;
    if (!best || a.y + a.h > best.y + best.h) best = a;
  }
  return best;
}

const ORDER = { fix: 0, warning: 1, deliberate: 2 } as const;

/** A finding's reason for a person: the author's reason, and nothing for a fix (its title says it all). */
/** What a slip measured, short enough for a line under its name: no repeat of the name, no limit (its check says it). */
function shortMeasure(f: Finding): string {
  const centre = /^ink centre is (-?[\d.]+)px across and (-?[\d.]+)px down/.exec(f.measured);
  if (centre) {
    const across = Number(centre[1]);
    const down = Number(centre[2]);
    return [
      Math.abs(down) > 0.05 ? `${Math.abs(down)}px ${down < 0 ? 'too high' : 'too low'}` : '',
      Math.abs(across) > 0.05
        ? `${Math.abs(across)}px ${across < 0 ? 'too far left' : 'too far right'}`
        : '',
    ]
      .filter(Boolean)
      .join(', ');
  }
  // room round the contents, in either wording: the numbers without the rule's reminder
  const room =
    /^(-?[\d.]+)px on the (top|bottom|left|right) side against ([\d.]+)px on the other/.exec(
      f.measured,
    );
  if (room) return roomShort(Number(room[1]), room[2], Number(room[3]));
  const out =
    /^the content sticks out ([\d.]+)px (above|below|past the box on the (left|right)) .*?\(the other side has ([\d.]+)px of room/.exec(
      f.measured,
    );
  if (out)
    return roomShort(
      -Number(out[1]),
      out[3] ?? (out[2] === 'above' ? 'top' : 'bottom'),
      Number(out[4]),
    );
  const tap = /^tap area ([\d.]+) by ([\d.]+)px \(at least ([\d.]+)\)/.exec(f.measured);
  if (tap) return `${tap[1]}×${tap[2]}px, needs ${tap[3]}`;
  return f.measured.replace(/ from the middle of .*$/, '').replace(/ \(limit [^)]*\)$/, '');
}

function detailOf(f: Finding): string {
  return f.severity === 'deliberate' ? `Deliberate: ${f.reason}` : '';
}

/**
 * Rows for one pair (or one build, with no mock), worst first, with the matched count last.
 *
 * @param findings what the rules found
 * @param build the build's screen
 * @param mock the mock's screen, when it has one
 * @param checked how many individual checks ran, so the green row can say how many passed
 */
export function rows(
  findings: readonly Finding[],
  build: Screen,
  mock: Screen | undefined,
  checked: number,
): Row[] {
  const byId = (s: Screen | undefined, id: string | undefined): Item | undefined =>
    s?.items.find((i) => i.id === id);
  const sorted = [...findings].sort(
    (a, b) =>
      ORDER[a.severity] - ORDER[b.severity] ||
      (byId(a.side === 'mock' ? mock : build, a.item)?.box.y ?? 0) -
        (byId(b.side === 'mock' ? mock : build, b.item)?.box.y ?? 0),
  );
  const out: Row[] = sorted.map((f, i) => {
    const onMock = f.side === 'mock';
    const gone = f.drift === 'missing';
    // a stressed screen is laid out differently from the picture: its items are not on it
    const stressed = f.rule === 'stress';
    const it = stressed ? undefined : byId(onMock || gone ? mock : build, f.item);
    const theirs =
      onMock || gone
        ? undefined
        : f.rule === 'matches-mock'
          ? byId(mock, f.other)
          : mock && it?.key
            ? pairOf(mock.items, it)
            : undefined;
    return {
      n: i + 1,
      mark: f.severity,
      title: onMock ? `In the mock: ${f.title}` : f.title,
      detail: detailOf(f),
      buildAt:
        onMock || gone
          ? it
            ? undefined
            : f.at
          : it && theirs
            ? pairBoxes(it, theirs).it
            : (it?.box ?? f.at),
      mockAt:
        onMock || gone ? (it?.box ?? f.at) : it && theirs ? pairBoxes(it, theirs).m : theirs?.box,
      rule: f.rule,
      item: f.item,
      kind: f.drift && !onMock ? f.drift : 'slip',
      ...(f.drift ? {} : { measured: shortMeasure(f) }),
      ...(f.contrast ? { contrast: f.contrast } : {}),
      ...(f.drift && !onMock ? shown(f) : {}),
      // a piece of main the mock lacks is on neither picture: its name is all the page can call it
      ...(f.drift && onMock && f.name ? { name: f.name } : {}),
      ...(f.drift && !onMock && f.parts?.some((p) => p.dir === 'higher' || p.dir === 'lower')
        ? { above: { mock: itemAbove(mock, theirs), build: itemAbove(build, it) } }
        : {}),
    };
  });
  grouped(out, (r) => (r.kind === 'missing' ? mock : build));
  const passed = Math.max(0, checked - findings.length);
  out.push({
    n: out.length + 1,
    mark: 'matched',
    kind: 'matched',
    title: `${passed} more passing checks on the whole screen`,
    detail: 'Centring, sizes, edges, gaps, text sizes, tap areas and the screen edge.',
  });
  return out;
}

/** The findings as the lint prints them, with measured numbers, for a run's log. */
export function printed(findings: readonly Finding[], checked: number): string {
  if (findings.length === 0) return `layout lint: ${checked} checks, all pass`;
  const lines = findings.map(
    (f) =>
      `${f.severity === 'fix' ? '✗' : '!'} ${f.rule}${f.side === 'mock' ? ' (mock)' : ''}: ${f.title}\n    ${f.measured}${f.severity === 'deliberate' ? `\n    deliberate: ${f.reason}` : '\n    Exception? Why?'}`,
  );
  const note = findings.some((f) => f.side === 'mock')
    ? ['(mock) is a slip in the mock itself; it fails the pair like any other']
    : [];
  return [`layout lint: ${findings.length} of ${checked} checks`, ...lines, ...note].join('\n');
}

/** Whether a run fails: any finding that is not a marked exception. */
export const failed = (findings: readonly Finding[]) => findings.some((f) => f.severity === 'fix');
