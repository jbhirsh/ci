// The report a failed monthly sweep hands to Claude, for an app that opted in
// to its autofix (.github/workflows/mutation-sweep.yml's `report` job, with
// `autofix: true`; ci#289). Without it, sweep-notify.ts opens the owner's
// issue as before; with it, scheduled-autofix.yml reads this report and
// opens a draft PR or that same issue, under the same title.
//
// A sweep fails in one of two ways Claude can fix, and the report says
// which (`kind`), since each has its own fix and its own proof (recheck.ts):
//   first-run  a test failed in Stryker's initial test run, so a shard
//              tested nothing (BoardGames, 2 December). Each failed shard's
//              files, and Stryker's lines naming the failing tests, from
//              the log sweep-shard/action.yml saves.
//   score      every shard reported and the merged score is under the
//              break threshold, or a file under `perFileThreshold`. The
//              score, and the 20 source files with the most mutants left
//              alive (survived and no coverage), from the merged results.
// Anything else (the plan failed; a shard timed out) is `other`: the logs'
// last lines, for Claude's findings, and no recheck can pass it.
//
// The step's outputs are what the caller's autofix job passes on. They are
// job outputs, not artifacts, so nothing the fixer's job runs can change
// them (../autofix/scheduled/recheck.ts says why):
//   failed         `true`;
//   allowed        the globs a fix may change: test files, the Stryker
//                  config, and the source files this report names;
//   refused-lines  REFUSED_LINES, which keep a fix from passing by hiding a
//                  mutant or a test;
//   recheck-data   the JSON recheck.ts proves the fix against.
//
// Usage (in the app's checkout, or APP_ROOT):
//   node sweep-report.ts <logs dir> <results file> <out dir>
//     <logs dir> holds one directory per shard log artifact
//     (stryker-sweep-log-<n>, each with stryker.log and files.txt);
//     <results file> is the merged results (mutation-results), when the
//     merge wrote them. Reads RESULTS (the jobs' results as JSON), RUN_URL
//     and SHA, writes <out dir>/sweep-report.md and the outputs.

import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setOutput } from '../lib/actions.ts';
import { appRoot } from '../lib/app.ts';
import { isMain } from '../lib/entry.ts';
import { allMutants, counts, parseReport, readText, relativeName } from './report.ts';
import { breakThreshold, readSettings, readStrykerConfig } from './settings.ts';
import { failedParts, TITLE } from './sweep-notify.ts';
import { staticPart } from './sweep.ts';
import type { Report } from './report.ts';

/** How many files a score report lists. */
export const TOP_FILES = 20;

/** The most lines of a log the report quotes for one shard. */
export const MAX_LOG_LINES = 80;

/**
 * Patterns no line a fix adds may hold: each one hides a mutant (a disable
 * comment; the config's ignore keys, its `mutate` list, its thresholds) or a
 * test (`.skip(`, `.todo(`, `.only(`), and a fix that passes that way
 * proves nothing.
 */
export const REFUSED_LINES = [
  'Stryker disable',
  '"ignore',
  '"mutate"',
  '"thresholds"',
  '"break"',
  '"mutator"',
  '"excludedMutations"',
  '"testRunner"',
  '"commandRunner"',
  '.skip(',
  '.skipIf(',
  '.runIf(',
  '.todo(',
  '.only(',
  'xit(',
  'xdescribe(',
];

/** Test files, as the apps name them; a fix may change any. */
export const TEST_GLOBS = ['**/*.test.*', '**/*.spec.*'];

export type ShardLog = { shard: number; files: string[]; log: string };

/** A file's mutants: left alive (survived, no coverage), all valid ones, and its score. */
export type FileLeft = {
  file: string;
  survived: number;
  noCoverage: number;
  valid: number;
  score: number | null;
};

export type RecheckData =
  { kind: 'first-run'; files: string[] } | { kind: 'score'; files: FileLeft[] } | { kind: 'other' };

