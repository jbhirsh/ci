// The gate a review page passes through (ci#250): `<dir>/gate.json` says which state results are
// current, which page this is, which feedback round it is in and which round it was last
// published in. The page generator refuses to write a page whose passes are stale or unresolved,
// and the Artifact hook (gate-hook.ts) refuses to publish a page that skipped it or a second time
// in a round. It is a speed bump, not a lock: a result is a file an agent can edit, so freshness
// is the hash of each state's pictures and result, and findings are always derived again from the
// measured screens (result.ts), never read from here.
//
// Rounds: while the owner comments, nothing changes and nothing is published. When she presses
// Done, `round` records what each comment says about the rules (rule-bug, new-rule, no-rule) and
// opens the next round; the agent fixes everything, re-runs, and publishes once.

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { alike } from './rules.ts';
import { findingsFor, readResult } from './result.ts';
import type { Finding } from './types.ts';

/** What a review page is for: the mocks alone, the builds alone, or each mock against its build. */
export type Kind = 'mock' | 'build' | 'screens';
export const OUTCOMES = ['rule-bug', 'new-rule', 'no-rule'] as const;
export type Outcome = (typeof OUTCOMES)[number];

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
    if (!['mock', 'build', 'screens'].includes(g.kind as string) || !Array.isArray(g.rounds))
      return null;
    return { ...g, notChecked: g.notChecked ?? {} } as Gate;
  } catch {
    return null;
  }
}

export const writeGate = (dir: string, g: Gate) =>
  writeFileSync(file(dir), JSON.stringify(g, null, 1));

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
export function stampOf(dir: string, name: string): string {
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
 * What the same component looks like across the built screens of a directory (the `alike` rule),
 * findings by state. Mocks are left out: a page of mocks holds alternatives (options A to D), which
 * are meant to look different from each other.
 */
export function alikeOf(dir: string): Map<string, Finding[]> {
  const rs = names(dir).map((n) => readResult(path.join(dir, `${n}-lint.json`)));
  return alike(new Map(rs.map((r) => [r.name, r.build])));
}

/**
 * Records every state's current fingerprint, so a later change to a picture or a result shows as
 * stale. Run after a run writes results.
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

/**
 * Why a page of this kind can't be written or published yet: stale states, unresolved findings,
 * a pass that was never run. Empty when it can.
 *
 * @param dir the results directory
 * @param g its gate
 * @param kind what the page is for
 * @param withOpen count open findings too; false leaves only what makes results untrustworthy
 *   (stale, never run, no mock)
 */
export function problems(dir: string, g: Gate, kind: Kind, withOpen = true): string[] {
  const out: string[] = [];
  const all = names(dir);
  if (all.length === 0) return [`${dir} has no *-lint.json: run the lint first`];
  let unreadable = false;
  for (const n of all) {
    let r;
    try {
      r = readResult(path.join(dir, `${n}-lint.json`));
      if (g.stamps[n] !== stampOf(dir, n))
        out.push(`${n}: changed since it was last run, run it again`);
    } catch (e) {
      out.push(`${n}: ${(e as Error).message}`);
      unreadable = true;
      continue;
    }
    const open = withOpen ? findingsFor(r).filter((f) => f.severity === 'fix') : [];
    const mocked = !!r.mock || !!g.notChecked[n];
    const count = (pick: (side: string, rule: string) => boolean) =>
      open.filter((f) => pick(f.side ?? 'build', f.rule)).length;
    if (kind !== 'build' && !mocked)
      out.push(`${n}: no mock was measured and none is marked not checked`);
    if (kind !== 'build' && r.mock && !r.main)
      out.push(
        `${n}: main was not captured, so the mock was not held to it outside the feature: use run with "main" set`,
      );
    if (kind !== 'build' && r.mock) {
      const m = count((side) => side === 'mock');
      if (m) out.push(`${n}: ${m} unresolved in the mock`);
    }
    if (kind !== 'mock') {
      const b = count((side, rule) => side === 'build' && rule !== 'matches-mock');
      if (b) out.push(`${n}: ${b} unresolved in the build`);
    }
    if (kind === 'screens' && r.mock) {
      if (r.drift !== true)
        out.push(`${n}: drift (missing and extra items) wasn't measured: use run`);
      const d = count((side, rule) => side === 'build' && rule === 'matches-mock');
      if (d) out.push(`${n}: ${d} unresolved drift from the mock`);
    }
  }
  // alikeOf reads every result again: with one unreadable it would throw and lose the messages above.
  for (const [n, fs] of withOpen && !unreadable ? alikeOf(dir) : []) {
    const open = fs.filter((f) => f.severity === 'fix').length;
    if (open && kind !== 'mock')
      out.push(`${n}: ${open} unlike the same thing on the other screens`);
  }
  return out;
}

/** The round a state is in: one more than the rounds in which a comment was about it. */
export const stateRound = (g: Gate, state: string) =>
  1 + g.rounds.filter((r) => r.comments.some((c) => c.state === state)).length;

/**
 * Closes the open round when the owner presses Done: every comment is classified, and the next
 * round opens, which is what allows the page to be published once more.
 *
 * @param dir the results directory
 * @param comments one entry for each of the owner's comments in the round
 * @param threads how many comment threads the page has, so none can be left out
 */
export function startRound(dir: string, comments: RoundComment[], threads: number): Gate {
  const g = readGate(dir);
  if (!g) throw new Error(`${dir} has no gate.json: generate the page first`);
  if (!Array.isArray(comments) || comments.length < threads)
    throw new Error(
      `the page has ${threads} comment threads and the list has ${Array.isArray(comments) ? comments.length : 0}: classify every one`,
    );
  const states = new Set(names(dir));
  comments.forEach((c, i) => {
    const at = `comment ${i + 1}`;
    if (!c || typeof c.text !== 'string' || !c.text.trim())
      throw new Error(`${at}: needs its text`);
    if (!states.has(c.state)) throw new Error(`${at}: "${c.state}" is not a state of this page`);
    if (!OUTCOMES.includes(c.outcome))
      throw new Error(`${at}: outcome is one of ${OUTCOMES.join(', ')}`);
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
