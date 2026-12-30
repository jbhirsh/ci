/**
 * The feature path's 13 steps, "Step N · Name". `parseSteps` reads the names from the rules files (`FEATURES.md` and `CLAUDE.md`),
 * so checklists and refusals quote its words.
 */

import { must } from '../lib/must.ts';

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

// Returns steps in number order: step 9 is in CLAUDE.md, which is read after step 10's FEATURES.md.
export function parseSteps(rules: string): Step[] {
  return [...rules.matchAll(STEP)].map((m) => ({ n: Number(m[1]), name: must(m[2]).trim() })).sort((a, b) => a.n - b.n);
}

/** Every lowercase "step N" in the prose (never the bold labels) that is not step 1 to the last. */
export function badReferences(rules: string, count: number): string[] {
  const prose = rules.replace(STEP, '');
  return [...prose.matchAll(/\b[Ss]tep (\d+)\b/g)]
    .filter((m) => Number(m[1]) < 1 || Number(m[1]) > count)
    .map((m) => m[0]);
}
