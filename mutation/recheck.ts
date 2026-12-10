// Proves a fix for a failed monthly sweep (ci#289), as the scheduled
// autofix's recheck job runs it: in a fresh checkout with the fix applied and
// staged, no Claude and no secret (../autofix/scheduled/recheck/action.yml).
// RECHECK_DATA is the sweep report's `recheck-data` output (sweep-report.ts),
// a job output the fixer's job can't change. Each kind of failure has its
// own proof:
//   first-run  Stryker's initial test run (`--dryRunOnly`) on the failed
//              shards' files, with the shard's config (sweep.ts config):
//              it passes when no test fails there any more.
//   score      Stryker on at most MAX_FILES of the report's files: those the
//              fix touched, directly or through a test file's subject
//              (scope.ts), most left alive first, else the report's top
//              ones. It passes when no file has more mutants left alive
//              (survived and no coverage) than the sweep found, and all of
//              them together have fewer. A file the fix gave new mutants
//              can pass that way only by killing them as well; one with
//              fewer valid mutants than the sweep had (code taken out, or a
//              file Stryker no longer reached) fails, so a fix can't pass
//              by removing what its tests should kill.
//   other      Nothing to prove: fails, so the fix goes to an issue.
// Either kind fails first when the fix leaves the test files fewer
// assertions or tests than it found (lostChecks): a test that no longer
// checks anything passes its run and kills nothing, so neither proof would
// catch it.
// Static mutants are left out as the sweep's score leaves them out
// (`sweep.ignoreStatic` false); the run skips them, as a PR run does.
//
// Usage (in the app's checkout, or APP_ROOT): node recheck.ts
// Exits 0 when the fix is proved, 1 when not, 2 on bad data.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { appRoot } from '../lib/app.ts';
import { isMain } from '../lib/entry.ts';
import { isRecord, parseReport, readText } from './report.ts';
import { gitIn, subjects } from './scope.ts';
import { readSettings, readStrykerConfig } from './settings.ts';
import { fileCounts } from './sweep-report.ts';
import { shardConfig, staticPart } from './sweep.ts';
import type { FileLeft, RecheckData } from './sweep-report.ts';

/** The most source files a score recheck runs Stryker on. */
export const MAX_FILES = 5;

/** Where the recheck's Stryker config and results go. */
export const CONFIG_FILE = 'reports/stryker-recheck.config.json';
export const RESULTS_FILE = 'reports/stryker-recheck.json';

/** RECHECK_DATA, checked: it crossed jobs as text. Throws on anything else. */
export function parseData(text: string | undefined): RecheckData {
  let raw: unknown;
  try {
    raw = JSON.parse(text ?? '');
  } catch {
    throw new Error('RECHECK_DATA is not JSON');
  }
  if (!isRecord(raw)) throw new Error('RECHECK_DATA must hold an object');
  const strings = (v: unknown): v is string[] =>
    Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === 'string' && s !== '');
  const count = (v: unknown) => Number.isInteger(v) && Number(v) >= 0;
  if (raw.kind === 'other') return { kind: 'other' };
  if (raw.kind === 'first-run' && strings(raw.files))
    return { kind: 'first-run', files: raw.files };
  if (
    raw.kind === 'score' &&
    Array.isArray(raw.files) &&
    raw.files.length > 0 &&
    raw.files.every(
      (f) =>
        isRecord(f) &&
        typeof f.file === 'string' &&
        f.file !== '' &&
        count(f.survived) &&
        count(f.noCoverage) &&
        count(f.valid),
    )
  ) {
    return { kind: 'score', files: raw.files as FileLeft[] };
  }
  throw new Error('RECHECK_DATA has no kind this recheck knows, or no files');
}

const left = (f: { survived: number; noCoverage: number }) => f.survived + f.noCoverage;

/**
 * The files to run Stryker on: the report's files the fix touched (a test
 * file standing for its subject), most left alive first, at most MAX_FILES;
 * the report's top ones when it touched none.
 */
export function pickFiles(
  report: FileLeft[],
  changed: string[],
  exists: (file: string) => boolean,
): FileLeft[] {
  const touched = new Set(changed.flatMap((file) => subjects(file, exists)));
  const hit = report.filter((f) => touched.has(f.file));
  const order = (list: FileLeft[]) =>
    [...list].sort((a, b) => left(b) - left(a) || (a.file < b.file ? -1 : 1));
  return order(hit.length > 0 ? hit : report).slice(0, MAX_FILES);
}

/**
 * Whether the run left fewer alive than the sweep, file by file and in all,
 * with no file's valid mutants fewer than the sweep's. `after` holds every
 * file the run mutated (fileCounts), those with none left alive too.
 */
