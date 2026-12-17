/**
 * The feature path's 13 steps, as the shared rules name them: "Step N · Name".
 *
 * The rules file (`CLAUDE.md`) is the one copy of the names. `parseSteps` reads them from it, so
 * a checklist, a hook's refusal and a test all quote the same words, and nothing else lists them.
 * Steps come back in number order: step 9, Code review, sits below step 10 in the file, because the
 * rules put it in "Before opening a PR".
 * `badReferences` finds each prose "step N" that no longer names a step that exists.
 */

export interface Step {
  n: number;
  name: string;
}

/** The names the plan fixed, in order. A rules edit that renames one fails the test. */
export const STEP_NAMES = [
  'Ticket',
  'Draft plan',
  'Mockups',
  'Plan review',
  'Review page',
  'Approval',
  'Plan comment',
  'Implement',
  'Code review',
  'Screens review',
  'Open PR',
  'Green',
  'Ready',
] as const;

const STEP = /\*\*Step (\d+) · ([^.,:*]+)/g;

export function parseSteps(rules: string): Step[] {
  return [...rules.matchAll(STEP)]
    .map((m) => ({ n: Number(m[1]), name: m[2].trim() }))
    .sort((a, b) => a.n - b.n);
}

/** Every lowercase "step N" in the prose (never the bold labels) that is not step 1 to the last. */
export function badReferences(rules: string, count: number): string[] {
  const prose = rules.replace(STEP, '');
  return [...prose.matchAll(/\b[Ss]tep (\d+)\b/g)]
    .filter((m) => Number(m[1]) < 1 || Number(m[1]) > count)
    .map((m) => m[0]);
}
