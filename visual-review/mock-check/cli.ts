// Checks finished screens against their approved mockups (ci#243), from the ci clone:
//
//   node <ci clone>/visual-review/mock-check/cli.ts pairs.json [out dir]
//
// `pairs.json` lists every approved state, with mock, build and checklist paths relative to it:
//
//   { "states": ["normal", "empty"],
//     "pairs": [{ "state": "normal", "mock": "normal-mock.png", "build": "normal-build.png",
//                 "checklist": "normal.json", "lint": "normal-lint.json", "reviewer": "normal-reviewer.json" }] }
//
// The page embeds this output as is.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { align } from './align.ts';
import { crossCheck, entriesOf, failures } from './check.ts';
import { findingsFor, readResult } from '../layout-lint/result.ts';
import type { Pixels } from '../../lib/pixels.ts';

export type Result = {
  ok: boolean;
  hash: string;
  pairs: { state: string; failures: string[]; deviations: string[] }[];
  missing: string[];
};

const text = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as unknown;

/**
 * What a pairs file holds, as an agent wrote it. Copy `states` from the Plan comment's pictures; an
 * unpaired state fails. `reviewer` is the independent agent's list, so only its run prints a hash.
 */
type Spec = { states?: unknown; pairs?: unknown };
type Pair = {
  state: string;
  mock: string;
  build: string;
  checklist: string;
  /** the layout lint's `<state>-lint.json` (visual-review/layout-lint, ci#250) */
  lint: string;
  reviewer?: string;
};

/** The pairs file's pairs, checked: its edge is the one place untrusted names enter. */
function pairsOf(spec: Spec, file: string): { states: string[]; pairs: Pair[] } {
  const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string');
  if (!strings(spec.states) || (spec.states as string[]).length === 0) {
    throw new Error(`${file}: "states" must list every state of the plan's mockups`);
  }
  const states = spec.states as string[];
  if (!Array.isArray(spec.pairs) || spec.pairs.length === 0) {
    throw new Error(`${file}: "pairs" must list at least one state`);
  }
  const seen = new Set<string>();
  const pairs = spec.pairs.map((raw: unknown) => {
    const p = raw as Partial<Record<keyof Pair, unknown>> | null;
    for (const k of ['state', 'mock', 'build', 'checklist', 'lint'] as const) {
      if (typeof p?.[k] !== 'string') throw new Error(`${file}: every pair needs "${k}"`);
    }
    // every key above is a string, so p is an object
    const named = p as Partial<Record<keyof Pair, unknown>>;
    if (named.reviewer !== undefined && typeof named.reviewer !== 'string') {
      throw new Error(`${file}: "reviewer" is a file name`);
    }
    const state = named.state as string;
    if (!/^[\w-]+$/.test(state)) throw new Error(`${file}: state "${state}" is letters, digits, - and _`);
    if (seen.has(state)) throw new Error(`${file}: state "${state}" is listed twice`);
    if (!states.includes(state)) throw new Error(`${file}: state "${state}" is not in "states"`);
    seen.add(state);
    return p as Pair;
  });
  return { states, pairs };
}

/**
 * Runs the check over a pairs file. `out` also gets `result.json`; it defaults to beside
 * pairs.json.
 *
 * @param file the pairs file
 * @param out where the diff sheets go
 */
