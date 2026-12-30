// The weekly mutation sweep, sharded into parallel jobs (mutation-sweep.yml): one job outgrew its
// limit, saving nothing. `plan` splits the files and each shard uploads its results. `merge` judges
// the whole and writes main's baseline.
//
// Usage (in the app's checkout, or APP_ROOT):
//
//     node sweep.ts plan [results]
//       Splits into `sweep.shards` shards, weighed by readable [results] (main's last
//       incremental file). Prints the split. Writes outputs `matrix` (files comma-joined as
//       `mutate`) and `count`, plus a summary table.
//     node sweep.ts config <out>
//       Writes the config to <out> without break threshold: only merge judges. Applies any
//       `sweep.ignoreStatic`.
//     node sweep.ts merge <dir> <count> <out>
//       Merges each <dir> shard's stryker-incremental.json into <out>, only if all <count>
//       reported. Writes output `complete` and a summary verdict. Exits 1 if incomplete, empty
//       or failing.

import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setOutput, summary } from '../lib/actions.ts';
import { appRoot } from '../lib/app.ts';
import { judge } from './gate.ts';
import { allMutants, counts, parseReport, readText, relativeName } from './report.ts';
import { gitIn, inMutateScope } from './scope.ts';
import { breakThreshold, readSettings, readStrykerConfig } from './settings.ts';
import type { Counts, Mutant, Report, Test } from './report.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

export type Shard = { files: string[]; weight: number };

/**
 * Whether a static-testing run reruns the whole suite: static, and not otherwise ignored.
 */
export function runsSuite(mutant: Mutant) {
  if (mutant.static !== true) return false;
  return mutant.status !== 'Ignored' || String(mutant.statusReason).startsWith('Static mutant');
}

/**
 * What testing one mutant took: one run, plus each test covering it. Given
 * `suite`, the count of tests that load its file, a static mutant runs that many.
 */
export function mutantWeight(mutant: Mutant, suite: number | null = null) {
  // A mutant costs about its covering tests (sift's SiftContext.tsx: ~100 each, quarter-sweep).
  // With `suite`, mutants ignored only as static count: main's PR-style baseline skips them.
  if (suite !== null && runsSuite(mutant)) return 1 + suite;
  return mutant.status === 'Ignored' ? 0 : 1 + (mutant.coveredBy?.length ?? 0);
}

/**
 * Each file's weight in a set of results, by cwd-relative name. With `testsStatic`, its static
 * mutants weigh the tests that load the file.
 */
export function reportWeights(report: Report, cwd: string, testsStatic = false): Map<string, number> {
  const weights: Map<string, number> = new Map();
  for (const [name, file] of Object.entries(report.files ?? {})) {
    const suite = testsStatic ? relatedTests(file.mutants ?? []) : null;
    const weight = (file.mutants ?? []).reduce((sum, m) => sum + mutantWeight(m, suite), 0);
    weights.set(relativeName(name, cwd), weight);
  }
  return weights;
}

/**
 * How many tests run for one static mutant of a file. These are the tests covering any of its other
 * mutants, which load the file (Stryker's `vitest.related`).
 */
export function relatedTests(mutants: Mutant[]) {
  return new Set(mutants.flatMap((m) => (m.static === true ? [] : (m.coveredBy ?? [])))).size;
}

/**
 * Each file's weight: `known`'s, else lines times known weight per line (default 1).
 */
export function fileWeights(
  files: string[],
  lines: (file: string) => number,
  known: Map<string, number>,
): Map<string, number> {
  let weight = 0;
  let knownLines = 0;
  for (const file of files) {
    const w = known.get(file);
    if (w === undefined) continue;
    weight += w;
    knownLines += lines(file);
  }
  const perLine = knownLines > 0 ? weight / knownLines : 1;
  return new Map(files.map((file) => [file, known.get(file) ?? Math.round(lines(file) * perLine)]));
}

/**
 * The files in at most `count` shards of near-equal weight (never an empty
 * one), each shard's files in path order.
 */
