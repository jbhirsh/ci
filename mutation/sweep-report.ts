// A failed weekly sweep's report to Claude, for autofix apps (mutation-sweep.yml's `report` job;
// ci#289). Without it, sweep-notify.ts opens the owner's issue.
//
// Usage (in the app's checkout, or APP_ROOT):
//   node sweep-report.ts <logs dir> <results file> <out dir>
//     <logs dir>: stryker-sweep-log-<n> directories, each with stryker.log and files.txt. <results
//     file>: merged mutation-results, if written. Reads RESULTS (the jobs' results as JSON),
//     RUN_URL and SHA, writes <out dir>/sweep-report.md and the outputs.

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
import { must } from '../lib/must.ts';

/** How many files a score report lists. */
export const TOP_FILES = 20;

/** The most lines of a log the report quotes for one shard. */
export const MAX_LOG_LINES = 80;

/**
 * Patterns no line a fix adds may hold. Each hides a mutant (disable comments, config keys) or a
 * test (`.skip(`, `.todo(`, `.only(`). A fix passing that way proves nothing.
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

/** A terminal colour code: escape, `[`, numbers, `m`. Built, as a literal can't hold the escape. */
const COLOUR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

/** The log's text with the terminal's colour codes taken out. */
export function plain(text: string) {
  return text.replace(COLOUR, '');
}

/**
 * Stryker's lines naming the tests that failed its initial run, or null. They run from "One or more
 * tests failed" to its own error.
 */
export function failedTests(log: string): string[] | null {
  const lines = plain(log).split('\n');
  const start = lines.findIndex((l) => l.includes('tests failed in the initial test run'));
  if (start < 0) return null;
  const after = lines.slice(start + 1);
  const end = after.findIndex((l) => /\bERROR\b/.test(l));
  const block = (end < 0 ? after : after.slice(0, end)).filter((l) => l.trim() !== '');
  return [must(lines[start]).trim(), ...block.slice(0, MAX_LOG_LINES)];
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
    .sort((a, b) => b.survived + b.noCoverage - (a.survived + a.noCoverage) || (a.file < b.file ? -1 : 1));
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
  // `kind` is how the sweep failed, as each has its own fix and proof (recheck.ts). `first-run`: a
  // test failed in Stryker's initial run. `score`: a score under its threshold. `other`: anything
  // else, which no recheck can pass.
  const firstRun = logs.map((l) => ({ ...l, tests: failedTests(l.log) })).filter((l) => l.tests !== null);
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
    .map((name) => ({ name, shard: Number(/(?<!\d)(\d+)$/.exec(name)?.[1]) }))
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

/**
 * Whether a failed sweep goes to Claude, whose fix costs API credit. Sweeps are weekly, so of the
 * scheduled ones only a month's first does, by its UTC date. A new run by hand always does.
 */
export function handsOver(event: string | undefined, now: Date): boolean {
  return event !== 'schedule' || now.getUTCDate() <= 7;
}

/** The command line. Returns the exit code. */
export function main(
  args: string[],
  env: Record<string, string | undefined> = process.env,
  root: string = appRoot(),
  now: Date = new Date(),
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
  // With no `failed`, no fix starts and the workflow's `notify` job opens the issue.
  if (!handsOver(env.GITHUB_EVENT_NAME, now)) return 0;
  // Outputs are job outputs, not artifacts, so the fixer's job can't change them
  // (../autofix/scheduled/recheck.ts says why). `allowed` globs what a fix may change, and
  // `recheck-data` is what recheck.ts proves against.
  setOutput('failed', 'true');
  setOutput('allowed', report.allowed.join('\n'));
  setOutput('refused-lines', REFUSED_LINES.join('\n'));
  setOutput('recheck-data', JSON.stringify(report.data));
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
