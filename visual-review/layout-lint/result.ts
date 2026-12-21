// What a lint run writes to `<state>-lint.json` (ci#250), and how it is read back: by the review
// page's generator and by mock-check, which fails a pair on a finding that is not a marked
// exception. The file comes from a run, but an agent may have edited it, so its shape is checked
// here, and what it says about severity is never trusted: findings are derived again from the
// measured screens, where only a `data-lint-ok` mark makes one deliberate. That is not
// tamper-proof: the screens are in the same file, so whoever can edit it can edit a mark in (a
// reason is required, and an item's shape is checked). Only a run against the real pages, which
// the review page's own pictures show, ties a result to the build.

import { readFileSync } from 'node:fs';
import { findingsOf } from './rules.ts';
import type { Finding, Item, Screen, Stress } from './types.ts';

export type LintResult = {
  name: string;
  /** what the run found, for a person reading the file: the findings used are derived again */
  findings: Finding[];
  checked: number;
  scale?: number[];
  build: Screen;
  mock?: Screen;
  /** main's own screen in the same state: what the mock is held to outside the feature */
  main?: Screen;
  buildFile: string;
  mockFile?: string;
  /** a `run` result: items missing from or extra in the build count as drift too (off in older results) */
  drift?: boolean;
  /** the state measured again under each harder condition (text at 200%, 320px wide, text spacing) */
  stress?: Stress[];
};

const finite = (n: unknown) => Number.isFinite(n);
const boxOk = (b: unknown) => {
  const v = b as Record<string, unknown> | null;
  return !!v && ['x', 'y', 'w', 'h'].every((k) => finite(v[k]));
};
const KINDS = ['text', 'icon', 'control', 'image', 'box'];
// an item whose shape is off could hide a finding (a kind that is no control, a tap that is a string,
// an `ok` with no reason): each is refused by name
const itemOk = (i: unknown) => {
  const v = i as Partial<Item> | null;
  if (!v || typeof v.id !== 'string' || typeof v.label !== 'string') return false;
  if (!KINDS.includes(v.kind as string) || !boxOk(v.box)) return false;
  if (v.ink != null && !boxOk(v.ink)) return false;
  if (v.tap !== undefined && !boxOk(v.tap)) return false;
  if (v.ok !== undefined) {
    const ok = v.ok as unknown;
    if (!Array.isArray(ok)) return false;
    if (
      !ok.every(
        (o) =>
          typeof o?.rule === 'string' &&
          /[A-Za-z]{3}/.test(typeof o?.reason === 'string' ? o.reason : ''),
      )
    )
      return false;
  }
  return true;
};
const screenOk = (s: unknown) => {
  const v = s as Partial<Screen> | null;
  return (
    !!v && finite(v.width) && finite(v.height) && Array.isArray(v.items) && v.items.every(itemOk)
  );
};
const fileOk = (f: unknown) => typeof f === 'string' && /^[\w.-]+$/.test(f) && !f.startsWith('.');

/**
 * Reads a result file, naming what is wrong with it.
 *
 * @param file the `<state>-lint.json` a run wrote
 */
export function readResult(file: string): LintResult {
  const v = JSON.parse(readFileSync(file, 'utf8')) as Partial<LintResult> | null;
  const bad = (what: string) =>
    new Error(`${file} is not a layout lint result (${what}): run the lint to write one`);
  if (!v || typeof v.name !== 'string' || !/^[\w-]+$/.test(v.name)) throw bad('name');
  if (
    !screenOk(v.build) ||
    (v.mock !== undefined && !screenOk(v.mock)) ||
    (v.main !== undefined && !screenOk(v.main))
  )
    throw bad('screen');
  if (!fileOk(v.buildFile) || (v.mockFile !== undefined && !fileOk(v.mockFile)))
    throw bad('picture');
  if (v.drift !== undefined && typeof v.drift !== 'boolean') throw bad('drift');
  if (
    v.stress !== undefined &&
    !(
      Array.isArray(v.stress) &&
      v.stress.every(
        (s) =>
          typeof s?.condition === 'string' &&
          screenOk(s.build) &&
          (s.mock === undefined || screenOk(s.mock)) &&
          (s.before === undefined || screenOk(s.before)),
      )
    )
  )
    throw bad('stress');
  if (v.scale !== undefined && !(Array.isArray(v.scale) && v.scale.every(finite)))
    throw bad('scale');
  return {
    ...v,
    findings: [],
    checked: finite(v.checked) ? (v.checked as number) : 0,
  } as LintResult;
}

/** The result's findings, derived from its screens. */
export const findingsFor = (r: LintResult): Finding[] =>
  findingsOf(r.build, r.mock, r.scale, r.drift === true, r.main, r.stress);