export function splitShards(weights: Map<string, number>, count: number): Shard[] {
  // Each file goes whole to one shard: a mutant spanning two line ranges would belong to neither.
  // Biggest first to the lightest shard, ties to the lower shard and path order, so the split is
  // repeatable.
  const weightOf = (file: string) => weights.get(file) ?? 0;
  const order = [...weights.keys()].sort((a, b) => weightOf(b) - weightOf(a) || (a < b ? -1 : 1));
  const shards: Shard[] = Array.from({ length: Math.min(count, order.length) }, () => ({
    files: [],
    weight: 0,
  }));
  for (const file of order) {
    let lightest = 0;
    for (let i = 1; i < shards.length; i++) {
      if (must(shards[i]).weight < must(shards[lightest]).weight) lightest = i;
    }
    must(shards[lightest]).files.push(file);
    must(shards[lightest]).weight += weightOf(file);
  }
  for (const shard of shards) shard.files.sort();
  return shards;
}

/**
 * The split for the tracked files, the `mutate` globs and the last results.
 */
export function plan({
  tracked,
  mutate,
  results,
  lines,
  count,
  cwd,
  testsStatic = false,
}: {
  tracked: string[];
  mutate: string[];
  results: Report | null;
  lines: (file: string) => number;
  count: number;
  cwd: string;
  testsStatic?: boolean;
}) {
  // scope.ts's matching, so the sweep and PR runs can't drift.
  const files = tracked.filter((file) => inMutateScope(file, mutate));
  // No file means no shard, and GitHub's empty-matrix error names
  // neither the globs nor this repo: say what's wrong here.
  if (files.length === 0) {
    throw new Error(`no tracked file matches the mutate globs (${mutate.join(', ')})`);
  }
  const known = results ? reportWeights(results, cwd, testsStatic) : new Map<string, number>();
  return {
    shards: splitShards(fileWeights(files, lines, known), count),
    fromResults: known.size > 0,
  };
}

/**
 * A GitHub Actions job matrix with one entry per shard.
 */
export function shardMatrix(shards: Shard[]) {
  return { include: shards.map(({ files }, i) => ({ shard: i + 1, mutate: files.join(',') })) };
}

/**
 * The split as a Markdown table.
 */
export function shardTable(shards: Shard[], fromResults: boolean, testsStatic = false) {
  const tested = testsStatic ? ', static ones as the tests loading the file' : '';
  const unit = fromResults ? `mutants plus covering tests${tested}, last results` : 'lines';
  const rows = shards.map(({ files, weight }, i) => `| ${i + 1} | ${files.length} | ${weight} |`);
  return [`| Shard | Files | Weight (${unit}) |`, '| --- | --- | --- |', ...rows, ''].join('\n');
}

/** The least a shard's first full test run may take before Stryker gives up (its default is 5). */
export const DRY_RUN_MINUTES = 30;

/**
 * One shard's Stryker config: no break threshold, any sweep `ignoreStatic`, dry run at least
 * DRY_RUN_MINUTES. BoardGames' suite takes about 4.5 minutes, so Stryker's own 5 fails a slow
 * shard.
 */
export function shardConfig(config: Record<string, unknown>, ignoreStatic: boolean | null = null) {
  const thresholds = typeof config.thresholds === 'object' ? config.thresholds : {};
  const own = typeof config.dryRunTimeoutMinutes === 'number' ? config.dryRunTimeoutMinutes : 0;
  const shard = {
    ...config,
    dryRunTimeoutMinutes: Math.max(own, DRY_RUN_MINUTES),
    thresholds: { ...thresholds, break: null },
  };
  return ignoreStatic === null ? shard : { ...shard, ignoreStatic };
}

/**
 * The results with only their non-static mutants, or only their static ones.
 */
export function staticPart(report: Report, wanted: boolean): Report {
  const files: NonNullable<Report['files']> = {};
  for (const [name, file] of Object.entries(report.files ?? {})) {
    files[name] = {
      ...file,
      mutants: (file.mutants ?? []).filter((m) => (m.static === true) === wanted),
    };
  }
  return { ...report, files };
}

/**
 * The key Stryker's incremental mode knows a test by across runs.
 */
export function testKey(fileName: string, test: Test, cwd: string) {
  const start = test.location?.start;
  return `${relativeName(fileName, cwd)}@${start?.line ?? 0}:${start?.column ?? 0}\n${test.name}`;
}

/**
 * The shards' results as one, tests numbered once across them, with the
 * config's whole scope and thresholds. Throws on a file in two shards.
 */
