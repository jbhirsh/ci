// What a PR's changed tests caught on main. main's incremental results name each mutant's killer.
// Those are the mutants a weakened or deleted test can let through. scope.ts mutates
// their lines. After the run, this lists any that no test catches now:
//
//     node caught.ts
//
// Run in the app's checkout, or APP_ROOT. It reads scope.ts's list and Stryker's incremental results,
// and only warns: verdict.ts judges the run.

import path from 'node:path';
import { appRoot } from '../lib/app.ts';
import { summary } from '../lib/actions.ts';
import { parseReport, readText, relativeName } from './report.ts';
import type { LineRange, Mutant, Report } from './report.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

/** Where the action puts main's results, and where scope.ts writes what to look for. */
export const BASELINE = 'reports/stryker-baseline.json';
export const EXPECTED = 'reports/stryker-caught.json';
export const RESULTS = 'reports/stryker-incremental.json';

/**
 * The most mutants one run takes from main's results in files other than the tests' own. They take
 * about an hour on 4 cores. A widely shared helper reaches most of an app's, which would outrun every job's limit.
 */
export const MOST_CAUGHT = 3000;

/** `all`, or `most` of them spread evenly through it. */
export function sampled<T>(all: T[], most = MOST_CAUGHT) {
  if (all.length <= most) return all;
  return Array.from({ length: most }, (_, i) => must(all[Math.floor((i * all.length) / most)]));
}

/** A mutant a changed test caught on main, and its `lines` in the PR's copy of `file`. */
export type Caught = { file: string; lines: LineRange; mutant: Mutant };

/** The ids `report` gives the tests in `files`. */
export function testIds(report: Report, files: ReadonlySet<string>, cwd: string) {
  return new Set(
    Object.entries(report.testFiles ?? {})
      .filter(([name]) => files.has(relativeName(name, cwd)))
      .flatMap(([, file]) => (file.tests ?? []).map((test) => test.id)),
  );
}

/**
 * Whether a test among `ids` is the one that caught `mutant`. A timeout names no test, so there every
 * test that covers it has to be among them.
 */
export function killedByAny(mutant: Mutant, ids: ReadonlySet<string>) {
  if (mutant.status === 'Timeout')
    return Boolean(mutant.coveredBy?.length) && must(mutant.coveredBy).every((id) => ids.has(id));
  return mutant.status === 'Killed' && Boolean(mutant.killedBy?.some((id) => ids.has(id)));
}

/**
 * Where line `line` of the old text is in the new one, from a `git diff -U0` of the two. Null when
 * the diff changed or removed it.
 */
export function movedLine(diff: string, line: number): number | null {
  let shift = 0;
  for (const [, start, count, added] of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm)) {
    const first = Number(start);
    const removed = count === undefined ? 1 : Number(count);
    const inserted = added === undefined ? 1 : Number(added);
    // a pure insertion's old side names the line it follows
    if (removed === 0 ? line <= first : line < first) break;
    // past the break, a pure insertion's line is beyond `first`, so this is false for one
    if (line < first + removed) return null;
    shift += inserted - removed;
  }
  return line + shift;
}

/** `mutant`'s lines after `diff`, or null when either end has no place there. */
export function placed({ location }: Mutant, diff: string): LineRange | null {
  const [first, last] = [location?.start?.line, location?.end?.line].map((line) =>
    line ? movedLine(diff, line) : null,
  );
  return first === null || last === null ? null : [must(first), must(last)];
}

/**
 * The mutants the tests in `ids` caught in `baseline`, at the PR's lines. A static one
 * runs every test, so a few would outlast the job. So only those in `own`, the tests' subjects, count.
 */
export function caughtBy(
  baseline: Report,
  ids: ReadonlySet<string>,
  cwd: string,
  diff: (file: string, before: string) => string | null,
  own: ReadonlySet<string> = new Set(),
): Caught[] {
  return Object.entries(baseline.files ?? {}).flatMap(([name, result]) => {
    const file = relativeName(name, cwd);
    const mutants = (result.mutants ?? []).filter((m) => killedByAny(m, ids));
    if (mutants.length === 0 || typeof result.source !== 'string') return [];
    const changes = diff(file, result.source);
    if (changes === null) return [];
    return mutants.flatMap((mutant) => {
      if (mutant.static && !own.has(file)) return [];
      const lines = placed(mutant, changes);
      return lines ? [{ file, lines, mutant }] : [];
    });
  });
}

/** `ranges` sorted, with those that overlap or touch joined. */
export function joined(ranges: LineRange[]): LineRange[] {
  const out: LineRange[] = [];
  for (const [first, last] of ranges.toSorted((a, b) => a[0] - b[0])) {
    const open = out.at(-1);
    if (open && first <= open[1] + 1) open[1] = Math.max(open[1], last);
    else out.push([first, last]);
  }
  return out;
}

/** A mutant by what it changes and its columns. Its line moved with the PR, so it is given. */
export function key({ mutatorName, replacement, location }: Mutant, line: number | undefined) {
  return JSON.stringify([mutatorName, replacement, line, location?.start?.column, location?.end?.column]);
}

/** Those of `expected` that `results` shows surviving or uncovered. */
export function lost(expected: Caught[], results: Report, cwd: string): Caught[] {
  const missed = new Map(
    Object.entries(results.files ?? {}).map(([name, result]) => [
      relativeName(name, cwd),
      new Set(
        (result.mutants ?? [])
          .filter((m) => m.status === 'Survived' || m.status === 'NoCoverage')
          .map((m) => key(m, m.location?.start?.line)),
      ),
    ]),
  );
  return expected.filter(({ file, lines, mutant }) => missed.get(file)?.has(key(mutant, lines[0])));
}

/**
 * The command line: warns of each mutant caught on main and missed now. Returns 0.
 */
export function main(root: string = appRoot()) {
  const expected = JSON.parse(readText(path.join(root, EXPECTED)) ?? '[]') as Caught[];
  const results = parseReport(readText(path.join(root, RESULTS)));
  if (expected.length === 0 || results === null) return 0;
  const gone = lost(expected, results, root);
  const said = `${gone.length} of ${expected.length} mutants the changed tests caught on main are caught by no test now.`;
  console.log(said);
  for (const { file, lines, mutant } of gone) {
    console.log(
      `::warning file=${file},line=${lines[0]}::A changed test caught this on main, and no test does now (${String(mutant.mutatorName)}).`,
    );
  }
  summary(said);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main();