export function run(file: string, out: string, pixels: Pixels): Result {
  const { states, pairs: listed } = pairsOf(text(file) as Spec, file);
  const dir = path.dirname(file);
  const at = (name: string) => path.resolve(dir, name);
  // Length-prefixed, so no two different inputs hash the same by sliding a byte across a join.
  const hash = createHash('sha256');
  const add = (data: string | Buffer) => hash.update(`${Buffer.byteLength(data)}:`).update(data);
  states.forEach(add);
  mkdirSync(out, { recursive: true });
  const pairs = listed.map((p) => {
    const mock = readFileSync(at(p.mock));
    const build = readFileSync(at(p.build));
    const aligned = align(pixels.read(mock), pixels.read(build), pixels);
    const authorText = readFileSync(at(p.checklist), 'utf8');
    const author = entriesOf(JSON.parse(authorText), `${p.state} checklist`);
    const found = failures(aligned, author);
    add(mock);
    add(build);
    add(authorText);
    // the layout lint: findings are re-derived from the screens (file severity is never trusted),
    // and unmarked ones fail the pair
    const lintText = readFileSync(at(p.lint), 'utf8');
    const lintResult = readResult(at(p.lint));
    add(lintText);
    if (lintResult.name !== p.state) {
      found.push(`the lint result is for "${lintResult.name}", not "${p.state}": run the lint for this state`);
    }
    if (!lintResult.mock) {
      found.push('the lint ran without --mock, so it never held the build to the mock: run it again with the mock');
    }
    for (const f of findingsFor(lintResult)) {
      if (f.severity === 'fix') {
        found.push(`layout lint: ${f.title} (${f.rule}): fix it, or mark it data-lint-ok="${f.rule}: reason"`);
      }
    }
    if (p.reviewer) {
      const reviewerText = readFileSync(at(p.reviewer), 'utf8');
      const reviewer = entriesOf(JSON.parse(reviewerText), `${p.state} reviewer's checklist`);
      add(reviewerText);
      found.push(
        ...failures(aligned, reviewer).map((f) => `reviewer's checklist: ${f}`),
        ...crossCheck(author, reviewer),
      );
    } else {
      found.push(
        "no reviewer's checklist: the independent review agent adds its own to this pair and runs the tool again",
      );
    }
    writeFileSync(path.join(out, `${p.state}-compare.png`), pixels.write(aligned.sheet));
    const deviations = author
      .filter((e) => e.status !== 'match')
      .map((e) => `${e.name} (${e.status}, y ${e.y}-${e.y + e.h}): ${e.reason ?? ''}`);
    return { state: p.state, failures: found, deviations };
  });
  const have = new Set(pairs.map((p) => p.state));
  const missing = states.filter((s) => !have.has(s));
  const ok = missing.length === 0 && pairs.every((p) => p.failures.length === 0);
  // Only a passing run has a hash to show. Its `compare <hash>` is cited beside the review link;
  // nothing checks it, as `Visual changes` waits for the owner's tick.
  const result = { ok, hash: ok ? hash.digest('hex').slice(0, 12) : '', pairs, missing };
  writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 2));
  return result;
}

/** The report the agent and the review page show, as it is. */
export function report(result: Result) {
  const lines: string[] = [];
  for (const state of result.missing) lines.push(`FAIL ${state}: no mock-and-build pair for this state`);
  for (const p of result.pairs) {
    for (const f of p.failures) lines.push(`FAIL ${p.state}: ${f}`);
    for (const d of p.deviations) lines.push(`deviation ${p.state}: ${d}`);
  }
  lines.push(result.ok ? `PASS compare ${result.hash}` : 'FAILED: fix the above, then run it again');
  return lines.join('\n');
}

// realpath: import.meta.url is the real path, argv[1] keeps a symlink the script was started through.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [file, out] = process.argv.slice(2);
  if (!file) {
    console.error('usage: node visual-review/mock-check/cli.ts pairs.json [out dir]');
    process.exit(2);
  }
  let code: number;
  try {
    const { PIXELS } = await import('../../lib/pixels.ts');
    const result = run(file, out ?? path.join(path.dirname(file), 'compare'), PIXELS);
    console.log(report(result));
    code = result.ok ? 0 : 1;
  } catch (error) {
    const e = error as NodeJS.ErrnoException;
    console.error(
      e.code === 'ERR_MODULE_NOT_FOUND' || e.code === 'MODULE_NOT_FOUND'
        ? 'a dependency is missing: run `npm ci` in the ci clone, then try again'
        : e.message,
    );
    code = 2;
  }
  process.exit(code);
}