/** The log's text with the terminal's colour codes taken out. */
export function plain(text: string) {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

/**
 * Stryker's lines naming the tests that failed its initial run (from its
 * "One or more tests failed" line to its own error after them), or null
 * when the log has none.
 */
export function failedTests(log: string): string[] | null {
  const lines = plain(log).split('\n');
  const start = lines.findIndex((l) => l.includes('tests failed in the initial test run'));
  if (start < 0) return null;
  const after = lines.slice(start + 1);
  const end = after.findIndex((l) => /\bERROR\b/.test(l));
  const block = (end < 0 ? after : after.slice(0, end)).filter((l) => l.trim() !== '');
  return [lines[start].trim(), ...block.slice(0, MAX_LOG_LINES)];
}

/** The last `n` non-blank lines of a log. */
export function lastLines(log: string, n = 30) {
  return plain(log)
    .split('\n')
    .filter((l) => l.trim() !== '')
    .slice(-n);
}

/** Every file's mutants (FileLeft), in the report's order. */
export function fileCounts(report: Report, cwd: string): FileLeft[] {
  return Object.entries(report.files ?? {}).map(([name, file]) => {
    const c = counts(file.mutants ?? []);
    return {
      file: relativeName(name, cwd),
      survived: c.survived,
      noCoverage: c.noCoverage,
      valid: c.killed + c.timeout + c.survived + c.noCoverage,
      score: c.score,
    };
  });
}

/** The files with mutants left alive, most left first, then by name. */
export function filesLeft(report: Report, cwd: string): FileLeft[] {
  return fileCounts(report, cwd)
    .filter((f) => f.survived + f.noCoverage > 0)
    .sort(
      (a, b) =>
        b.survived + b.noCoverage - (a.survived + a.noCoverage) || (a.file < b.file ? -1 : 1),
    );
}

const fence = (lines: string[]) => ['```text', ...lines, '```'];

const fileList = (files: string[]) => files.map((f) => `\`${f}\``).join(', ');

const pct = (score: number | null) => (score === null ? 'none' : `${score.toFixed(2)}%`);

/** The report, its kind and what the fix may change. */
export function build({
  results,
  logs,
  merged,
  breakAt,
  configFile = 'stryker.config.json',
  cwd,
  runUrl,
  sha,
}: {
  results: Record<string, string>;
  logs: ShardLog[];
  merged: Report | null;
  breakAt: number | null;
  configFile?: string;
  cwd: string;
  runUrl: string;
  sha: string;
}): { markdown: string; data: RecheckData; allowed: string[] } {
  const parts = failedParts(results);
  const lines = [
    `# ${TITLE}`,
    '',
    `The mutation sweep of \`${sha.slice(0, 10)}\` failed: [the run](${runUrl}).`,
    '',
    `- Failed: ${parts.length ? parts.map((p) => `\`${p}\``).join(', ') : 'none named'}`,
    '',
  ];
  const firstRun = logs
    .map((l) => ({ ...l, tests: failedTests(l.log) }))
    .filter((l) => l.tests !== null);
  if (firstRun.length > 0) {
    lines.push(
      "## Tests failed in Stryker's initial test run",
      '',
      'Each shard runs the whole suite before it mutates anything, so these shards tested nothing.',
      '',
    );
    for (const l of firstRun) {
      lines.push(`### Shard ${l.shard} (${l.files.length} files)`, '', fileList(l.files), '');
      lines.push(...fence(l.tests ?? []), '');
    }
    const files = [...new Set(firstRun.flatMap((l) => l.files))].sort();
    return {
      markdown: `${lines.join('\n')}\n`,
      data: { kind: 'first-run', files },
      allowed: [...TEST_GLOBS, configFile, ...files],
    };
  }
  if (merged && results.merge === 'failure') {
    const c = counts(allMutants(merged));
    const top = filesLeft(merged, cwd).slice(0, TOP_FILES);
    lines.push(
      '## The score is under the gate',
      '',
      `- Score: ${pct(c.score)} (break: ${breakAt ?? 'none'})`,
      `- Survived: ${c.survived}; no coverage: ${c.noCoverage}`,
      '',
      `The ${top.length} files with the most mutants left alive:`,
      '',
      '| File | Survived | No coverage | Score |',
      '| --- | --- | --- | --- |',
      ...top.map((f) => `| \`${f.file}\` | ${f.survived} | ${f.noCoverage} | ${pct(f.score)} |`),
      '',
    );
    return {
      markdown: `${lines.join('\n')}\n`,
      data: { kind: 'score', files: top },
      allowed: [...TEST_GLOBS, configFile, ...top.map((f) => f.file)],
    };
  }
  lines.push('## What the logs end with', '');
  if (logs.length === 0) lines.push('No shard left a log (the plan may have failed).', '');
  for (const l of logs) {
    lines.push(`### Shard ${l.shard}`, '', ...fence(lastLines(l.log)), '');
  }
  return {
    markdown: `${lines.join('\n')}\n`,
    data: { kind: 'other' },
    allowed: [...TEST_GLOBS, configFile],
  };
}

/** The shard logs in `dir` (stryker-sweep-log-<n>/), in shard order. */
export function readLogs(dir: string): ShardLog[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .map((name) => ({ name, shard: Number(/(\d+)$/.exec(name)?.[1]) }))
    .filter(({ shard }) => Number.isInteger(shard) && shard > 0)
    .sort((a, b) => a.shard - b.shard)
    .map(({ name, shard }) => ({
      shard,
      files: (readText(path.join(dir, name, 'files.txt')) ?? '')
        .split(',')
        .map((f) => f.trim())
        .filter(Boolean),
      log: readText(path.join(dir, name, 'stryker.log')) ?? '',
    }));
}

/** The command line. Returns the exit code. */
export function main(
  args: string[],
  env: Record<string, string | undefined> = process.env,
  root: string = appRoot(),
) {
  const [logsDir, resultsFile, outDir] = args;
  if (!logsDir || !resultsFile || !outDir) {
    console.error('Usage: sweep-report.ts <logs dir> <results file> <out dir>');
    return 2;
  }
  const settings = readSettings(root);
  const config = readStrykerConfig(settings, root);
  const at = (file: string) => path.resolve(root, file);
  const read = parseReport(readText(at(resultsFile)));
  // Scored apart, static mutants are report only (sweep.ts), so not Claude's.
  const merged = read && settings.sweep.ignoreStatic === false ? staticPart(read, false) : read;
  const report = build({
    results: JSON.parse(env.RESULTS ?? '{}') as Record<string, string>,
    logs: readLogs(at(logsDir)),
    merged,
    breakAt: breakThreshold(config),
    configFile: settings.strykerConfig,
    cwd: root,
    runUrl: env.RUN_URL ?? '',
    sha: env.SHA ?? '',
  });
  mkdirSync(at(outDir), { recursive: true });
  writeFileSync(path.join(at(outDir), 'sweep-report.md'), report.markdown);
  console.log(report.markdown);
  setOutput('failed', 'true');
  setOutput('allowed', report.allowed.join('\n'));
  setOutput('refused-lines', REFUSED_LINES.join('\n'));
  setOutput('recheck-data', JSON.stringify(report.data));
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
