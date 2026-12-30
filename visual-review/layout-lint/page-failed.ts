// A failed screen's differences as the short text a person reads.

import type { Box, Dir, Finding } from './types.ts';
import type { Check } from './rules.ts';
import { must } from '../../lib/must.ts';

/** One group line: a way an item differs (or a whole finding), and the key storing the owner's choice. */
export type UnitPart = {
  dir: Dir | 'box';
  label: string;
  amount: string;
  key: string;
  /** the check this is a failure of */
  check: string;
  /** for a contrast finding: the colours the picker offers from */
  contrast?: Finding['contrast'];
  /** the label is a whole sentence about one piece (a slip), so it is not put after the piece's name */
  whole?: boolean;
};

export type UnitItem = {
  name: string;
  /** the build item this is, which the outline of parts reads the nesting from */
  id?: string;
  /** what the piece is (a button, its text, an icon), which tells apart pieces that say the same words */
  kind?: string;
  mock?: Box;
  build?: Box;
  above?: { mock?: Box; build?: Box };
  parts: UnitPart[];
  /** the checks that ran on this piece alone, and how many passed */
  checks?: Check[];
  passed?: number;
};

/** A name as a person says it: the lint keeps the quotes around a label. */
export function plain(s: string) {
  return s
    .replace(/^the icon in "(.*)"$/s, '$1 icon')
    .replace(/^an icon$/, 'icon')
    .replace(/^"(.*)"$/s, '$1');
}

/** One failure under a check: its line, piece and the piece's group. */
export type Fail = { part: UnitPart; piece: string; where?: string };

export function failsOf(items: readonly UnitItem[], where?: string): Fail[] {
  return items.flatMap((i) => i.parts.map((part) => ({ part, piece: i.name, where })));
}

type ByWhere = <T extends { where?: string; piece: string }>(of: readonly T[], line: (x: T) => string[]) => string[];

/** The pieces missing from the build, then those extra in it: one line, or a count and a list. */
function wholeText(fails: readonly Fail[], byWhere: ByWhere): string[] {
  return [
    ['Missing from the build', 'Missing from the build'],
    ['Not in the mock', 'Extra in the build'],
  ].flatMap(([label, title]) => {
    const of = fails.filter((f) => f.part.label === label);
    if (of.length === 1) {
      const f = must(of[0]);
      return [`${title}: ${f.where && f.where !== f.piece ? `${f.piece} (${f.where})` : f.piece}`];
    }
    return of.length ? [`${title} (${of.length})`, ...byWhere(of, (f) => [`- ${f.piece}`])] : [];
  });
}

type Said = { where?: string; piece: string; whole: boolean; text: string; mock: boolean; build: boolean };

/** What one difference says, and whether it says it of the mock. */
function phrase(f: Fail): { text: string; inMock: boolean; whole: boolean } {
  const move = MOVES[f.part.dir];
  const whole = !!f.part.whole;
  const plain =
    move && !whole && /^[\d.]+px$/.test(f.part.amount)
      ? `sits ${f.part.amount} ${move} than in the mock`
      : `${f.part.label}${f.part.amount ? ` (${f.part.amount})` : ''}`;
  const inMock = plain.startsWith('In the mock: ');
  return { text: inMock ? plain.slice('In the mock: '.length) : plain, inMock, whole };
}

/** Each difference once per place and piece, marked for the screens that have it. */
function saidOf(fails: readonly Fail[]): Said[] {
  const said = new Map<string, Said>();
  for (const f of fails) {
    const { text, inMock, whole } = phrase(f);
    const key = `${f.where}|${whole ? '' : f.piece}|${text}`;
    const known = said.get(key);
    if (known) {
      known.mock ||= inMock;
      known.build ||= !inMock;
    } else said.set(key, { where: f.where, piece: f.piece, whole, text, mock: inMock, build: !inMock });
  }
  return [...said.values()];
}

function tell(v: Said): string {
  if (v.mock && v.build) return `${v.text} (in the mock and the build)`;
  return v.mock ? `In the mock: ${v.text}` : v.text;
}

/** The differences in pieces both screens have: one line, or a count and a list. */
function partText(fails: readonly Fail[], byWhere: ByWhere): string[] {
  const all = saidOf(
    fails.filter((f) => f.part.label !== 'Missing from the build' && f.part.label !== 'Not in the mock'),
  );
  if (all.length === 1) {
    const v = must(all[0]);
    return [v.whole ? tell(v) : `${v.piece}: ${tell(v)}`];
  }
  if (!all.length) return [];
  const lines = byWhere(all, (v) => {
    if (v.whole) return [`- ${tell(v)}`];
    const mine = all.filter((o) => o.where === v.where && !o.whole && o.piece === v.piece);
    if (mine.length === 1) return [`- ${v.piece}: ${tell(v)}`];
    // the piece's name once, over its lines (said on its first line only)
    return mine[0] === v ? [`> ${v.piece}`, ...mine.map((m) => `- ${tell(m)}`)] : [];
  });
  return [`${all.length} differences`, ...lines];
}

const MOVES: Record<string, string> = {
  higher: 'higher',
  lower: 'lower',
  left: 'further left',
  right: 'further right',
};

export function failedText(fails: readonly Fail[]): string {
  /** the place once above its pieces, none when the pieces are the place itself */
  const byWhere: ByWhere = (of, line) => {
    const lines: string[] = [];
    for (const w of [...new Set(of.map((x) => x.where))]) {
      const here = of.filter((x) => x.where === w);
      if (w && here.some((x) => x.piece !== w)) lines.push(`@ ${w}`);
      for (const x of here) lines.push(...line(x));
    }
    return lines;
  };
  return [...wholeText(fails, byWhere), ...partText(fails, byWhere)].join('\n');
}
