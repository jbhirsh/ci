// Judges a PR's mutation run against the Stryker config's `thresholds.break`.
//
// A changed test brings in the lines it caught on main (caught.ts). Those lines can also hold mutants
// that already survived there, which the PR didn't cause. In so few lines they alone could fail it.
// So Stryker runs with no break threshold, and this scores the rest. The config also gets limit.ts,
// which skips a run with too much to test.
//
// Usage (in the app's checkout, or APP_ROOT):
//
//     node verdict.ts config <out>   writes the PR run's Stryker config
//     node verdict.ts                exits 1 under the threshold, or without results

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { summary } from '../lib/actions.ts';
import { appRoot } from '../lib/app.ts';
import { isMain } from '../lib/entry.ts';
import { RESULTS, key, placed } from './caught.ts';
import { REPORTER } from './limit.ts';
import { allMutants, counts, parseReport, readText, relativeName } from './report.ts';
import { breakThreshold, readSettings, readStrykerConfig } from './settings.ts';
import type { LineRange, Mutant, Report, Scope } from './report.ts';
import { must } from '../lib/must.ts';

/** Where scope.ts writes what already survived on main. */
export const SURVIVED = 'reports/stryker-survived.json';

/** A mutant no test caught on main: its file, and its `key` at the PR's line. */
export type Survivor = { file: string; key: string };

const missed = ({ status }: Mutant) => status === 'Survived' || status === 'NoCoverage';

/**
 * What survived on main in the files `scope` names by lines. A mutant that touches a line the PR
 * `edited` is the PR's own. So is everything in a file mutated whole.
 */
export function survivorsIn(
  baseline: Report,
  scope: Scope,
  cwd: string,
  diff: (file: string, before: string) => string | null,
  edited: (file: string) => LineRange[] | null,
): Survivor[] {
  return Object.entries(baseline.files ?? {}).flatMap(([name, { source, mutants }]) => {
    const file = relativeName(name, cwd);
    if (!scope.get(file) || typeof source !== 'string') return [];
    const [changes, mine] = [diff(file, source), edited(file)];
    if (changes === null || mine === null) return [];
    return (mutants ?? []).filter(missed).flatMap((mutant) => {
      const lines = placed(mutant, changes);
      if (!lines || mine.some(([first, last]) => first <= lines[1] && last >= lines[0])) return [];
      return [{ file, key: key(mutant, lines[0]) }];
    });
  });
}

/** `results` without what survives as it did on main. */
export function withoutKnown(results: Report, survived: Survivor[], cwd: string): Report {
  const known = new Set(survived.map((s) => `${s.file} ${s.key}`));
  const files = Object.entries(results.files ?? {}).map(([name, file]) => {
    const kept = (m: Mutant) =>
      !missed(m) || !known.has(`${relativeName(name, cwd)} ${key(m, m.location?.start?.line)}`);
    return [name, { ...file, mutants: file.mutants?.filter(kept) }];
  });
  return { ...results, files: Object.fromEntries(files) as Report['files'] };
}

/** The list scope.ts wrote, empty without one. */
export function readSurvived(root: string) {
  return JSON.parse(readText(path.join(root, SURVIVED)) ?? '[]') as Survivor[];
}

/**
 * The command line. Returns the exit code.
 */
export function main([command, out]: string[], root: string = appRoot()) {
  const config = readStrykerConfig(readSettings(root), root);
  if (command === 'config') {
    mkdirSync(path.dirname(path.join(root, must(out))), { recursive: true });
    // Each list replaces Stryker's default, so the default stays where the app sets none.
    const list = (value: unknown, fallback: string[]) => (Array.isArray(value) ? (value as string[]) : fallback);
    const open = {
      ...config.raw,
      thresholds: { ...config.thresholds, break: null },
      plugins: [...list(config.raw.plugins, ['@stryker-mutator/*']), path.join(import.meta.dirname, 'limit.ts')],
      reporters: [...list(config.raw.reporters, ['clear-text', 'progress', 'html']), REPORTER],
    };
    writeFileSync(path.join(root, must(out)), `${JSON.stringify(open, null, 2)}\n`);
    return 0;
  }
  const needed = breakThreshold(config);
  if (needed === null) return 0;
  const results = parseReport(readText(path.join(root, RESULTS)));
  if (results === null) {
    console.error(`No readable mutation results at ${RESULTS}.`);
    return 1;
  }
  const all = allMutants(results);
  const judged = allMutants(withoutKnown(results, readSurvived(root), root));
  const { score } = counts(judged);
  const skipped = all.length - judged.length;
  const lines = [
    score === null
      ? 'No mutant to score.'
      : `Mutation score ${score.toFixed(2)}%: ${score < needed ? 'under' : 'at least'} the ${needed}% needed.`,
    ...(skipped > 0 ? [`Left out ${skipped} that no test caught on main either.`] : []),
  ];
  console.log(lines.join('\n'));
  summary(lines.join(' '));
  return score !== null && score < needed ? 1 : 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