export function compare(before: FileLeft[], after: FileLeft[]) {
  const now = new Map(after.map((f) => [f.file, f]));
  const rows = before.map((b) => {
    const a = now.get(b.file);
    return {
      file: b.file,
      before: left(b),
      after: a ? left(a) : null,
      lost: a ? a.valid < b.valid : true,
      validBefore: b.valid,
      validAfter: a?.valid ?? 0,
    };
  });
  const totalBefore = rows.reduce((s, r) => s + r.before, 0);
  const totalAfter = rows.reduce((s, r) => s + (r.after ?? 0), 0);
  const worse = rows.filter((r) => r.after !== null && r.after > r.before);
  const lost = rows.filter((r) => r.lost);
  const pass = worse.length === 0 && lost.length === 0 && totalAfter < totalBefore;
  const lines = [
    '| File | Left alive in the sweep | Left alive now | Valid mutants, sweep → now |',
    '| --- | --- | --- | --- |',
    ...rows.map(
      (r) =>
        `| ${r.file} | ${r.before} | ${r.after ?? 'not run'} | ${r.validBefore} → ${r.validAfter} |`,
    ),
    `| All | ${totalBefore} | ${totalAfter} | |`,
    '',
    pass
      ? 'Proved: fewer mutants left alive, and none more in any file.'
      : lost.length > 0
        ? `Not proved: fewer valid mutants than the sweep had in ${lost.map((r) => r.file).join(', ')} (code taken out, or not mutated).`
        : worse.length > 0
          ? `Not proved: more left alive in ${worse.map((r) => r.file).join(', ')}.`
          : 'Not proved: no fewer mutants left alive.',
  ];
  return { pass, text: lines.join('\n') };
}

/** What lostChecks counts in a test file's lines. */
export const CHECKS = ['expect(', 'it(', 'test('];

const TEST_FILE = /\.(test|spec)\.[^/]+$/;

/**
 * The CHECKS a diff (`git diff -U0`) leaves fewer of in the test files it
 * changes, with how many fewer. A line rewritten in place keeps its count.
 */
export function lostChecks(diff: string): string[] {
  const net = new Map(CHECKS.map((c) => [c, 0]));
  let inTest = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      inTest = line
        .split(' ')
        .slice(2)
        .some((name) => TEST_FILE.test(name));
      continue;
    }
    if (!inTest || line.startsWith('+++ ') || line.startsWith('--- ')) continue;
    const sign = line.startsWith('+') ? 1 : line.startsWith('-') ? -1 : 0;
    if (sign === 0) continue;
    for (const check of CHECKS) {
      // `it(` counts only as a word of its own, never the end of `exit(`.
      const pattern = new RegExp(`(?<![\\w.$])${check.replace('(', '\\(')}`, 'g');
      net.set(check, (net.get(check) ?? 0) + sign * (line.match(pattern)?.length ?? 0));
    }
  }
  return CHECKS.filter((c) => (net.get(c) ?? 0) < 0).map(
    (c) => `\`${c}\` ${-(net.get(c) ?? 0)} fewer`,
  );
}

type Run = (args: string[]) => number;

/** Runs `npx` with the app's Stryker, its output on this job's log. */
export function npx(args: string[]) {
  return spawnSync('npx', args, { stdio: 'inherit' }).status ?? 1;
}

/** The command line. Returns the exit code. */
export function main(
  env: Record<string, string | undefined> = process.env,
  root: string = appRoot(),
  run: Run = npx,
  log: (line: string) => void = console.log,
) {
  let data: RecheckData;
  try {
    data = parseData(env.RECHECK_DATA);
  } catch (error) {
    log(error instanceof Error ? error.message : String(error));
    return 2;
  }
  if (data.kind === 'other') {
    log('This sweep failed in a way no recheck can prove fixed (the report says how).');
    return 1;
  }
  const lost = lostChecks(gitIn(root)('diff', '--cached', '-U0', 'HEAD'));
  if (lost.length > 0) {
    log(`Not proved: the fix leaves the tests fewer checks (${lost.join(', ')}).`);
    return 1;
  }
  const settings = readSettings(root);
  const config = readStrykerConfig(settings, root);
  const apart = settings.sweep.ignoreStatic === false;
  const at = (file: string) => path.join(root, file);
  mkdirSync(at('reports'), { recursive: true });
  if (data.kind === 'first-run') {
    const shard = shardConfig(config.raw, settings.sweep.ignoreStatic);
    writeFileSync(at(CONFIG_FILE), `${JSON.stringify(shard, null, 2)}\n`);
    log(`Stryker's initial test run on the failed shards' ${data.files.length} files.`);
    const status = run([
      'stryker',
      'run',
      CONFIG_FILE,
      '--dryRunOnly',
      '--mutate',
      data.files.join(','),
    ]);
    log(status === 0 ? 'Proved: no test fails there.' : 'Not proved: the initial test run failed.');
    return status === 0 ? 0 : 1;
  }
  const changed = gitIn(root)('diff', '--cached', '--name-only', 'HEAD')
    .split('\n')
    .filter(Boolean);
  const files = pickFiles(data.files, changed, (file) => existsSync(at(file)));
  const shard = {
    ...shardConfig(config.raw, apart ? true : settings.sweep.ignoreStatic),
    incremental: true,
    incrementalFile: RESULTS_FILE,
  };
  writeFileSync(at(CONFIG_FILE), `${JSON.stringify(shard, null, 2)}\n`);
  log(`Stryker on ${files.map((f) => f.file).join(', ')}.`);
  const status = run([
    'stryker',
    'run',
    CONFIG_FILE,
    '--mutate',
    files.map((f) => f.file).join(','),
  ]);
  const read = parseReport(readText(at(RESULTS_FILE)));
  if (status !== 0 || !read) {
    log('Not proved: Stryker did not finish.');
    return 1;
  }
  const result = compare(files, fileCounts(apart ? staticPart(read, false) : read, root));
  log(result.text);
  return result.pass ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = main();
