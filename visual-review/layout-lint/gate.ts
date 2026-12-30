// The gate a review page passes through (ci#250). `<dir>/gate.json` records current results, page
// id, feedback round and last publish round. It is a speed bump, not a lock: agents can edit
// results. So freshness is each state's hash, and findings are re-derived (result.ts).
//
// The generator refuses stale passes; the hook refuses skipped or repeat publishes. Nothing
// publishes while the owner comments. On Done, `round` records rule-bug, new-rule or no-rule per
// comment.

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { alike } from './rules.ts';
import { findingsFor, readResult } from './result.ts';
import type { LintResult } from './result.ts';
import type { Finding } from './types.ts';

/** What a review page is for: the mocks alone, the builds alone, or each mock against its build. */
export type Kind = 'mock' | 'build' | 'screens';
const OUTCOMES = ['rule-bug', 'new-rule', 'no-rule'] as const;
type Outcome = (typeof OUTCOMES)[number];

export type RoundComment = {
  state: string;
  text: string;
  outcome: Outcome;
  rule?: string;
  note?: string;
};
export type RoundNote = { n: number; threads: number; comments: RoundComment[] };

export type Gate = {
  page: string;
  kind: Kind;
  /** the round now open, from 1 */
  round: number;
  /** the round the page was last published in, 0 before the first publish */
  published: number;
  /** a state's pictures and result when last run */
  stamps: Record<string, string>;
  /** a mock whose source could not be found: why, so the page can say it was not checked */
  notChecked: Record<string, string>;
  rounds: RoundNote[];
  /** the review page's fingerprint when its own lint ran (page-lint.ts), and whether it was clean */
  pageStamp?: string;
  pageClean?: boolean;
};

const file = (dir: string) => path.join(dir, 'gate.json');

/** The gate in `dir`, or null when there is none or it is not one. */
export function readGate(dir: string): Gate | null {
  try {
    const g = JSON.parse(readFileSync(file(dir), 'utf8')) as Partial<Gate> | null;
    if (!g || typeof g.page !== 'string' || !Number.isInteger(g.round)) return null;
    if (!Number.isInteger(g.published) || !g.stamps || typeof g.stamps !== 'object') return null;
    if (!['mock', 'build', 'screens'].includes(g.kind as string) || !Array.isArray(g.rounds)) return null;
    return { ...g, notChecked: g.notChecked ?? {} } as Gate;
  } catch {
    return null;
  }
}

export const writeGate = (dir: string, g: Gate) => writeFileSync(file(dir), JSON.stringify(g, null, 1));

/** The gate in `dir`, made when there is none. */
export function gateOf(dir: string): Gate {
  return (
    readGate(dir) ?? {
      page: randomBytes(4).toString('hex'),
      kind: 'screens',
      round: 1,
      published: 0,
      stamps: {},
      notChecked: {},
      rounds: [],
    }
  );
}

/** A state's fingerprint: its result and the pictures that result names. */
function stampOf(dir: string, name: string): string {
  const resultFile = path.join(dir, `${name}-lint.json`);
  const r = readResult(resultFile);
  const h = createHash('sha256').update(readFileSync(resultFile));
  for (const f of [r.buildFile, r.mockFile]) if (f) h.update(readFileSync(path.join(dir, f)));
  return h.digest('hex').slice(0, 16);
}

const names = (dir: string) =>
  readdirSync(dir)
    .filter((f) => f.endsWith('-lint.json'))
    .map((f) => f.slice(0, -'-lint.json'.length))
    .sort();

/**
 * What one component looks like across a directory's built screens (the `alike` rule), by state.
 * Mocks are left out: their options (A to D) are meant to differ.
 */
export function alikeOf(dir: string): Map<string, Finding[]> {
  const rs = names(dir).map((n) => readResult(path.join(dir, `${n}-lint.json`)));
  return alike(new Map(rs.map((r) => [r.name, r.build])));
}

/**
 * Records every state's fingerprint, so later picture or result changes show stale. Run after
 * writing results.
 *
 * @param dir the results directory
 * @param only the states just run; the others keep their stamp, so one left behind stays stale
 */
export function stamp(dir: string, only?: string[]): Gate {
  const g = gateOf(dir);
  for (const n of only ?? names(dir)) g.stamps[n] = stampOf(dir, n);
  writeGate(dir, g);
  return g;
}

type Open = ReturnType<typeof findingsFor>;

/** What is left open of one side of a screen's findings. */
const countOf = (open: Open, pick: (side: string, rule: string) => boolean) =>
  open.filter((f) => pick(f.side ?? 'build', f.rule)).length;

/** What a screen held to a mock still lacks: the mock, main beside it, or a clean mock. */
function mockProblems(n: string, r: LintResult, { open, mocked }: { open: Open; mocked: boolean }): string[] {
  const out: string[] = [];
  if (!mocked) out.push(`${n}: no mock was measured and none is marked not checked`);
  if (!r.mock) return out;
  if (!r.main)
    out.push(
      `${n}: main was not captured, so the mock was not held to it outside the feature: use run with "main" set`,
    );
  const m = countOf(open, (side) => side === 'mock');
  if (m) out.push(`${n}: ${m} unresolved in the mock`);
  return out;
}