export function mergeReports(
  reports: Report[],
  config: { mutate: string[]; thresholds: Record<string, unknown> },
  cwd: string,
): Report {
  const files: NonNullable<Report['files']> = {};
  const testFiles: NonNullable<Report['testFiles']> = {};
  const seen = new Set();
  // Each run numbers tests in the order Stryker met them, so ids differ between shards. Tests are
  // matched as incremental mode does (file, position, name), renumbered once. Ones a shard names but
  // doesn't list are dropped.
  const ids: Map<string, string> = new Map();
  for (const report of reports) {
    const local: Map<string, string> = new Map();
    for (const [fileName, testFile] of Object.entries(report.testFiles ?? {})) {
      const merged = (testFiles[fileName] ??= { ...testFile, tests: [] });
      for (const test of testFile.tests ?? []) {
        const key = testKey(fileName, test, cwd);
        let id = ids.get(key);
        if (id === undefined) {
          id = String(ids.size);
          ids.set(key, id);
          merged.tests?.push({ ...test, id });
        }
        local.set(test.id, id);
      }
    }
    const renumber = (list: string[] | undefined) => list?.map((id) => local.get(id)).filter((id) => id !== undefined);
    for (const [fileName, file] of Object.entries(report.files ?? {})) {
      const name = relativeName(fileName, cwd);
      if (seen.has(name)) throw new Error(`${name} is in more than one shard's results`);
      seen.add(name);
      files[fileName] = {
        ...file,
        mutants: (file.mutants ?? []).map((mutant) => ({
          ...mutant,
          coveredBy: renumber(mutant.coveredBy),
          killedBy: renumber(mutant.killedBy),
        })),
      };
    }
  }
  const [first = {}] = reports;
  return {
    ...first,
    files,
    testFiles,
    thresholds: config.thresholds,
    config: { ...first.config, mutate: config.mutate, thresholds: config.thresholds },
  };
}

/**
 * The verdict on a merge: whether it's complete, whether it passes, and the
 * summary to show.
 */
export function verdict({
  found,
  expected,
  counts: c,
  breakAt,
  perFile = null,
  statics = null,
}: {
  found: number;
  expected: number;
  counts: Counts;
  breakAt: number | null;
  perFile?: { pass: boolean; lines: string[] } | null;
  statics?: Counts | null;
}) {
  // `perFile` is gate.ts's, on whole files. NaN fails, unlike Stryker: empty sweeps are broken.
  // Incomplete ones show scores but fail. With `statics`, static mutants score apart, without
  // thresholds: PR runs skip them.
  const complete = found === expected;
  const row = (k: Counts, limit: string) =>
    `| ${k.score === null ? 'none' : `${k.score.toFixed(2)}%`} | ${limit} | ${k.killed} | ${k.timeout} | ${k.survived} | ${k.noCoverage} | ${k.errors} | ${k.ignored} |`;
  const head = '| Score | Break | Killed | Timeout | Survived | No coverage | Errors | Ignored |';
  const rule = '| --- | --- | --- | --- | --- | --- | --- | --- |';
  const table = statics
    ? [
        `| Mutants ${head}`,
        `| --- ${rule}`,
        `| Not static ${row(c, String(breakAt ?? 'none'))}`,
        `| Static ${row(statics, 'report only')}`,
      ]
    : [head, rule, row(c, String(breakAt ?? 'none'))];
  const lines = [
    `### Mutation sweep${complete ? '' : ' (incomplete)'}`,
    '',
    `Shards reported: ${found} of ${expected}.`,
    '',
    ...table,
    '',
  ];
  let pass = true;
  if (!complete) {
    pass = false;
    lines.push("Not every shard reported, so this covers only some files, and main's baseline is left as it was.");
  } else if (c.score === null) {
    pass = false;
    lines.push(statics ? 'No non-static mutant was tested.' : 'No mutant was tested.');
  } else {
    if (breakAt !== null && c.score < breakAt) {
      pass = false;
      lines.push(`The score is under the break threshold of ${breakAt}.`);
    }
    if (perFile) {
      pass &&= perFile.pass;
      lines.push('', '```', ...perFile.lines, '```');
    }
  }
  return { complete, pass, summary: `${lines.join('\n')}\n` };
}

