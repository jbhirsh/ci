// The measured list a person reads (ci#250): one numbered row for each finding, worst first, in
// plain words. A red `!` is a fix, a yellow `!` a deliberate difference (with its reason), a blue `i`
// a note that never fails (five text sizes, where the phone may want four), and one
// green check says how many things matched. The numbers are what the page's pictures show as
// markers, so row N and marker N are the same thing. The pixel measures stay in `measured`.

import type { Box, Finding, Item, Screen } from './types.ts';

export type Row = {
  n: number;
  mark: 'fix' | 'deliberate' | 'note' | 'matched';
  title: string;
  detail: string;
  /** where to point on the mock and on the build, in CSS pixels of each screenshot */
  mockAt?: Box;
  buildAt?: Box;
  rule?: string;
  item?: string;
};

const ORDER = { fix: 0, deliberate: 1, note: 2 } as const;

/** A finding's reason for a person: the author's reason, or the question the gate asks. */
function detailOf(f: Finding): string {
  if (f.severity === 'note') return 'A note: nothing fails.';
  return f.severity === 'deliberate' ? `Deliberate: ${f.reason}` : 'Exception? Why?';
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
    const it = byId(onMock ? mock : build, f.item);
    const theirs = onMock
      ? undefined
      : f.rule === 'matches-mock'
        ? byId(mock, f.other)
        : mock && it?.key
          ? mock.items.find((m) => m.key === it.key)
          : undefined;
    return {
      n: i + 1,
      mark: f.severity,
      title: onMock ? `In the mock: ${f.title}` : f.title,
      detail: detailOf(f),
      buildAt: onMock ? undefined : it?.box,
      mockAt: onMock ? it?.box : theirs?.box,
      rule: f.rule,
      item: f.item,
    };
  });
  // a note is a check that passed, so it still counts among the matched
  const passed = Math.max(0, checked - findings.filter((f) => f.severity !== 'note').length);
  out.push({
    n: out.length + 1,
    mark: 'matched',
    title: `${passed} other checks matched`,
    detail: 'Centring, sizes, edges, gaps, text sizes, tap areas and the screen edge.',
  });
  return out;
}

const MARK = { fix: '✗', deliberate: '!', note: 'i' } as const;
const AFTER = {
  fix: () => '\n    Exception? Why?',
  deliberate: (f: Finding) => `\n    deliberate: ${f.reason}`,
  note: () => '\n    a note: nothing fails',
} as const;

/** The findings as the lint prints them, with measured numbers, for a run's log. */
export function printed(findings: readonly Finding[], checked: number): string {
  if (findings.length === 0) return `layout lint: ${checked} checks, all pass`;
  const lines = findings.map(
    (f) =>
      `${MARK[f.severity]} ${f.rule}${f.side === 'mock' ? ' (mock)' : ''}: ${f.title}\n    ${f.measured}${AFTER[f.severity](f)}`,
  );
  const note = findings.some((f) => f.side === 'mock' && f.severity === 'fix')
    ? ['(mock) is a slip in the mock itself; it fails the pair like any other']
    : [];
  const flagged = findings.filter((f) => f.severity !== 'note').length;
  const notes = findings.length - flagged;
  const head =
    flagged === 0
      ? `layout lint: ${checked} checks, all pass, ${notes} ${notes === 1 ? 'note' : 'notes'}`
      : `layout lint: ${flagged} of ${checked} checks`;
  return [head, ...lines, ...note].join('\n');
}

/** Whether a run fails: any finding that is not a marked exception. */
export const failed = (findings: readonly Finding[]) => findings.some((f) => f.severity === 'fix');