/** What is left drifting from the mock, once drift has been measured. */
function driftProblems(n: string, r: LintResult, open: Open): string[] {
  const out: string[] = [];
  if (r.drift !== true) out.push(`${n}: drift (missing and extra items) wasn't measured: use run`);
  const d = countOf(open, (side, rule) => side === 'build' && rule === 'matches-mock');
  if (d) out.push(`${n}: ${d} unresolved drift from the mock`);
  return out;
}

/** One screen's problems for a gate of this kind. */
function screenProblems(n: string, r: LintResult, { g, kind, open }: { g: Gate; kind: Kind; open: Open }): string[] {
  const out: string[] = [];
  if (kind !== 'build') out.push(...mockProblems(n, r, { open, mocked: !!r.mock || !!g.notChecked[n] }));
  if (kind !== 'mock') {
    const b = countOf(open, (side, rule) => side === 'build' && rule !== 'matches-mock');
    if (b) out.push(`${n}: ${b} unresolved in the build`);
  }
  if (kind === 'screens' && r.mock) out.push(...driftProblems(n, r, open));
  return out;
}

/**
 * Why this page can't be written or published yet: stale states, unresolved findings, unrun passes.
 * Empty when it can.
 *
 * @param dir results directory
 * @param g its gate
 * @param kind the page's purpose
 * @param withOpen count open findings; false: only stale, never run, no mock
 */
export function problems(dir: string, g: Gate, kind: Kind, withOpen = true): string[] {
  const out: string[] = [];
  const all = names(dir);
  if (all.length === 0) return [`${dir} has no *-lint.json: run the lint first`];
  let unreadable = false;
  for (const n of all) {
    let r: LintResult;
    try {
      r = readResult(path.join(dir, `${n}-lint.json`));
      if (g.stamps[n] !== stampOf(dir, n)) out.push(`${n}: changed since it was last run, run it again`);
    } catch (e) {
      out.push(`${n}: ${(e as Error).message}`);
      unreadable = true;
      continue;
    }
    const open = withOpen ? findingsFor(r).filter((f) => f.severity === 'fix') : [];
    out.push(...screenProblems(n, r, { g, kind, open }));
  }
  // alikeOf reads every result again: with one unreadable it would throw and lose the messages above.
  return [...out, ...(withOpen && !unreadable ? unalikeProblems(dir, kind) : [])];
}

/** Screens left unlike the same thing on the others. */
function unalikeProblems(dir: string, kind: Kind): string[] {
  if (kind === 'mock') return [];
  return [...alikeOf(dir)].flatMap(([n, fs]) => {
    const open = fs.filter((f) => f.severity === 'fix').length;
    return open ? [`${n}: ${open} unlike the same thing on the other screens`] : [];
  });
}

/** The round a state is in: one more than the rounds in which a comment was about it. */
export const stateRound = (g: Gate, state: string) =>
  1 + g.rounds.filter((r) => r.comments.some((c) => c.state === state)).length;

/**
 * Closes the round on the owner's Done: each comment is classified, and a new round allows one
 * publish.
 *
 * @param dir results directory
 * @param comments one per owner comment in the round
 * @param threads the page's comment thread count, so none are omitted
 */
export function startRound(dir: string, comments: RoundComment[], threads: number): Gate {
  const g = readGate(dir);
  if (!g) throw new Error(`${dir} has no gate.json: generate the page first`);
  if (!Array.isArray(comments) || comments.length < threads)
    throw new Error(
      `the page has ${threads} comment threads and the list has ${Array.isArray(comments) ? comments.length : 0}: classify every one`,
    );
  const states = new Set(names(dir));
  (comments as (RoundComment | null)[]).forEach((c, i) => {
    const at = `comment ${i + 1}`;
    if (!c || typeof c.text !== 'string' || !c.text.trim()) throw new Error(`${at}: needs its text`);
    if (!states.has(c.state)) throw new Error(`${at}: "${c.state}" is not a state of this page`);
    if (!OUTCOMES.includes(c.outcome)) throw new Error(`${at}: outcome is one of ${OUTCOMES.join(', ')}`);
    if (c.outcome === 'new-rule' && !c.rule?.trim())
      throw new Error(`${at}: a new-rule comment says what the rule would measure`);
    if (c.outcome !== 'new-rule' && !c.note?.trim())
      throw new Error(`${at}: say in a note which rule should have caught it, or why none can`);
  });
  g.rounds.push({ n: g.round, threads, comments });
  g.round += 1;
  writeGate(dir, g);
  return g;
}

/** Marks the page published in the open round. */
export function markPublished(dir: string, g: Gate) {
  writeGate(dir, { ...g, published: g.round });
}

export const hasGate = (dir: string) => existsSync(file(dir));