/**
 * The shard directories in `dir`, sorted, or none when it can't be read.
 */
function shardDirs(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * Writes `text` to `file`, making its directory first.
 */
function write(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const positive = (text: string | undefined) => {
  const n = Number(text);
  return Number.isInteger(n) && n > 0 ? n : null;
};

const USAGE = 'Usage: sweep.ts plan [results] | config <out> | merge <dir> <count> <out>';

type Sweep = {
  root: string;
  at: (file: string) => string;
  settings: ReturnType<typeof readSettings>;
  config: ReturnType<typeof readStrykerConfig>;
};

/** `plan`: splits the mutated files into shards, timed by the last results when given. */
function planSweep({ root, at, settings, config, results }: Sweep & { results: string | undefined }) {
  const tracked = gitIn(root)('ls-files', '-z').split('\0').filter(Boolean);
  const { shards, fromResults } = plan({
    tracked,
    mutate: config.mutate,
    results: results ? parseReport(readText(at(results))) : null,
    lines: (file) => (readText(at(file)) ?? '').split('\n').length,
    count: settings.sweep.shards,
    cwd: root,
    testsStatic: settings.sweep.ignoreStatic === false,
  });
  const table = shardTable(shards, fromResults, settings.sweep.ignoreStatic === false);
  console.log(table);
  for (const [i, { files }] of shards.entries()) console.log(`Shard ${i + 1}: ${files.join(', ')}`);
  setOutput('matrix', JSON.stringify(shardMatrix(shards)));
  setOutput('count', String(shards.length));
  summary(`### Mutation sweep shards\n\n${table}`);
  return 0;
}

/** `merge`: the shards' reports as one, scored; written only when every shard is there. */
function mergeShards({
  root,
  at,
  settings,
  config,
  expected,
  dir,
  out,
}: Sweep & { expected: number; dir: string; out: string }) {
  const reports: Report[] = [];
  for (const shard of shardDirs(at(dir))) {
    const report = parseReport(readText(path.join(at(dir), shard, 'stryker-incremental.json')));
    if (report) reports.push(report);
    else console.error(`No readable results from ${shard}.`);
  }
  const merged = mergeReports(reports, config, root);
  const apart = settings.sweep.ignoreStatic === false;
  const scored = apart ? staticPart(merged, false) : merged;
  const threshold = settings.perFileThreshold;
  const result = verdict({
    found: reports.length,
    expected,
    counts: counts(allMutants(scored)),
    breakAt: breakThreshold(config),
    perFile: threshold === null ? null : judge(scored, null, threshold, root),
    statics: apart ? counts(allMutants(staticPart(merged, true))) : null,
  });
  // Written only when complete: as main's baseline, a missing shard would make PRs re-test or
  // misscore.
  if (result.complete) write(at(out), JSON.stringify(merged));
  console.log(result.summary);
  setOutput('complete', String(result.complete));
  summary(result.summary);
  return result.pass ? 0 : 1;
}

/**
 * The command line. Returns the exit code.
 */
export function main(args: string[], root: string = appRoot()) {
  const [command, ...rest] = args;
  const settings = readSettings(root);
  const config = readStrykerConfig(settings, root);
  // Scored apart, static mutants are report only because PR runs skip them.
  if (settings.sweep.ignoreStatic === false && config.raw.ignoreStatic !== true) {
    throw new Error(
      `mutation: "sweep.ignoreStatic" false needs ${settings.strykerConfig} to set "ignoreStatic": true, so PR runs skip the static mutants the sweep tests`,
    );
  }
  const at = (file: string) => path.resolve(root, file);
  if (command === 'plan') return planSweep({ root, at, settings, config, results: rest[0] });
  if (command === 'config' && rest[0]) {
    const shard = shardConfig(config.raw, settings.sweep.ignoreStatic);
    write(at(rest[0]), `${JSON.stringify(shard, null, 2)}\n`);
    return 0;
  }
  const expected = positive(rest[1]);
  if (command === 'merge' && rest[0] && expected !== null && rest[2]) {
    return mergeShards({ root, at, settings, config, expected, dir: rest[0], out: rest[2] });
  }
  console.error(USAGE);
  return 2;
}

if (isMain(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
