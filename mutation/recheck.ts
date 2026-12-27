// Proves a failed monthly sweep's fix (ci#289), for scheduled autofix's recheck job. Fresh
// checkout, fix staged, no Claude or secret (../autofix/scheduled/recheck/action.yml). RECHECK_DATA
// is sweep-report.ts's `recheck-data` output, which the fixer can't change. Each kind of failure
// has its own proof, and `other` has none.
//
// Usage (in the app's checkout, or APP_ROOT): node recheck.ts
// Exits 0 if proved, 1 if not, 2 on bad data.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { appRoot } from '../lib/app.ts';
import { isMain } from '../lib/entry.ts';
import { isRecord, parseReport, readText } from './report.ts';
import { gitIn, subjects, tested } from './scope.ts';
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
  if (raw.kind === 'first-run' && strings(raw.files)) return { kind: 'first-run', files: raw.files };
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
 * Up to MAX_FILES touched report files, most alive first. Else the report's top. A test stands for
 * its subjects, and for the parts a split subject passes on.
 */
export function pickFiles(
  report: FileLeft[],
  changed: string[],
  exists: (file: string) => boolean,
  read: (file: string) => string | null,
): FileLeft[] {
  const touched = new Set(
    tested(
      changed.flatMap((file) => subjects(file, exists)),
      read,
    ),
  );
  const hit = report.filter((f) => touched.has(f.file));
  const order = (list: FileLeft[]) => [...list].sort((a, b) => left(b) - left(a) || (a.file < b.file ? -1 : 1));
  return order(hit.length > 0 ? hit : report).slice(0, MAX_FILES);
}

/**
 * Whether fewer survive overall, none more per file, with no valid mutants lost. `after` holds
 * every mutated file (fileCounts). New mutants must die too, and removing tested code can't pass.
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
    ...rows.map((r) => `| ${r.file} | ${r.before} | ${r.after ?? 'not run'} | ${r.validBefore} → ${r.validAfter} |`),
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
  return CHECKS.filter((c) => (net.get(c) ?? 0) < 0).map((c) => `\`${c}\` ${-(net.get(c) ?? 0)} fewer`);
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
  // Nothing to prove, so the fix goes to an issue.
  if (data.kind === 'other') {
    log('This sweep failed in a way no recheck can prove fixed (the report says how).');
    return 1;
  }
  // A test that checks nothing kills nothing, and neither proof catches it.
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
  // first-run: a dry run of the failed shards' files passes if no test fails.
  if (data.kind === 'first-run') {
    const shard = shardConfig(config.raw, settings.sweep.ignoreStatic);
    writeFileSync(at(CONFIG_FILE), `${JSON.stringify(shard, null, 2)}\n`);
    log(`Stryker's initial test run on the failed shards' ${data.files.length} files.`);
    const status = run(['stryker', 'run', CONFIG_FILE, '--dryRunOnly', '--mutate', data.files.join(',')]);
    log(status === 0 ? 'Proved: no test fails there.' : 'Not proved: the initial test run failed.');
    return status === 0 ? 0 : 1;
  }
  // score: passes if no file leaves more alive and the total falls (compare). With
  // `sweep.ignoreStatic` false, static mutants are skipped, as the score leaves them out.
  const changed = gitIn(root)('diff', '--cached', '--name-only', 'HEAD').split('\n').filter(Boolean);
  const files = pickFiles(
    data.files,
    changed,
    (file) => existsSync(at(file)),
    (file) => readText(at(file)),
  );
  const shard = {
    ...shardConfig(config.raw, apart ? true : settings.sweep.ignoreStatic),
    incremental: true,
    incrementalFile: RESULTS_FILE,
  };
  writeFileSync(at(CONFIG_FILE), `${JSON.stringify(shard, null, 2)}\n`);
  log(`Stryker on ${files.map((f) => f.file).join(', ')}.`);
  const status = run(['stryker', 'run', CONFIG_FILE, '--mutate', files.map((f) => f.file).join(',')]);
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
